// Runs tools/release.ts in a made-up repository with a local folder as its remote and stand-ins for npm, dgrm and pi.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";

/** The folder of the program. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** A repository at version 0.2.0 whose remote has v0.1.0. */
function rig(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-release-test-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [repo, remote, tools, tmp, log] = ["repo", "remote.git", "tools", "tmp 100%25 #1", "log"].map((name) => join(dir, name)) as [string, string, string, string, string];
  for (const path of [join(repo, "bin"), join(repo, "test"), join(repo, "tools"), tools, tmp]) mkdirSync(path, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=made up", "-c", "user.email=made@up.invalid", ...args], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const write = (path: string, text: string, mode = 0o644) => writeFileSync(join(repo, path), text, { mode });
  const version = (text: string) => write("package.json", JSON.stringify({ type: "module", version: text }));
  /** Commits everything that is there. */
  const commit = () => (git("add", "-A"), git("commit", "-qm", "made up"));

  for (const name of ["install.sh", "tools/check-english.py"]) cpSync(join(ROOT, name), join(repo, name));
  write("bin/dgrm-agy.ts", "");
  // It only notes with which pi it was checked, and fails when the test says so.
  write("bin/dgrm.js", `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from "node:fs";
if (process.argv[2] === "--version") console.log("dgrm " + JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
if (process.argv[2] === "--check") {
  appendFileSync(${JSON.stringify(log)}, "check " + (process.env.DOGR_PI.startsWith(${JSON.stringify(repo)}) ? "own" : "newest") + "\\n");
  if (existsSync(${JSON.stringify(join(dir, "broken"))})) { console.error("made-up damage"); process.exit(1); }
}
`, 0o755);
  write("test/worker.test.ts", `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(log)}, "worker " + process.env.DGRM_TEST_PI.includes("/pi/node_modules/") + "\\n");\n`);
  version("0.1.0");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", remote);
  commit();
  git("tag", "v0.1.0");
  git("push", "-q", "origin", "main", "v0.1.0");
  version("0.2.0");
  commit();

  writeFileSync(join(tools, "npm"), `#!/bin/sh
echo "npm $1 $2$DGRM_TEST_PI" >> "${log}"
[ "$1" = test ] && [ -e "${dir}/failing" ] && exit 1
[ "$1" = test ] && [ -e "${dir}/moving" ] && echo more > "${repo}/more"
if [ "$1" = install ]; then
  mkdir -p "$3/node_modules/.bin"
  printf '#!/bin/sh\\necho 1.99.0\\n' > "$3/node_modules/.bin/pi"
  chmod 755 "$3/node_modules/.bin/pi"
fi
exit 0
`, { mode: 0o755 });
  const release = (...args: string[]) =>
    spawnSync(process.execPath, [join(ROOT, "tools/release.ts"), ...args], {
      cwd: repo,
      encoding: "utf8",
      env: { HOME: dir, TMPDIR: tmp, PATH: [tools, dirname(process.execPath), process.env.PATH].join(delimiter), NO_COLOR: "1", DGRM_TEST_PI: "/made-up/pi" },
    });
  /** What the remote has. */
  const there = () => execFileSync("git", ["for-each-ref", "--format=%(refname) %(objectname)"], { cwd: remote, encoding: "utf8" }).trim().split("\n");
  return { dir, repo, tmp, log, git, write, version, commit, release, there };
}

test("release: without --push everything is checked and nothing is tagged or pushed", (t) => {
  const r = rig(t);
  // An agent has a branch of its own checked out.
  r.git("checkout", "-qb", "work");
  const before = r.there();
  const done = r.release();
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.match(done.stdout, /Everything passed for 0\.2\.0\. Nothing was tagged or pushed/);
  assert.match(done.stdout, /pi 1\.99\.0 passed\. NEWEST_PI .* can be raised/);
  assert.ok(done.stdout.includes(r.git("rev-parse", "HEAD")));
  assert.deepEqual(readFileSync(r.log, "utf8").trim().split("\n"), ["npm run check", "npm test ", "npm ci --omit=dev", "check own", "npm install --prefix", "check newest", "worker true"]);
  assert.deepEqual(r.there(), before);
  assert.equal(r.git("tag"), "v0.1.0");
  assert.deepEqual(readdirSync(r.tmp).filter((name) => name.startsWith("dgrm-")), []);
  assert.ok(!existsSync(join(r.dir, ".local")), "the usual places of dgrm stay as they are");
});

test("release: with --push the commit and its tag arrive together", (t) => {
  const r = rig(t);
  const done = r.release("--push");
  assert.equal(done.status, 0, done.stdout + done.stderr);
  const commit = r.git("rev-parse", "HEAD");
  assert.ok(r.there().includes(`refs/heads/main ${commit}`));
  assert.ok(r.there().includes(`refs/tags/v0.2.0 ${commit}`));
  // The same version is never released twice.
  assert.match(r.release().stderr, /0\.2\.0 is not above the highest tag, v0\.2\.0/);
});

test("release: a push that is refused leaves no tag", (t) => {
  const r = rig(t);
  writeFileSync(join(r.dir, "remote.git/hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const before = r.there();
  assert.equal(r.release("--push").status, 1);
  assert.deepEqual([r.there(), r.git("tag")], [before, "v0.1.0"]);
});

test("release: whatever does not fit ends it before anything is tagged", (t) => {
  const r = rig(t);
  const before = r.there();
  const refused = (reason: RegExp, ...args: string[]) => {
    const done = r.release(...args);
    assert.equal(done.status, 1, String(reason));
    assert.match(done.stderr, reason);
    assert.deepEqual([r.there(), r.git("tag")], [before, "v0.1.0"]);
  };
  refused(/Usage/, "--force");
  writeFileSync(join(r.dir, "failing"), "");
  refused(/"npm test" failed/, "--push");
  rmSync(join(r.dir, "failing"));
  writeFileSync(join(r.dir, "broken"), "");
  refused(/--check" failed/, "--push");
  rmSync(join(r.dir, "broken"));
  // Somebody works in the folder during the tests.
  writeFileSync(join(r.dir, "moving"), "");
  refused(/not committed:\n\?\? more/, "--push");
  rmSync(join(r.dir, "moving"));
  refused(/not committed/, "--push");
  rmSync(join(r.repo, "more"));
  r.git("checkout", "-qb", "work");
  refused(/Only main is released, but work/, "--push");
  r.git("checkout", "-q", "main");

  r.write("notes.md", "\u4e2d\u6587\n");
  r.commit();
  refused(/check-english\.py --all" failed/, "--push");
  r.git("reset", "-q", "--hard", "HEAD~1");
  r.git("reset", "-q", "--hard", "v0.1.0");
  r.version("0.3.0");
  r.commit();
  // Another commit reached main meanwhile.
  r.git("push", "-q", "origin", "HEAD:main");
  before.splice(0, before.length, ...r.there());
  r.git("reset", "-q", "--hard", "v0.1.0");
  r.version("0.2.0");
  r.commit();
  refused(/commits that are not in here/, "--push");
});
