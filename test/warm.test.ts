import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { Role } from "../src/roles.ts";
import { type Report, TaskFolder } from "../src/tasks.ts";
import { neededSoon } from "../src/warm.ts";

/** The time at which everything in these tests happens. */
const NOW = Date.now();

/** A time at which nobody is still reading a report of `NOW`. */
const LATER = NOW + 10 * 60_000;

/** Makes the place of a space and returns what adds an agent to it, which begins to work at once. */
function space(t: TestContext) {
  const place = mkdtempSync(join(tmpdir(), "dgrm-warm-"));
  t.after(() => rmSync(place, { recursive: true, force: true }));
  return (role: Role, checks?: string) => {
    const task = { role, title: "made-up", folder: "/made-up", models: [{ model: "made-up/fake" }], since: NOW };
    const folder = TaskFolder.create(place, { ...task, ...(checks ? { checks } : {}) });
    folder.note({ kind: "started", pid: process.pid, at: NOW });
    const work = () => {
      folder.order({ kind: "instruction", text: "made-up", at: NOW });
      folder.note({ kind: "took", order: folder.orders().length - 1, at: NOW });
      folder.note({ kind: "busy", by: "commander" });
    };
    const report = (outcome: Report["outcome"]) => {
      folder.note({ kind: "report", report: { outcome, summary: "made-up" }, at: NOW });
      folder.note({ kind: "rest", why: "report", at: NOW });
    };
    work();
    return { folder, work, report };
  };
}

test("coder: its cache is kept while a debugger checks its work, and until what was found is passed on", (t) => {
  const add = space(t);
  const coder = add("coder");
  coder.report("done");
  assert.equal(neededSoon(coder.folder, NOW), false, "nobody checks it");
  const checker = add("debugger", "c1");
  assert.equal(neededSoon(coder.folder, LATER), true);
  checker.report("rejected");
  assert.equal(neededSoon(coder.folder, NOW), true);
  assert.equal(neededSoon(coder.folder, LATER), false, "nobody passed it on");
  checker.work();
  checker.report("done");
  assert.equal(neededSoon(coder.folder, NOW), false, "nothing was found");
});

test("debugger: its cache is kept while the author corrects what it found", (t) => {
  const add = space(t);
  const coder = add("coder");
  coder.report("done");
  const checker = add("debugger", "c1");
  checker.report("failed");
  assert.equal(neededSoon(checker.folder, LATER), false);
  coder.work();
  assert.equal(neededSoon(checker.folder, LATER), true);
  coder.report("done");
  assert.equal(neededSoon(checker.folder, NOW), true, "it looks at the correction next");
  checker.work();
  checker.report("done");
  coder.work();
  assert.equal(neededSoon(checker.folder, NOW), false, "it is done, and the author does something else");
});

test("nobody: a planner, an agent whose partner is gone, and files that cannot be read", (t) => {
  const add = space(t);
  const planner = add("planner");
  planner.report("done");
  assert.equal(neededSoon(planner.folder, NOW), false);
  const coder = add("coder");
  coder.report("done");
  const checker = add("debugger", "c1");
  checker.folder.note({ kind: "ended" });
  assert.equal(neededSoon(coder.folder, NOW), false);
  assert.equal(neededSoon(new TaskFolder("/made-up/none"), NOW), false);
});
