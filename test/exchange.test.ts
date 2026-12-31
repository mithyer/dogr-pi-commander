// What the commander and an agent said to each other, from made-up files of tasks.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Note, type Order, type Report, TaskFolder } from "../src/tasks.ts";
import { ExchangeReader, type Turn, glance, turnsOf } from "../src/ui/exchange.ts";

const order = (text: string, gist?: string): Order => ({ kind: "instruction", text, ...(gist ? { gist } : {}) });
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
  assert.deepEqual(turnsOf(notes, [order("Do it.", " It is\n\x1b[2Jdone. "), { kind: "stop" }, order("Go on.")]), [
    { kind: "order", text: "Do it.", gist: "It is done.", at: 1 },
    { kind: "ask", text: "bash: curl example.com", verdict: "bad", word: "refused by the commander" },
    { kind: "event", text: "Went from a/one to b/two" },
    { kind: "event", text: "Changed 1 file, +3 -1: a.ts", counts: ["1 file +3 -1"] },
    {
      ...{ kind: "report", text: "Which one?\n\nAll good.", facts: ["Passed: npm test", "Commits: abc1"], verdict: "attention", word: "question" },
      ...{ counts: ["1 commit", "1 check passed"], at: 1 },
    },
    { kind: "event", text: "The commander interrupted it" },
    { kind: "ask", text: "bash: npm publish", word: "not answered" },
    { kind: "event", text: "Its model failed: away", verdict: "bad" },
    { kind: "order", text: "Go on.", word: "not taken yet" },
  ]);
});

test("passed: the user sees each call that ran without a question", () => {
  const passed: Note = { kind: "passed", tool: "bash", what: "curl\n\x1b[2J example.com", reason: "made-up", at: 5 };
  const [turn] = turnsOf([passed], []);
  assert.deepEqual([turn!.kind, turn!.word, turn!.verdict, turn!.at], ["ask", "ran without asking, as you set it", "attention", 5]);
  assert.match(turn!.text, /^bash: curl[^\x1b]*example\.com$/);
});

