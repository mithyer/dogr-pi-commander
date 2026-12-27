// What the commander and an agent said to each other, from made-up files of tasks.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Note, type Order, type Report, TaskFolder } from "../src/tasks.ts";
import { ExchangeReader, type Turn, latest, turnsOf } from "../src/ui/exchange.ts";

const order = (text: string): Order => ({ kind: "instruction", text });
const ask = (id: number, what: string): Note => ({ kind: "ask", question: { id, tool: "bash", what, reason: "made-up" }, at: 1 });
const report = (more: Partial<Report>): Note => ({ kind: "report", report: { outcome: "done", summary: "All good.", ...more }, at: 1 });

test("turns: everything stands in its order, with who decided what", () => {
  const notes: Note[] = [
    { kind: "started", pid: 1 },
    { kind: "took", order: 0, at: 1 },
    { kind: "busy", by: "commander" },
    ask(1, "curl example.com"),
    { kind: "answered", id: 1, allow: false, by: "commander" },
    // The user was asked in the pane of the agent: that was no exchange with the commander.
    { kind: "answered", id: 0, allow: true, by: "user" },
    { kind: "model", model: "b/two", after: "a/one" },
    { kind: "after", files: ["a.ts"], lines: [3, 1], at: 2 },
    report({ question: "Which one?", outcome: "question" as Report["outcome"], checks: [{ command: "npm test", passed: true }], commits: ["abc1"] }),
    { kind: "rest", why: "report" },
    { kind: "took", order: 1, at: 3 },
    ask(2, "npm publish"),
    { kind: "rest", why: "error", error: "away" },
  ];
  assert.deepEqual(turnsOf(notes, [order("Do it."), { kind: "stop" }, order("Go on.")]), [
    { kind: "order", text: "Do it." },
    { kind: "ask", text: "bash: curl example.com", verdict: "bad", word: "refused by the commander" },
    { kind: "event", text: "Went from a/one to b/two" },
    { kind: "event", text: "Changed 1 file, +3 -1: a.ts" },
    { kind: "report", text: "Which one?\n\nAll good.", facts: ["Passed: npm test", "Commits: abc1"], verdict: "attention", word: "question" },
    { kind: "event", text: "The commander interrupted it" },
    { kind: "ask", text: "bash: npm publish", word: "not answered" },
    { kind: "event", text: "Its model failed: away", verdict: "bad" },
    { kind: "order", text: "Go on.", word: "not taken yet" },
  ]);
});

test("rejected: the debugger did its work, so what it found is no failure of it", () => {
  const [found, failed] = turnsOf([report({ outcome: "rejected" }), report({ outcome: "failed" })], []);
  assert.deepEqual([found!.verdict, found!.word], ["attention", "found problems"]);
  assert.deepEqual([failed!.verdict, failed!.word], ["bad", "failed"]);
});

test("turns: what an agent wrote cannot break the window", () => {
  const broken = report({ summary: "a\x1b[2Jb", checks: "none" as any, files: [undefined] as any });
  const [turn] = turnsOf([broken], []);
  assert.ok(!JSON.stringify(turn).includes("\\u001b"));
  assert.equal(turn!.kind, "report");
});

test("latest: the last instruction, the number of answered questions and the newest two", () => {
  const asked = (verdict: Turn["verdict"]): Turn => ({ kind: "ask", text: "bash: x", verdict });
  const turns: Turn[] = [
    { kind: "order", text: "old" },
    { kind: "report", text: "old" },
    { kind: "order", text: "new" },
    ...[asked("good"), asked("bad"), asked("good")],
    { kind: "event", text: "first" },
    { kind: "event", text: "second" },
    { kind: "ask", text: "bash: open" },
  ];
  assert.deepEqual(latest(turns).map(({ text }) => text), ["new", "Asked about 3 tool calls, 1 refused", "second", "bash: open"]);
  assert.deepEqual(latest([]), []);
});

test("turns: an agent that was opened again, with the instruction it had never taken", () => {
  const turns = turnsOf([{ kind: "took", order: 0, at: 1 }, ask(1, "made-up"), { kind: "ended" }, { kind: "reopened", orders: 3, at: 2 }], [order("one"), order("two"), { kind: "end" }, order("three")]);
  assert.deepEqual(turns.map(({ text, word }) => [text, word]), [
    ...[["one", undefined], ["bash: made-up", "not answered"], ["two", "never taken"], ["Opened again", undefined], ["three", "not taken yet"]],
  ]);
});

test("reader: the newest comes first among equals, also with more than nine of a role", (t) => {
  const place = mkdtempSync(join(tmpdir(), "dgrm-exchange-"));
  t.after(() => rmSync(place, { recursive: true, force: true }));
  for (let since = 1; since <= 11; since++) {
    TaskFolder.create(place, { role: since % 5 ? "coder" : "planner", title: `${since}`, folder: "/made-up", models: [{ model: "a/b" }], since });
  }
  assert.deepEqual(new ExchangeReader(place).read()?.map(({ agent }) => Number(agent.title)), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
});

test("reader: urgent agents come first, a broken task is left out, and nothing is said twice", (t) => {
  const place = mkdtempSync(join(tmpdir(), "dgrm-exchange-"));
  t.after(() => rmSync(place, { recursive: true, force: true }));
  const reader = new ExchangeReader(place);
  assert.equal(reader.read(), undefined);
  const make = (title: string) => TaskFolder.create(place, { role: "coder", title, folder: "/made-up", models: [{ model: "a/b" }], since: 1 });
  const [gone, rests, works, asks] = ["gone", "rests", "works", "asks"].map(make) as [TaskFolder, TaskFolder, TaskFolder, TaskFolder];
  for (const folder of [rests, works, asks]) {
    folder.order(order("Do it."));
    folder.note({ kind: "started", pid: process.pid });
    folder.note({ kind: "took", order: 0, at: 1 });
    folder.note({ kind: "busy", by: "commander" });
  }
  rests.note(report({}));
  rests.note({ kind: "rest", why: "report" });
  asks.note(ask(1, "curl example.com"));
  gone.markSeen({ notes: 0, gone: true });
  const titles = () => reader.read()?.map(({ agent }) => agent.title);
  assert.deepEqual(titles(), ["asks", "works", "rests", "gone"]);
  assert.equal(reader.read(), undefined, "nothing changed");
  gone.note({ kind: "reopened", orders: 0, at: Date.now() });
  gone.markSeen({ notes: 1, gone: false });
  assert.equal(reader.read()?.find(({ agent }) => agent.title === "gone")?.agent.state, "working", "it was opened again");
  gone.markSeen({ notes: 1, gone: true });
  asks.note({ kind: "answered", id: 1, allow: true, by: "commander" });
  assert.deepEqual(titles(), ["asks", "works", "rests", "gone"]);
  writeFileSync(join(works.path, "task.json"), "{");
  assert.deepEqual(titles(), ["asks", "rests", "gone"]);
});
