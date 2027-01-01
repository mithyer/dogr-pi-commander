import assert from "node:assert/strict";
import { test } from "node:test";
import { type Run, type Work, runsOf, touchedChecks, uncheckedOf, undecidedOf, commandFor, covers } from "../src/review.ts";
import type { Note, Order, Task } from "../src/tasks.ts";

/** A run from one made-up tree to another that changed some files. */
const run = (before: string, after: string, more: Partial<Run> = {}): Run => ({ before, after, files: [`${after}.ts`], from: 1, to: 2, reviews: [], ...more });

/** What a debugger did. */
const work = (id: string, runs: Run[], more: Partial<Task> = {}, gone = false): Work => ({
  task: { id, role: "debugger", title: "made-up", folder: "/made-up", models: [{ model: "a/b" }], since: 1, ...more },
  runs,
  gone,
});

/** A reviewer whose one run left the folder as it was. */
const reviewer = (outcome: Run["outcome"], reviews: string[], after = "t9") => work("d2", [run("t9", after, { outcome: outcome!, reviews })]);

/** The changes as `before-after`. */
const changes = (author: Work, ...reviewers: Work[]) => uncheckedOf(author, reviewers).map(({ before, after }) => `${before}-${after}`);

test("runs: from the notes, with what a reviewer was asked to judge", () => {
  const runs = runsOf(
    [
      { kind: "took", order: 0, at: 1 },
      { kind: "before", tree: "t0", at: 2 },
      { kind: "took", order: 1, at: 3 },
      { kind: "report", report: { outcome: "done", summary: "" }, at: 4 },
      { kind: "after", tree: "t1", files: ["a"], at: 5 },
      { kind: "before", tree: "t1", at: 6 },
      { kind: "after", at: 7 },
      { kind: "before", tree: "t2", at: 8 },
    ],
    [{ kind: "instruction", reviews: ["x"] }, { kind: "instruction", reviews: ["x", "y"] }],
  );
  assert.deepEqual(runs, [
    { before: "t0", after: "t1", files: ["a"], from: 2, to: 5, reviews: ["x", "y"], outcome: "done" },
    { before: "t1", files: [], from: 6, to: 7, reviews: ["x", "y"] },
    { before: "t2", files: [], from: 8, reviews: ["x", "y"] },
  ]);
});

test("unchecked: until a reviewer that wrote nothing passes it", () => {
  const author = work("d1", [run("t0", "t1")]);
  assert.deepEqual(changes(author), ["t0-t1"]);
  assert.deepEqual(changes(author, reviewer("done", ["t1"])), []);
  assert.deepEqual(changes(author, reviewer("failed", ["t1"])), ["t0-t1"]);
  assert.deepEqual(changes(author, reviewer("rejected", ["t1"])), ["t0-t1"]);
  // It changed a file itself, so it judged something else.
  assert.deepEqual(changes(author, reviewer("done", ["t1"], "t8")), ["t0-t1"]);
  assert.deepEqual(changes(work("d1", [run("t0", "t1")], { accepted: ["t1"] })), []);
  assert.deepEqual(changes(work("d1", [run("t0", "t0")])), []);
});

test("unchecked: runs that follow each other are one change, and a passed one stays passed", () => {
  const twice = work("d1", [run("t0", "t1"), run("t1", "t2")]);
  assert.deepEqual(changes(twice), ["t0-t2"]);
  assert.deepEqual(changes(twice, reviewer("done", ["t1"])), ["t1-t2"]);
  // What was added and taken back leaves nothing to judge, unless it had been passed.
  const back = work("d1", [run("t0", "t1"), run("t1", "t0")]);
  assert.deepEqual(changes(back), []);
  assert.deepEqual(changes(back, reviewer("done", ["t1"])), ["t1-t0"]);
  // Something happened between the two: two changes.
  assert.deepEqual(changes(work("d1", [run("t0", "t1"), run("t5", "t6")])), ["t0-t1", "t5-t6"]);
});

test("unchecked: a run that was cut off counts as unknown, one that goes on is not judged yet", () => {
  const open: Run = { before: "t0", files: [], from: 7, reviews: [] };
  assert.deepEqual(changes(work("d1", [open])), []);
  const [lost] = uncheckedOf(work("d1", [open], {}, true), []);
  assert.deepEqual(lost, { task: "d1", key: "unknown:7", files: [] });
  assert.deepEqual(uncheckedOf(work("d1", [open, run("t1", "t1")]), []), [lost]);
  assert.deepEqual(uncheckedOf(work("d1", [open], { accepted: ["unknown:7"] }, true), []), []);
  // Opened again after a crash it may only read, and then no further run is noted that would show the first one as over.
  const crashed = runsOf([{ kind: "took", order: 0, at: 6 }, { kind: "before", tree: "t0", at: 7 }, { kind: "reopened", orders: 1, at: 9 }], [{ kind: "instruction" }]);
  assert.deepEqual(uncheckedOf(work("d1", crashed), []), [lost]);
});

