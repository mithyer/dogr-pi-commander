// Runs install.sh into an empty home, with the files of this folder as the download and a stand-in for npm.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { newerPublished, newestTag } from "../src/update.ts";
import { VERSION } from "../src/version.ts";

/** The folder of the program. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** A process id that no system gives. */
const NOBODY = 999_999_999;

/** An empty home with a download and a stand-in for npm, which notes its arguments and ends with `npm.status`. */
function rig(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tools = join(dir, "tools");
  mkdirSync(tools);
  writeFileSync(join(tools, "npm"), `#!/bin/sh\necho "$*" >> "${dir}/npm.log"\nexit $(cat "${dir}/npm.status" 2>/dev/null || echo 0)\n`, {
    mode: 0o755,
  });
  const files = join(dir, "files/dogr-pi-commander-made-up");
  for (const name of ["bin", "src", "extensions", "prompts", "package.json", "package-lock.json"]) {
    cpSync(join(ROOT, name), join(files, name), { recursive: true });
  }
  const archive = join(dir, "download.tar.gz");
  /** Makes the download, with another version when one is given. */
  const pack = (version = VERSION) => {
    const about = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    writeFileSync(join(files, "package.json"), JSON.stringify({ ...about, version }));
    assert.equal(spawnSync("tar", ["-czf", archive, "-C", join(dir, "files"), "dogr-pi-commander-made-up"]).status, 0);
  };
  pack();
  const home = join(dir, "home/.local/share/dogr-pi-commander");
  const link = join(dir, "home/.local/bin/dgrm");
  /** Runs the script as `curl … | sh -s -- <ref>` does. */
  const install = (env: Record<string, string> = {}) =>
    spawnSync("sh", ["-s", "--", "made-up"], {
      input: readFileSync(join(ROOT, "install.sh")),
      encoding: "utf8",
      env: {
        HOME: join(dir, "home"),
        PATH: [tools, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
        DGRM_ARCHIVE: `file://${archive}`,
        ...env,
      },
    });
  return { dir, home, link, install, pack };
}

test("install: puts the program in its folder, links dgrm to it, and updates it again", (t) => {
  const r = rig(t);
  for (const round of ["first", "again"]) {
    const done = r.install();
    assert.equal(done.status, 0, `${round}: ${done.stderr}`);
    assert.match(done.stdout, /is installed in/);
    assert.match(done.stdout, /not on the PATH/);
    assert.equal(readlinkSync(r.link), join(r.home, "current/bin/dgrm.js"));
    assert.deepEqual(readdirSync(r.home).sort(), [VERSION, "current"], "nothing is left beside the version");
    assert.equal(readlinkSync(join(r.home, "current")), VERSION);
    // Who uses the version stays known when it is installed once more.
    mkdirSync(join(r.home, VERSION, "users"), { recursive: true });
    writeFileSync(join(r.home, VERSION, "users", String(NOBODY)), "5");
    const help = spawnSync(r.link, ["--help"], { encoding: "utf8", env: { PATH: dirname(process.execPath) } });
    assert.match(help.stdout, /Usage: dgrm/);
  }
  assert.equal(readFileSync(join(r.dir, "npm.log"), "utf8"), "ci --omit=dev --ignore-scripts --no-audit --no-fund\n".repeat(2));
  assert.equal(readFileSync(join(r.home, VERSION, "users", String(NOBODY)), "utf8"), "5");
});

test("install: another version gets a folder of its own, and the files of the present one stay", (t) => {
  const r = rig(t);
  // Version 0.1.0 lay in the folder itself.
  mkdirSync(join(r.home, "bin"), { recursive: true });
  writeFileSync(join(r.home, "bin/dgrm.js"), "of 0.1.0");
  mkdirSync(dirname(r.link), { recursive: true });
  symlinkSync(join(r.home, "bin/dgrm.js"), r.link);
  assert.equal(r.install().status, 0);
  assert.equal(readFileSync(join(r.home, "bin/dgrm.js"), "utf8"), "of 0.1.0");
  assert.equal(readlinkSync(r.link), join(r.home, "current/bin/dgrm.js"));

  r.pack("99.0.0");
  assert.equal(r.install().status, 0);
  assert.deepEqual(readdirSync(r.home).sort(), ["99.0.0", VERSION, "bin", "current"].sort());
  assert.equal(spawnSync(r.link, ["--version"], { encoding: "utf8", env: { PATH: dirname(process.execPath) } }).stdout, "dgrm 99.0.0\n");

  r.pack("../away");
  const refused = r.install();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /is not a version/);
  assert.equal(readlinkSync(join(r.home, "current")), "99.0.0");
});

