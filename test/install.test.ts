// Runs install.sh into an empty home, with the files of this folder as the download and a stand-in for npm.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { VERSION } from "../src/version.ts";

/** The folder of the program. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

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
    writeFileSync(join(r.home, VERSION, "users", "1"), "5");
    const help = spawnSync(r.link, ["--help"], { encoding: "utf8", env: { PATH: dirname(process.execPath) } });
    assert.match(help.stdout, /Usage: dgrm/);
  }
  assert.equal(readFileSync(join(r.dir, "npm.log"), "utf8"), "ci --omit=dev --ignore-scripts --no-audit --no-fund\n".repeat(2));
  assert.equal(readFileSync(join(r.home, VERSION, "users", "1"), "utf8"), "5");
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
