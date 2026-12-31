// When something that the commander was told counts as told.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Delivery, Undelivered } from "../src/delivery.ts";
import { tasksPlace } from "../src/tasks.ts";

test("delivery: a message counts once pi went on after it, and one of another conversation never does", () => {
  const delivery = new Delivery();
  const done: string[] = [];
  const send = (content: string, name = content) => delivery.sent(content, () => done.push(name));
  send("one");
  send("same", "first");
  send("same", "second");
  delivery.written();
  delivery.arrived("made-up");
  assert.deepEqual([done, delivery.pending], [[], false]);
  delivery.arrived("same");
  assert.deepEqual([done, delivery.pending], [[], true], "pi has not written it yet");
  delivery.written();
  delivery.written();
  assert.deepEqual([done, delivery.pending], [["first"], false]);
  delivery.arrived("one");
  delivery.forget();
  delivery.written();
  delivery.arrived("same");
  delivery.written();
  assert.deepEqual(done, ["first"]);
});

test("notes: they stay in the file until they were told", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-delivery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir };
  const notes = new Undelivered(env, "key");
  assert.deepEqual(notes.take(), []);
  notes.keep({ text: "a" });
  notes.keep({ text: "b", wake: true });
  notes.keep({ text: "a" });
  notes.drop("a");
  notes.drop("made-up");
  const later = new Undelivered(env, "key");
  assert.deepEqual(later.notes, [{ text: "b", wake: true }, { text: "a" }]);
  assert.deepEqual(later.take(), [{ text: "b", wake: true }, { text: "a" }]);
  assert.deepEqual(notes.notes, []);
  writeFileSync(join(tasksPlace(env, "key"), "undelivered.json"), "{");
  assert.deepEqual(notes.notes, []);
});