test("further: the user sees that later steps were allowed as well", () => {
  const turns = turnsOf([ask(1, "tap"), { kind: "answered", id: 1, allow: true, by: "commander", further: true }], []);
  assert.equal(turns[0]!.word, "allowed until its next instruction by the commander");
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

test("glance: the last round and those before, each from the oldest to the newest, with its time and what came of it", () => {
  const checks = [{ command: "a", passed: true }, { command: "b", passed: false }, { command: "c", passed: true }];
  const notes: Note[] = [
    { kind: "took", order: 0, at: 10 },
    ask(1, "x"),
    { kind: "answered", id: 1, allow: true, by: "commander" },
    report({ summary: "first", checks }),
    { kind: "after", files: ["a.ts", "b.ts"], lines: [3, 1], at: 20 },
    { kind: "rest", why: "report" },
    { kind: "took", order: 1, at: 30 },
    { kind: "took", order: 2, at: 40 },
    { kind: "model", model: "b/two", after: "a/one" },
    ask(2, "y"),
  ];
  const orders = [order("one"), order("two"), order("a hint"), order("three")];
  const texts = (turns: Turn[]) => turns.map(({ text }) => text);
  const first = glance(turnsOf(notes.slice(0, 6), orders.slice(0, 1)));
  assert.deepEqual([texts(first.round), first.earlier, first.began, first.ended], [["one", "first"], [], 10, 1]);
  assert.deepEqual(first.counts, ["2 files +3 -1", "2 of 3 checks passed"]);
  // A hint while the agent works does not begin a round, and only a question that waits is worth a line.
  const second = glance(turnsOf(notes, orders.slice(0, 3)));
  assert.deepEqual([texts(second.round), texts(second.earlier), second.began, second.ended], [["two", "a hint", "bash: y"], ["one", "first"], 30, undefined]);
  assert.deepEqual(second.counts, []);
  const stopped = glance(turnsOf([...notes, { kind: "rest", why: "error", error: "away", at: 50 }], orders));
  assert.deepEqual([texts(stopped.round), stopped.began], [["three"], undefined], "it was not taken yet");
  assert.deepEqual(texts(stopped.earlier), ["one", "first", "two", "a hint"], "a failure counts only while nothing came after it");
  assert.deepEqual(glance([]), { round: [], earlier: [], counts: [] });
});

test("turns: an agent that was opened again, with the instruction it had never taken", () => {
  const turns = turnsOf([{ kind: "took", order: 0, at: 1 }, ask(1, "made-up"), { kind: "ended" }, { kind: "reopened", orders: 3, at: 2 }], [order("one"), order("two"), { kind: "end" }, order("three")]);
  assert.deepEqual(turns.map(({ text, word }) => [text, word]), [
    ...[["one", undefined], ["bash: made-up", "not answered"], ["two", "never taken"], ["Opened again", undefined], ["three", "not taken yet"]],
  ]);
  assert.deepEqual(glance(turns).round.map(({ text }) => text), ["three"], "the time before does not count");
});

test("reader: the newest comes first among equals, also with more than nine of a role", (t) => {
  const place = mkdtempSync(join(tmpdir(), "dgrm-exchange-"));
  t.after(() => rmSync(place, { recursive: true, force: true }));
  for (let since = 1; since <= 11; since++) {
    TaskFolder.create(place, { role: since % 5 ? "coder" : "planner", title: `${since}`, folder: "/made-up", models: [{ model: "a/b" }], since });
  }
  assert.deepEqual(new ExchangeReader(place).read()?.map(({ agent }) => Number(agent.title)), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
});

test("reader: an agent has the goal of its thread, also when that ended or changes", (t) => {
  const place = mkdtempSync(join(tmpdir(), "dgrm-exchange-"));
  t.after(() => rmSync(place, { recursive: true, force: true }));
  const make = (title: string, thread?: string) => {
    const folder = TaskFolder.create(place, { role: "coder", title, folder: "/made-up", models: [{ model: "a/b" }], since: 1 });
    folder.order({ ...order("Do it."), ...(thread ? { thread } : {}) } as Order);
    return folder;
  };
  make("open", "t1");
  make("closed", "t2").markSeen({ notes: 0, gone: true });
  make("forgotten", "t3");
  make("none");
  const threads = (goal: string) =>
    writeFileSync(join(place, "threads.json"), JSON.stringify({ last: 3, threads: [{ id: "t1", goal, state: "open", since: 1 }, { id: "t2", goal: "Two", state: "dropped", since: 1, ended: 2 }] }));
  const reader = new ExchangeReader(place);
  const goals = () => {
    const found = reader.read();
    return found && Object.fromEntries(found.map(({ agent, goal }) => [agent.title, goal]));
  };
  threads("One");
  assert.deepEqual(goals(), { open: "One", closed: "Two", forgotten: undefined, none: undefined });
  assert.equal(goals(), undefined);
  threads("One, nearly done");
  assert.equal(goals()?.open, "One, nearly done");
  writeFileSync(join(place, "threads.json"), "{");
  assert.deepEqual(goals(), { open: undefined, closed: undefined, forgotten: undefined, none: undefined }, "the agents are there without it");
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

test("reader: what a closed agent said is not made into text again at each look", (t) => {
  const place = mkdtempSync(join(tmpdir(), "dgrm-exchange-"));
  t.after(() => rmSync(place, { recursive: true, force: true }));
  const make = (title: string) => TaskFolder.create(place, { role: "coder", title, folder: "/made-up", models: [{ model: "a/b" }], since: 1 });
  const [closed, open] = [make("closed"), make("open")];
  closed.note(report({ summary: "Closed words. ".repeat(1000) }));
  closed.markSeen({ notes: 1, gone: true });
  open.note({ kind: "started", pid: process.pid });
  const reader = new ExchangeReader(place);
  assert.equal(reader.read()?.length, 2);
  /** Looks once and tells what came of it and how much text was made for that. */
  const look = () => {
    const { stringify } = JSON;
    let length = 0;
    const mock = t.mock.method(JSON, "stringify", (value: unknown) => {
      const text = stringify(value);
      length += text?.length ?? 0;
      return text;
    });
    try {
      return { found: reader.read(), length };
    } finally {
      mock.mock.restore();
    }
  };
  const said = (found = reader.read()) => found?.map(({ agent, turns }) => [agent.title, turns.length]);
  const idle = look();
  assert.equal(idle.found, undefined);
  assert.ok(idle.length < 5000, `${idle.length} characters`);
  open.note(report({ summary: "Something new." }));
  const news = look();
  assert.deepEqual(said(news.found), [["open", 1], ["closed", 1]]);
  assert.ok(news.length < 5000, `${news.length} characters`);
  // One that goes away is a change, too, and so is a new one with its number.
  closed.remove();
  assert.deepEqual(said(), [["open", 1]]);
  assert.equal(reader.read(), undefined);
  mkdirSync(closed.path);
  closed.save({ id: "c1", role: "coder", title: "made again", folder: "/made-up", models: [{ model: "a/b" }], since: Date.now() });
  assert.deepEqual(said(), [["made again", 0], ["open", 1]]);
  assert.equal(reader.read(), undefined);
});

test("reader: a repaired finding is told until the debugger looked again, for code and for a plan", (t) => {
  for (const role of ["coder", "planner"] as const) {
    const place = mkdtempSync(join(tmpdir(), "dgrm-exchange-"));
    t.after(() => rmSync(place, { recursive: true, force: true }));
    const make = (more: object) => TaskFolder.create(place, { role, title: "x", folder: "/made-up", models: [{ model: "a/b" }], since: 1, ...more });
    const author = make({});
    const checker = make({ role: "debugger", checks: author.task().id });
    let now = 10;
    /** One round of an agent: its instruction and what it reports. */
    const round = (folder: TaskFolder, outcome: Report["outcome"]) => {
      const index = folder.orders().length;
      folder.order({ kind: "instruction", text: "x", at: now++ });
      folder.note({ kind: "took", order: index, at: now++ });
      folder.note({ kind: "report", report: { outcome, summary: "x" }, at: now++ });
      folder.note({ kind: "rest", why: "report", at: now++ });
    };
    const repair = () => new ExchangeReader(place).read()?.find(({ agent }) => agent.role === "debugger")?.repair;
    for (const folder of [author, checker]) folder.note({ kind: "started", pid: process.pid });
    round(author, "done");
    round(checker, "rejected");
    assert.equal(repair(), undefined);
    round(author, "done");
    assert.equal(repair(), "waiting", role);
    round(checker, "done");
    assert.equal(repair(), undefined);
  }
});
