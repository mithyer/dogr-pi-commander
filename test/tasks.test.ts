import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Note, type Order, type Task, TaskFolder, owesReport, tasksPlace } from "../src/tasks.ts";

/** A task without its id. */
const task: Omit<Task, "id"> = { role: "coder", title: "made-up", folder: "/work", models: [{ model: "local/fake" }], since: 1 };

/** Makes a place for tasks that is removed after the test. */
function place(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-tasks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "space");
}

test("place: in the state folder of the user", () => {
  assert.equal(tasksPlace({ HOME: "/home/x" }, "k"), "/home/x/.local/state/dogr-pi-commander/k");
  assert.equal(tasksPlace({ HOME: "/home/x", XDG_STATE_HOME: "/state" }, "k"), "/state/dogr-pi-commander/k");
});

test("create: ids count up, and only the user can read the folder", (t) => {
  const at = place(t);
  assert.deepEqual(TaskFolder.all(at), []);
  const first = TaskFolder.create(at, task);
  TaskFolder.create(at, { ...task, since: 2 });
  assert.deepEqual(TaskFolder.all(at).map((folder) => folder.task().id), ["c1", "c2"]);
  assert.equal(statSync(first.path).mode & 0o777, 0o700);
  assert.equal(statSync(join(first.path, "task.json")).mode & 0o777, 0o600);
  first.save({ ...first.task(), terminal: "t7" });
  assert.equal(first.task().terminal, "t7");
});

test("sessions: the agent's conversations are kept next to the tasks, and a kept one is never replaced", (t) => {
  const at = place(t);
  const folder = TaskFolder.create(at, task);
  const session = join(at, "..", "one.jsonl");
  const kept = join(at, "agent-conversations", "one.jsonl");
  folder.note({ kind: "started", pid: 1, session });
  folder.keepSessions();
  assert.ok(!existsSync(kept), "pi writes no file before something was said");
  writeFileSync(session, "whole");
  folder.keepSessions();
  assert.deepEqual([existsSync(session), readFileSync(kept, "utf8")], [false, "whole"]);
  assert.equal(statSync(join(at, "agent-conversations")).mode & 0o777, 0o700);
  // Somebody still had it open and wrote on.
  writeFileSync(session, "rest");
  folder.keepSessions();
  assert.deepEqual([readFileSync(session, "utf8"), readFileSync(kept, "utf8")], ["rest", "whole"]);
  // Something stands at the old place, so the kept one is opened where it is.
  assert.equal(folder.bringBackSession(), kept);
  rmSync(session);
  assert.equal(folder.bringBackSession(), session);
  assert.deepEqual([existsSync(kept), readFileSync(session, "utf8")], [false, "whole"]);
  // The newest one that was written counts: pi writes no file for a conversation in which nothing was said.
  folder.note({ kind: "started", pid: 1, session: join(at, "..", "never.jsonl") });
  assert.equal(folder.bringBackSession(), session);
  folder.keepSessions();
  folder.remove();
  assert.ok(existsSync(kept), "it outlives the files of its task");
  assert.deepEqual(TaskFolder.all(at), []);
  assert.equal(TaskFolder.create(at, task).task().id, "c1");
});

test("log: an unfinished line waits, a broken one is skipped", (t) => {
  const folder = TaskFolder.create(place(t), task);
  assert.deepEqual(folder.notes(), []);
  folder.note({ kind: "user" });
  appendFileSync(join(folder.path, "notes.jsonl"), 'not json\n{"kind":"en');
  assert.deepEqual(folder.notes(), [{ kind: "user" }]);
  appendFileSync(join(folder.path, "notes.jsonl"), 'ded"}\n');
  assert.deepEqual(folder.notes(), [{ kind: "user" }, { kind: "ended" }]);
});

test("owes: a report is owed from the instruction until it is there, in the conversation that knows it", () => {
  const orders: Order[] = [{ kind: "instruction", text: "a" }, { kind: "stop" }, { kind: "instruction", text: "b" }];
  const started = (session: string): Note => ({ kind: "started", pid: 1, session });
  const took = (order: number): Note => ({ kind: "took", order, at: 1 });
  const report: Note = { kind: "report", report: { outcome: "done", summary: "" }, at: 1 };
  const stopped: Note = { kind: "rest", why: "stopped" };
  assert.equal(owesReport([started("one")], orders), false);
  assert.equal(owesReport([started("one"), took(0), took(1), stopped], orders), true);
  assert.equal(owesReport([started("one"), took(0), report], orders), false);
  assert.equal(owesReport([started("one"), took(0), report, took(2), stopped], orders), true);
  // The agent never read an instruction that was cancelled.
  assert.equal(owesReport([started("one"), { kind: "took", order: 0, at: 1, dropped: true }, took(1), stopped], orders), false);
  // Closed and opened again it is the same conversation; one of the user's own is not.
  assert.equal(owesReport([started("one"), took(0), stopped, { kind: "ended" }, started("one")], orders), true);
  assert.equal(owesReport([started("one"), took(0), stopped, started("two")], orders), false);
});

test("kept: the entry after a call takes the place of the one before it, for each folder", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-kept-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const folder = TaskFolder.create(dir, { role: "coder", title: "made-up", folder: "/made-up", models: [{ model: "made-up/fake" }], since: 1 });
  assert.deepEqual(folder.kept(), []);
  const one = { call: "1", what: "git restore .", folder: "/made-up", tree: "abc", refs: ["abc refs/heads/main"], at: 1 };
  const other = { ...one, folder: "/made-up/sub" };
  for (const kept of [one, other, { ...one, refs: [] }]) folder.keep(kept);
  assert.deepEqual(folder.kept(), [{ ...one, refs: [] }, other]);
});
