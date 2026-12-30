// Who may look at a repair again, and how the repair stands, from made-up logs.

import assert from "node:assert/strict";
import { test } from "node:test";
import { type Said, findingOf, keepsFailing, repairOf, saidBy } from "../src/recheck.ts";
import type { Note, Order } from "../src/tasks.ts";

/** A report that was asked for right before it was handed in. */
const said = (by: string, outcome: Said["outcome"], at: number, thread?: string): Said => ({ by, outcome, at, asked: at - 1, ...(thread ? { thread } : {}) });
const order = (at: number): Order => ({ kind: "instruction", text: "x", at });

test("finding: stands until a debugger passes the work, or the check was left out and the work went on", () => {
  const found = said("d1", "rejected", 10);
  const by = (checks: Said[], skipped?: number, orders: Order[] = [], threads: string[] = []) => findingOf({ skipped }, orders, checks, threads)?.by;
  assert.equal(by([]), undefined);
  assert.equal(by([found]), "d1");
  assert.equal(by([found, said("d1", "done", 20)]), undefined);
  assert.equal(by([found, said("d1", "failed", 20), said("d1", "question", 30)]), "d1", "it judged nothing since");
  assert.equal(by([said("d2", "rejected", 30), found]), "d2", "the last one counts, whatever the order of the files");
  assert.equal(by([found], 20), "d1", "leaving the check out alone opens no way around");
  assert.equal(by([found], 20, [order(15)]), "d1");
  assert.equal(by([found], 20, [order(25)]), undefined);
  assert.equal(by([found], 5, [order(25)]), "d1", "it was left out before the finding");
  // What was found in one thread is no matter of another.
  const inThread = said("d1", "rejected", 10, "t1");
  assert.equal(by([inThread], undefined, [], ["t2"]), undefined);
  assert.equal(by([inThread, said("d2", "done", 20, "t2")], undefined, [], ["t2", "t1"]), "d1");
});

test("finding: a report knows its instruction and its thread", () => {
  const orders: Order[] = [{ ...order(1), thread: "t1" }, { kind: "stop" } as Order, order(5)];
  const report = (outcome: Said["outcome"], at: number): Note => ({ kind: "report", report: { outcome, summary: "x" }, at });
  const notes: Note[] = [{ kind: "took", order: 0, at: 2 }, report("rejected", 3), { kind: "took", order: 1, at: 4 }, { kind: "took", order: 2, at: 6 }, report("done", 7)];
  assert.deepEqual(saidBy("d1", notes, orders), [
    { by: "d1", outcome: "rejected", at: 3, asked: 1, thread: "t1" },
    { by: "d1", outcome: "done", at: 7, asked: 5 },
  ]);
});

test("failing: twice in a row, and a run that somebody ended does not count", () => {
  const took = (index: number): Note => ({ kind: "took", order: index, at: 1 });
  const rest = (why: "error" | "silent" | "stopped" | "report"): Note => ({ kind: "rest", why, at: 1 });
  const report = (outcome: Said["outcome"]): Note => ({ kind: "report", report: { outcome, summary: "x" }, at: 1 });
  const orders = [order(1), order(2), order(3)];
  const fails = (notes: Note[], gone = false) => keepsFailing(notes, orders, gone);
  assert.equal(fails([took(0), rest("error")]), false);
  assert.equal(fails([took(0), rest("error"), took(1), rest("silent")]), true);
  assert.equal(fails([took(0), report("failed"), rest("report"), took(1), report("failed"), rest("report")]), true);
  assert.equal(fails([took(0), rest("error"), took(1), report("rejected"), rest("report"), took(2), rest("error")]), false);
  assert.equal(fails([took(0), rest("stopped"), took(1), rest("stopped")]), false);
  assert.equal(fails([took(0), { kind: "reopened", orders: 1, at: 1 }, took(1)]), false, "the second run goes on");
  assert.equal(fails([took(0), { kind: "reopened", orders: 1, at: 1 }, took(1)], true), true, "it crashed twice");
});

test("repair: waits until somebody looks at it", () => {
  const found = said("d1", "rejected", 10);
  const repaired = said("c1", "done", 20);
  assert.equal(repairOf([found], [said("c1", "done", 5)], []), undefined, "not repaired");
  assert.equal(repairOf([found], [{ ...repaired, asked: 9 }], []), undefined, "asked for before the finding");
  assert.equal(repairOf([found], [said("c1", "failed", 20)], []), undefined);
  assert.equal(repairOf([found], [repaired], []), "waiting");
  assert.equal(repairOf([found], [repaired], [said("d2", "done", 15)]), "waiting", "that was before the repair");
  assert.equal(repairOf([found], [repaired], [said("d2", "done", 30)]), "passed");
  assert.equal(repairOf([found], [repaired], [said("d2", "rejected", 30)]), undefined);
  const later = [repaired, said("c1", "done", 40)];
  assert.equal(repairOf([found], later, [said("d2", "rejected", 50)]), "waiting", "that was about later work");
  assert.equal(repairOf([found], later, [said("d2", "done", 30), said("d2", "rejected", 50)]), "passed");
  assert.equal(repairOf([found, said("d1", "done", 30)], [repaired], []), undefined, "it looked again");
  assert.equal(repairOf([found, said("d1", "rejected", 30)], [repaired], []), undefined);
  assert.equal(repairOf([{ ...found, thread: "t1" }], [{ ...repaired, thread: "t2" }], []), undefined, "another matter");
});
