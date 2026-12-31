// Which version runs and which one is installed, with made-up installations.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { VERSION, installedIn, isNewer, newerInstalled, noteWorks, removeUnused, startProgram, useVersion, versionBefore, versionOf } from "../src/version.ts";

/** Makes a folder with these versions, as install.sh lays them out, and points `current` at one of them. */
function installation(t: TestContext, versions: string[], current?: string) {
  const home = mkdtempSync(join(tmpdir(), "dgrm-versions-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const version of versions) {
    mkdirSync(join(home, version, "bin"), { recursive: true });
    writeFileSync(join(home, version, "package.json"), JSON.stringify({ version }));
    writeFileSync(join(home, version, "bin", "dgrm.js"), "");
  }
  if (current) symlinkSync(current, join(home, "current"));
  return home;
}

test("versionOf: reads package.json, and nothing where there is none", (t) => {
  const home = installation(t, ["0.2.0"]);
  assert.equal(versionOf(join(home, "0.2.0")), "0.2.0");
  assert.equal(versionOf(home), undefined);
  writeFileSync(join(home, "0.2.0", "package.json"), "{");
  assert.equal(versionOf(join(home, "0.2.0")), undefined);
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
});

test("isNewer: compares numbers, not texts", () => {
  for (const [one, other] of [["0.10.0", "0.9.0"], ["1.0.0", "0.99.99"], ["0.2.1", "0.2.0"]] as const) {
    assert.equal(isNewer(one, other), true, `${one} ${other}`);
    assert.equal(isNewer(other, one), false, `${other} ${one}`);
  }
  for (const [one, other] of [["0.2.0", "0.2.0"], ["unknown", "0.2.0"], ["0.2.0", ""]] as const) assert.equal(isNewer(one, other), false);
});

test("newerInstalled: only a newer version counts, never an older one", (t) => {
  const home = installation(t, ["0.2.0", "0.3.0"], "0.3.0");
  assert.equal(newerInstalled(join(home, "0.2.0")), "0.3.0");
  assert.equal(newerInstalled(join(home, "0.3.0")), undefined);
  const back = installation(t, ["0.2.0", "0.3.0"], "0.2.0");
  assert.equal(newerInstalled(join(back, "0.3.0")), undefined);
  // A copy of the repository has no `current` beside it.
  assert.equal(newerInstalled(join(installation(t, ["0.2.0"]), "0.2.0")), undefined);
});

test("startProgram: goes through current where there is one", (t) => {
  const home = installation(t, ["0.2.0", "0.3.0"], "0.3.0");
  assert.equal(startProgram(join(home, "0.2.0")), join(home, "current", "bin", "dgrm.js"));
  const alone = installation(t, ["0.2.0"]);
  assert.equal(startProgram(join(alone, "0.2.0")), join(alone, "0.2.0", "bin", "dgrm.js"));
  assert.deepEqual([installedIn(join(home, "0.2.0")), installedIn(join(alone, "0.2.0"))], [home, undefined]);
});

test("versionBefore: the newest older one that worked, and without a note the newest older one", (t) => {
  const home = installation(t, ["0.9.9", "0.10.0", "0.10.0-2", "0.10.0-10", "0.11.0", "0.12.0"], "0.11.0");
  assert.equal(versionBefore("0.11.0", home), join(home, "0.10.0-10"));
  noteWorks(join(home, "0.9.9"));
  noteWorks(join(home, "0.11.0"));
  assert.equal(versionBefore("0.11.0", home), join(home, "0.9.9"));
  assert.equal(versionBefore("0.9.9", home), undefined);
  const alone = installation(t, ["0.1.0", "0.2.0"]);
  noteWorks(join(alone, "0.1.0"));
  assert.ok(!existsSync(join(alone, "0.1.0", "worked")));
  assert.equal(versionBefore("0.2.0", alone), undefined);
});

test("removeUnused: an older version goes once no process uses it, a newer one and the one before stay", (t) => {
  const home = installation(t, ["0.1.8", "0.1.9", "0.2.0", "0.3.0", "0.4.0"], "0.3.0");
  noteWorks(join(home, "0.1.8"));
  writeFileSync(join(home, "notes"), "mine");
  const leave = useVersion(join(home, "0.2.0"));
  // A process that ended without taking its note back, as after a crash.
  mkdirSync(join(home, "0.1.9", "users"));
  writeFileSync(join(home, "0.1.9", "users", "1"), "5");
  const asked: number[][] = [];
  const runs = (pid: number, since: number) => (asked.push([pid, since]), pid === process.pid);
  removeUnused(runs, join(home, "0.3.0"));
  assert.deepEqual(readdirSync(home).sort(), ["0.1.8", "0.2.0", "0.3.0", "0.4.0", "current", "notes"]);
  assert.deepEqual(asked[0], [1, 5]);
  leave();
  removeUnused(runs, join(home, "0.3.0"));
  assert.deepEqual(readdirSync(home).sort(), ["0.1.8", "0.3.0", "0.4.0", "current", "notes"]);
});

test("useVersion: a copy of the repository gets no notes and loses nothing", (t) => {
  const home = installation(t, ["0.1.0", "0.2.0"]);
  useVersion(join(home, "0.2.0"))();
  removeUnused(() => false, join(home, "0.2.0"));
  assert.ok(!existsSync(join(home, "0.2.0", "users")));
  assert.deepEqual(readdirSync(home).sort(), ["0.1.0", "0.2.0"]);
});
