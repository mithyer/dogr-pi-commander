// Runs `dgrm --check` of a copy of this program with the real pi of node_modules. No model is called.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";

/** The folder of the program. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** An installed copy of the program, and what runs its check in an empty home. */
function rig(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-probe-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const copy = join(dir, "0.2.0");
  for (const name of ["bin", "src", "extensions", "prompts", "package.json"]) cpSync(join(ROOT, name), join(copy, name), { recursive: true });
  // As in an installation: only the package of the window is there, and what the extensions need comes from pi.
  mkdirSync(join(copy, "node_modules/@earendil-works"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules/@earendil-works/pi-tui"), join(copy, "node_modules/@earendil-works/pi-tui"));
  symlinkSync("0.2.0", join(dir, "current"));
  const [home, tmp] = [join(dir, "home"), join(dir, "tmp")];
  mkdirSync(home);
  mkdirSync(tmp);
  const check = (pi = join(ROOT, "node_modules/.bin/pi"), cwd = dir) =>
    spawnSync(process.execPath, [join(copy, "bin/dgrm.js"), "--check"], { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, TMPDIR: tmp, DOGR_PI: pi } });
  return { dir, copy, home, tmp, check };
}

test("check: the real pi loads both extensions, and nothing stays behind", (t) => {
  const { copy, home, tmp, check } = rig(t);
  const done = check();
  assert.deepEqual([done.status, done.stdout, done.stderr], [0, "", ""]);
  assert.deepEqual(readdirSync(home), []);
  assert.deepEqual(readdirSync(tmp).filter((name) => name.startsWith("dgrm-")), []);
  assert.deepEqual(readdirSync(join(copy, "users")), [], "nobody counts as using this version");
});

test("check: an extension that does not load is refused, and the reason is told", (t) => {
  for (const [name, called] of [["commander", "commander"], ["worker", "agents"]] as const) {
    const { copy, check } = rig(t);
    writeFileSync(join(copy, "extensions", `${name}.ts`), `throw new Error("made-up damage of ${name}");\n`);
    const done = check();
    assert.equal(done.status, 1, name);
    assert.match(done.stderr, new RegExp(`did not load the extension of the ${called}[^]*made-up damage of ${name}`));
  }
});

test("check: an extension that loads and does nothing is refused", (t) => {
  const { copy, check } = rig(t);
  writeFileSync(join(copy, "extensions/commander.ts"), "export default function nothing() {}\n");
  const done = check();
  assert.equal(done.status, 1);
  assert.match(done.stderr, /dgrm-stop-all is missing/);
});

test("check: a pi that is named from the present folder is found", (t) => {
  const { check } = rig(t);
  const done = check("./node_modules/.bin/pi", ROOT);
  assert.deepEqual([done.status, done.stderr], [0, ""]);
});

test("check: a pi that hangs is given up before an older window gives up on the check", (t) => {
  const { dir, check } = rig(t);
  const pi = join(dir, "pi");
  writeFileSync(pi, '#!/bin/sh\n[ "$1" = --version ] && echo 1.11.0 && exit\nexec sleep 60\n', { mode: 0o755 });
  const begun = Date.now();
  const done = check(pi);
  assert.equal(done.status, 1);
  assert.match(done.stderr, /took too long/);
  assert.ok(Date.now() - begun < 28_000, "older windows wait 30 seconds");
});