test("install: the same version again leaves files that are in use alone, and takes their place once nobody uses them", (t) => {
  const r = rig(t);
  assert.equal(r.install().status, 0);
  /** Whether this version is still the one that was there. */
  const mark = (name: string) => join(r.home, name, "mark");
  const use = (name: string, pid: number) => {
    writeFileSync(mark(name), name);
    mkdirSync(join(r.home, name, "users"), { recursive: true });
    writeFileSync(join(r.home, name, "users", String(pid)), String(Date.now()));
  };
  use(VERSION, process.pid);
  for (const next of [`${VERSION}-2`, `${VERSION}-3`]) {
    const done = r.install();
    assert.equal(done.status, 0, done.stderr);
    assert.equal(readlinkSync(join(r.home, "current")), next);
    assert.ok(existsSync(mark(VERSION)), "the files in use stay");
    use(next, process.pid);
  }
  assert.equal(spawnSync(r.link, ["--version"], { encoding: "utf8", env: { PATH: dirname(process.execPath) } }).stdout, `dgrm ${VERSION}\n`);
  // Its process has ended without taking the note back.
  rmSync(join(r.home, `${VERSION}-2`, "users", String(process.pid)));
  use(`${VERSION}-2`, NOBODY);
  assert.equal(r.install().status, 0);
  assert.equal(readlinkSync(join(r.home, "current")), `${VERSION}-2`);
  assert.deepEqual([VERSION, `${VERSION}-2`, `${VERSION}-3`].map((name) => existsSync(mark(name))), [true, false, true]);
  assert.deepEqual(readdirSync(r.home).sort(), [VERSION, `${VERSION}-2`, `${VERSION}-3`, "current"]);
});

test("install: a first try that fails can be repeated", (t) => {
  const r = rig(t);
  assert.equal(r.install({ DGRM_ARCHIVE: `file://${r.dir}/none.tar.gz` }).status, 1);
  assert.ok(!existsSync(r.home));
  assert.equal(r.install().status, 0);
});

test("install: a failure leaves the present installation and nothing beside it", (t) => {
  const r = rig(t);
  assert.equal(r.install().status, 0);
  writeFileSync(join(r.home, "mine"), "kept");
  writeFileSync(join(r.dir, "npm.status"), "1");
  const failed = r.install();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /npm could not install/);
  assert.ok(existsSync(join(r.home, "mine")));
  assert.deepEqual(readdirSync(r.home).sort(), [VERSION, "current", "mine"]);

  const missing = r.install({ DGRM_ARCHIVE: `file://${r.dir}/none.tar.gz` });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /the download of .* failed/);
});

test("install: leaves a dgrm of somebody else and a folder with other things alone", (t) => {
  const r = rig(t);
  mkdirSync(dirname(r.link), { recursive: true });
  symlinkSync("/somewhere/else/dgrm.js", r.link);
  const refused = r.install();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /is something else/);
  assert.equal(readlinkSync(r.link), "/somewhere/else/dgrm.js");

  rmSync(r.link);
  mkdirSync(r.home, { recursive: true });
  writeFileSync(join(r.home, "notes"), "mine");
  assert.match(r.install().stderr, /holds something else/);
  assert.ok(existsSync(join(r.home, "notes")));
});

test("update: brings a newer version to the same places, and nothing when there is none", (t) => {
  const r = rig(t);
  const [home, bin] = [join(r.dir, "other/program"), join(r.dir, "other/bin")];
  assert.equal(r.install({ DGRM_HOME: home, DGRM_BIN: bin }).status, 0);
  const tools = join(r.dir, "tools");
  // Answers for the published files; the archive is a local file that the real curl reads.
  const curl = (answers: string) =>
    writeFileSync(join(tools, "curl"), `#!/bin/sh\ncase "$*" in\n${answers}\n*) exec /usr/bin/curl "$@" ;;\nesac\n`, { mode: 0o755 });
  const tagged = (version: string) =>
    curl(`*info/refs*) echo "0 refs/tags/v0.0.9"; echo "0 refs/tags/v${version}" ;;\n*/v${version}/install.sh) cat "${ROOT}/install.sh" ;;`);
  tagged(VERSION);
  const run = (...args: string[]) =>
    spawnSync(join(bin, "dgrm"), ["update", ...args], {
      encoding: "utf8",
      env: { HOME: join(r.dir, "home"), PATH: [tools, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), DGRM_ARCHIVE: `file://${r.dir}/download.tar.gz` },
    });
  assert.equal(run().stdout, `dgrm ${VERSION} is up to date.\n`);
  assert.match(run("now").stderr, /takes no options/);

  r.pack("99.0.0");
  tagged("99.0.0");
  const done = run();
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /to 99\.0\.0[^]*is installed in[^]*Restart dgrm/);
  assert.equal(readlinkSync(join(home, "current")), "99.0.0");
  assert.deepEqual(readdirSync(home).sort(), ["99.0.0", VERSION, "current"].sort(), "a commander that runs keeps its files");
  assert.ok(!existsSync(r.home) && !existsSync(r.link), "nothing went to the usual places");

  curl("*info/refs*) echo 'no network' >&2; exit 6 ;;");
  const failed = run();
  assert.deepEqual([failed.status, readlinkSync(join(home, "current"))], [1, "99.0.0"]);
  assert.match(failed.stderr, /failed: no network/);
});

