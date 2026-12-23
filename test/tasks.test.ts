import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Task, TaskFolder, tasksPlace } from "../src/tasks.ts";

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

test("log: an unfinished line waits, a broken one is skipped", (t) => {
  const folder = TaskFolder.create(place(t), task);
  assert.deepEqual(folder.notes(), []);
  folder.note({ kind: "user" });
  appendFileSync(join(folder.path, "notes.jsonl"), 'not json\n{"kind":"en');
  assert.deepEqual(folder.notes(), [{ kind: "user" }]);
  appendFileSync(join(folder.path, "notes.jsonl"), 'ded"}\n');
  assert.deepEqual(folder.notes(), [{ kind: "user" }, { kind: "ended" }]);
});