test("touched: a file with a check that a later run changed", () => {
  const debuggers = [work("d1", [run("t0", "t1", { files: ["a.test.ts", "b.test.ts"], from: 1, to: 2 })])];
  const coder = [run("t1", "t2", { files: ["a.test.ts", "code.ts"], from: 3, to: 4 })];
  assert.deepEqual(touchedChecks(coder, debuggers), ["a.test.ts"]);
  // The check came after the coder's run.
  assert.deepEqual(touchedChecks([run("t1", "t2", { files: ["a.test.ts"], from: 0 })], debuggers), []);
});

test("undecided: what a coder changed since the last decision, summed over its runs", () => {
  const coder = (runs: Run[], gone = false) => work("c1", runs, { role: "coder" }, gone);
  const two = [run("t0", "t1", { from: 1, to: 2, lines: [3, 1] }), run("t1", "t2", { from: 3, to: 4, lines: [2, 0], files: ["t1.ts", "b.ts"] })];
  assert.deepEqual(undecidedOf(coder(two), [], 0), { task: "c1", files: ["t1.ts", "b.ts"], added: 5, removed: 1 });
  assert.deepEqual(undecidedOf(coder(two), [], 2), { task: "c1", files: ["t1.ts", "b.ts"], added: 2, removed: 0 });
  assert.equal(undecidedOf(coder(two), [], 4), undefined);
  assert.equal(undecidedOf(coder([run("t0", "t0", { files: [] })]), [2], 0), undefined, "nothing changed");
  const { after: _, ...cut } = run("t0", "t1", { files: [] });
  assert.equal(undecidedOf(coder([cut]), [], 0)?.unknown, true);
  const { to: __, ...open } = cut;
  assert.equal(undecidedOf(coder([open]), [], 0), undefined, "it goes on");
  assert.equal(undecidedOf(coder([open], true), [], 0)?.unknown, true);
  // A folder under no git has no runs; only that the coder finished is known.
  assert.deepEqual(undecidedOf(coder([]), [5], 0), { task: "c1", files: [], added: 0, removed: 0, unknown: true });
  assert.equal(undecidedOf(coder([]), [5], 5), undefined);
  assert.equal(undecidedOf(coder([]), [], 0), undefined);
});

test("command: only the files of the change are shown, as far as their names need no quotes", () => {
  const change = { task: "d1", key: "b", before: "a", after: "b" };
  assert.equal(commandFor({ ...change, files: ["x/a.ts", "b.md"] }), "git diff a b -- :/x/a.ts :/b.md");
  assert.equal(commandFor({ ...change, files: ["a.ts", "$(b).ts"] }), "git diff a b");
  assert.equal(commandFor({ ...change, files: Array(31).fill("a.ts") }), "git diff a b");
});

test("thread: a run belongs to the thread of the instruction it began with", () => {
  const orders: Order[] = [{ kind: "instruction", thread: "t1" }, { kind: "instruction", thread: "t2" }, { kind: "instruction" }];
  const notes: Note[] = orders.flatMap((_, order): Note[] => [
    { kind: "took", order, at: order },
    { kind: "before", tree: "a", at: order },
    { kind: "after", tree: "a", files: [], at: order },
  ]);
  assert.deepEqual(runsOf(notes, orders).map(({ thread }) => thread), ["t1", "t2", undefined]);
});

test("undecided: a merge in one of the runs that wait is told, and all files stay in the change", () => {
  const notes: Note[] = [{ kind: "before", tree: "t0", at: 1 }, { kind: "after", tree: "t1", files: ["a.ts", "b.ts"], lines: [10, 3], merge: true, at: 2 }];
  const own = run("t1", "t2", { files: ["c.ts"], from: 3, to: 4, lines: [1, 0] });
  const coder = work("c1", [...runsOf(notes, []), own], { role: "coder" });
  assert.deepEqual(undecidedOf(coder, [], 0), { task: "c1", files: ["a.ts", "b.ts", "c.ts"], added: 11, removed: 3, merge: true });
  assert.deepEqual(undecidedOf(coder, [], 2), { task: "c1", files: ["c.ts"], added: 1, removed: 0 }, "the merge was decided about");
});

test("covers: what was done in a thread is settled only there, and what was done in none by everything", () => {
  assert.deepEqual([covers("t1", "t1"), covers("t2", "t1"), covers(undefined, "t1")], [true, false, false]);
  assert.deepEqual([covers("t1", undefined), covers(undefined, undefined)], [true, true]);
});