test("newest tag: by number, and only of whole versions", () => {
  const refs = ["0 refs/heads/v9.9.9", "0 refs/tags/v0.9.9", "0 refs/tags/v0.10.0", "0 refs/tags/v0.10.0^{}", "0 refs/tags/v1.0.0-trial", "0 refs/tags/2.0.0"];
  assert.equal(newestTag(refs.join("\n")), "0.10.0");
  assert.equal(newestTag("0 refs/heads/main"), undefined);
});

test("newer published: only a version above the running and the installed one, and no question where it is not wanted", async (t) => {
  const r = rig(t);
  assert.equal(r.install().status, 0);
  const root = join(r.home, VERSION);
  const env = { PATH: [join(r.dir, "tools"), "/usr/bin", "/bin"].join(delimiter) };
  const asked = join(r.dir, "asked");
  /** Has GitHub answer with this version, or not at all. */
  const tagged = (version?: string) =>
    writeFileSync(join(r.dir, "tools/curl"), `#!/bin/sh\necho "$*" >> "${asked}"\n${version ? `echo "0 refs/tags/v${version}"` : "exit 6"}\n`, { mode: 0o755 });
  tagged("99.0.0");
  assert.equal(await newerPublished(env, root), "99.0.0");
  assert.match(readFileSync(asked, "utf8"), /^-fsSL --max-time 30 https:\/\/github\.com\/mithyer\/dogr-pi-commander\/info\/refs\?service=git-upload-pack\n$/);
  tagged(VERSION);
  assert.equal(await newerPublished(env, root), undefined);
  tagged();
  assert.equal(await newerPublished(env, root), undefined, "without a network");
  // Another commander installed it meanwhile.
  tagged("99.0.0");
  mkdirSync(join(r.home, "99.0.0"));
  writeFileSync(join(r.home, "99.0.0/package.json"), JSON.stringify({ version: "99.0.0" }));
  rmSync(join(r.home, "current"));
  symlinkSync("99.0.0", join(r.home, "current"));
  assert.equal(await newerPublished(env, root), undefined);

  tagged("99.0.1");
  assert.equal(await newerPublished(env, root), "99.0.1");
  rmSync(asked);
  for (const name of ["PI_OFFLINE", "PI_SKIP_VERSION_CHECK"]) assert.equal(await newerPublished({ ...env, [name]: "1" }, root), undefined);
  assert.equal(await newerPublished(env, ROOT), undefined, "a clone");
  assert.ok(!existsSync(asked), "nobody was asked");
});

test("beside the window: neither a question nor an installation under way holds the program open", (t) => {
  const r = rig(t);
  assert.equal(r.install().status, 0);
  writeFileSync(join(r.dir, "tools/curl"), "#!/bin/sh\nexec sleep 20\n", { mode: 0o755 });
  writeFileSync(join(r.dir, "slow.mjs"), "setTimeout(() => {}, 20_000);\n");
  const script = `import { installNewest, newerPublished } from ${JSON.stringify(join(ROOT, "src/update.ts"))};
    void newerPublished(process.env, ${JSON.stringify(join(r.home, VERSION))});
    void installNewest(process.env, ${JSON.stringify(join(r.dir, "slow.mjs"))});`;
  const env = { PATH: [join(r.dir, "tools"), "/usr/bin", "/bin"].join(delimiter) };
  const done = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env, timeout: 10_000 });
  assert.deepEqual([done.status, done.stderr], [0, ""]);
});

test("install: without a name it takes the newest tag", (t) => {
  const r = rig(t);
  const refs = "0 refs/tags/v0.9.9\\n0 refs/tags/v0.10.0\\n0 refs/tags/v1.0.0-trial\\n";
  // The archive is noted and then refused: only its name matters here.
  writeFileSync(join(r.dir, "tools/curl"), `#!/bin/sh\ncase "$*" in\n*info/refs*) printf '${refs}' ;;\n*) exit 22 ;;\nesac\n`, { mode: 0o755 });
  const done = spawnSync("sh", [join(ROOT, "install.sh")], {
    encoding: "utf8",
    env: { HOME: join(r.dir, "home"), PATH: [join(r.dir, "tools"), dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter) },
  });
  assert.match(done.stderr, /tar\.gz\/v0\.10\.0 failed/);
});

test("update: a clone is left alone", () => {
  const refused = spawnSync(process.execPath, [join(ROOT, "bin/dgrm.js"), "update"], { encoding: "utf8" });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /git pull/);
});
