// The ledger of the goals of a space, and the rule for which of them an instruction is.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { FollowUp } from "../src/followup.ts";
import { TaskFolder, tasksPlace } from "../src/tasks.ts";
import { type Meant, NEW, NONE, Threads } from "../src/threads.ts";

/** A state folder of its own, with ways to open the ledger as a new commander does. */
function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-threads-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { XDG_STATE_HOME: dir };
  const place = tasksPlace(env, "s1");
  mkdirSync(place, { recursive: true });
  return { env, place, file: join(place, "threads.json"), open: () => new Threads(env, "s1") };
}

const DAY = 24 * 60 * 60_000;

test("ids: none is used again, also after the thread was removed or the file was lost", (t) => {
  const { open, file, place } = scratch(t);
  const threads = open();
  assert.equal(threads.activate("one", undefined, 0).id, "t1");
  threads.close("done", undefined, 0);
  threads.prune(30 * DAY);
  assert.equal(threads.find("t1")?.state, "done");
  threads.prune(31 * DAY);
  assert.equal(threads.find("t1"), undefined);
  assert.equal(open().activate("two").id, "t2");
  // A parked thread did not end, so it is kept.
  open().parkAll();
  const later = open();
  later.prune(Date.now() + 90 * DAY);
  assert.deepEqual(later.parked.map(({ id }) => id), ["t2"]);

  const task = TaskFolder.create(place, { role: "coder", title: "x", folder: "/made-up", models: [], since: 1 });
  task.order({ kind: "instruction", text: "x", thread: "t7" });
  writeFileSync(file, "{broken");
  assert.deepEqual([open().open, open().parked], [[], []]);
  assert.equal(open().activate("after").id, "t8");
});

test("broken: an entry that cannot be read does not take the others with it", (t) => {
  const { open, file } = scratch(t);
  const whole = { id: "t2", goal: "whole", state: "open", since: 5 };
  writeFileSync(file, JSON.stringify({ threads: [null, 3, { ...whole, id: "x" }, { ...whole, goal: " " }, { ...whole, id: "t9", state: "odd" }, whole] }));
  assert.deepEqual(open().open, [whole]);
  assert.equal(open().activate("next", "new").id, "t3");
  for (const text of ["null", "[]", '{"threads":{}}']) {
    writeFileSync(file, text);
    assert.deepEqual(open().open, []);
  }
});

test("old goal: becomes the first thread once, and wake-ups without an open thread go", (t) => {
  const { env, open, file } = scratch(t);
  const followup = new FollowUp(env, "s1");
  followup.setGoal("Ship it", 5_000);
  followup.schedule(5, "space");
  followup.schedule(5, "own", Date.now(), "t1");
  followup.schedule(5, "stray", Date.now(), "t4");
  const threads = open();
  threads.takeOver(followup);
  assert.deepEqual(threads.open, [{ id: "t1", goal: "Ship it", state: "open", since: 5_000 }]);
  const kept = new FollowUp(env, "s1");
  assert.equal(kept.goal, undefined);
  assert.deepEqual(kept.scheduled.map(({ reason }) => reason).sort(), ["own", "space"]);

  // The commander ended before it could remove the goal: it is not taken over twice.
  kept.setGoal("Ship it", 5_000);
  const again = open();
  again.takeOver(kept);
  assert.equal(again.open.length, 1);
  assert.equal(kept.goal, undefined);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).threads.length, 1);
});

test("states: calls without a thread mean the only open one, and what is over stays over", (t) => {
  const threads = scratch(t).open();
  assert.equal(threads.close("done"), undefined);
  assert.throws(() => threads.activate(undefined), /summary is empty/);
  threads.activate("one");
  assert.equal(threads.activate("one, less left").id, "t1");
  threads.activate("two", "new");
  assert.throws(() => threads.activate("which?"), /2 threads are open.*t1 \("one, less left"\), t2 \("two"\)/);
  assert.throws(() => threads.close("done"), /2 threads are open/);
  assert.throws(() => threads.close("done", "new"), /goes with state "active" only/);
  assert.throws(() => threads.close("done", "t5"), /There is no thread "t5"/);
  assert.equal(threads.close("dropped", "t1")?.state, "dropped");
  assert.throws(() => threads.activate("again", "t1"), /t1 is dropped/);
  assert.throws(() => threads.close("parked", "t1"), /t1 is dropped already/);
  assert.deepEqual(threads.parkAll().map(({ id }) => id), ["t2"]);
  assert.deepEqual(threads.parkAll(), []);
  // Taken up as it was, or with new words; a parked one can also end.
  assert.equal(threads.activate(undefined, "t2").goal, "two");
  assert.throws(() => threads.activate(undefined, "t2"), /summary is empty/);
  threads.close("parked", "t2");
  assert.equal(threads.activate("next").id, "t3", "a parked thread is not taken up by accident");
  assert.equal(threads.close("done", "t2", 9)?.ended, 9);
});

test("is over: what ended or is not known any more, and not what is open or parked", (t) => {
  const threads = scratch(t).open();
  for (const goal of ["one", "two", "three"]) threads.activate(goal, NEW);
  threads.close("done", "t1");
  threads.close("parked", "t2");
  assert.deepEqual(["t1", "t2", "t3", "t9"].map((id) => threads.isOver(id)), [true, false, false, true]);
});

test("landed: only a thread that is open or done can land, and that is its end", (t) => {
  const { open } = scratch(t);
  const threads = open();
  assert.throws(() => threads.toLand(), /No thread is open/);
  threads.activate("one");
  assert.equal(threads.toLand().id, "t1");
  threads.close("parked", "t1");
  assert.throws(() => threads.land("t1"), /t1 is parked\. Open it first/);
  threads.activate(undefined, "t1");
  // Said to be done too early.
  threads.close("done", "t1", 5);
  assert.deepEqual([threads.land("t1", 9).state, threads.find("t1")?.ended], ["landed", 5]);
  assert.equal(open().find("t1")?.state, "landed", "it is kept");
  assert.throws(() => threads.land("t1"), /t1 is landed already/);
  assert.throws(() => threads.activate("again", "t1"), /t1 is landed/);
  threads.activate("two", "new");
  threads.close("dropped", "t2");
  assert.throws(() => threads.toLand("t2"), /t2 is dropped already/);
});

test("broken: threads that cannot be read are said to be missing, and the file is kept", (t) => {
  const { open, file } = scratch(t);
  assert.equal(open().lost, undefined, "no file yet");
  open().activate("one");
  assert.equal(open().lost, undefined);
  const whole = JSON.parse(readFileSync(file, "utf8"));
  for (const text of ["{broken", "null", JSON.stringify({ ...whole, threads: [...whole.threads, { id: "t2" }] })]) {
    writeFileSync(file, text);
    const threads = open();
    assert.equal(threads.lost, `${file}.broken`);
    threads.activate("after");
    assert.equal(readFileSync(threads.lost!, "utf8"), text);
  }
  assert.equal(open().lost, undefined);
});

test("order: a thread waits until those before it are over, never in a circle, and that survives a restart", (t) => {
  const { open } = scratch(t);
  const threads = open();
  threads.activate("one");
  threads.activate("two", NEW, 1, ["t1"]);
  threads.activate("three", NEW, 1, ["t2"]);
  const waits = (id: string) => open().waitsFor(open().find(id)!).map((each) => each.id);
  assert.deepEqual([waits("t1"), waits("t2"), waits("t3")], [[], ["t1"], ["t2"]]);
  assert.throws(() => threads.activate("one", "t1", 1, ["t3"]), /t1 after t3 after t2 after t1/);
  assert.throws(() => threads.activate("one", "t1", 1, ["t1"]), /t1 after t1/);
  assert.throws(() => threads.activate("one", "t1", 1, ["t9"]), /There is no thread "t9"/);
  assert.throws(() => threads.mayWrite("t2", "/a"), /t2 waits for t1 .*which is open/);
  threads.mayWrite("t2", "/a", false);
  threads.activate("two again", "t2");
  assert.deepEqual(waits("t2"), ["t1"], "left out, the order stays");
  threads.close("parked", "t1");
  assert.throws(() => threads.mayWrite("t2", "/a"), /which is parked/);
  threads.close("dropped", "t1");
  threads.mayWrite("t2", "/a");
  assert.deepEqual(threads.waiting("t1").map(({ id }) => id), ["t2"]);
  // Only the order changes, so the goal need not be said again.
  assert.equal(threads.activate(undefined, "t3", 1, [NONE]).goal, "three");
  assert.deepEqual(waits("t3"), []);
  assert.equal(threads.activate(" ", "t3", 1, ["t2"]).goal, "three");
  assert.deepEqual(waits("t3"), ["t2"]);
  assert.throws(() => threads.activate(undefined, NEW, 1, ["t2"]), /summary is empty/);
});

test("places: one open thread for each, submodules and the project around them are one, and a single goal is free", (t) => {
  const { open } = scratch(t);
  const threads = open();
  threads.activate("one");
  threads.mayWrite("t1", "/repo/a");
  threads.claim("t1", { folder: "/repo/a", branch: "main" });
  threads.mayWrite("t1", "/repo/b");
  threads.activate("two", NEW);
  assert.throws(() => threads.mayWrite("t1", "/repo/b"), /t1 works in \/repo\/a/);
  threads.mayWrite("t1", "/repo/a");
  assert.throws(() => threads.mayWrite("t2", "/repo"), /t1 \("one"\) is open and has \/repo\/a/);
  threads.mayWrite("t2", "/repo/b");
  threads.claim("t2", { folder: "/repo/b" });
  assert.deepEqual(open().find("t1")!.places, [{ folder: "/repo/a", branch: "main" }]);
  threads.close("parked", "t1");
  threads.mayWrite("t1", "/repo/b");
  threads.claim("t1", { folder: "/repo/b" });
  assert.equal(threads.find("t1")!.places!.length, 1, "only an open one takes a place");
  threads.claim("t2", { folder: "/repo/a" });
  assert.throws(() => threads.activate(undefined, "t1"), /t2 \("two"\) is open and has \/repo\/a/);
  threads.leave("/repo/a");
  assert.equal(threads.activate(undefined, "t1").state, "open");
  // Which repository a folder belonged to is known after it was left, also by the next commander.
  threads.claim("t1", { folder: "/repo/c" }, "/repo/.git");
  threads.leave("/repo/c");
  assert.equal(open().find("t1")!.repositories?.["/repo/c"], "/repo/.git");
});

test("branches: one belongs to the first thread that writes on it until that is over", (t) => {
  const { open } = scratch(t);
  const threads = open();
  threads.made({ data: "/repo/.git", branch: "side", base: "main" });
  threads.activate("one");
  threads.activate("two", NEW);
  assert.equal(threads.madeFor("t2", "/repo/.git", "side"), undefined, "nobody wrote there");
  threads.claim("t1", { folder: "/repo", branch: "side" }, "/repo/.git");
  threads.claim("t2", { folder: "/other", branch: "side" }, "/other/.git");
  threads.close("parked", "t1");
  assert.equal(open().madeFor("t2", "/repo/.git", "side")?.id, "t1");
  assert.equal(threads.madeFor("t1", "/repo/.git", "side"), undefined);
  assert.equal(threads.madeFor("t2", "/repo/.git", "main"), undefined, "not made by the commander");
  threads.close("done", "t1");
  assert.equal(threads.madeFor("t2", "/repo/.git", "side"), undefined);
  threads.claim("t2", { folder: "/repo", branch: "side" }, "/repo/.git");
  assert.equal(open().madeFor("t1", "/repo/.git", "side")?.id, "t2");
});

test("which: each line of the rule", (t) => {
  const threads = scratch(t).open();
  const which = (meant: Partial<Meant>) => threads.which({ role: "coder", ...meant });
  const c1 = { task: "c1", thread: "t1" };
  // No open thread.
  assert.equal(which({}), undefined);
  assert.equal(which({ named: "none" }), undefined);
  assert.throws(() => which({ named: "t1" }), /There is no thread "t1".*No thread is open/);
  // One.
  threads.activate("one");
  assert.equal(which({}), "t1");
  assert.equal(which({ present: "t0" }), "t1");
  assert.equal(which({ role: "debugger", checked: { task: "c0" } }), undefined, "the checked work belongs to none");
  // Several.
  threads.activate("two", "new");
  for (const role of ["planner", "coder", "debugger"] as const) assert.throws(() => which({ role }), /2 threads are open.*t1 \("one"\), t2 \("two"\)/);
  assert.equal(which({ named: "t2" }), "t2");
  assert.equal(which({ present: "t1" }), "t1");
  assert.equal(which({ present: "t1", named: "t2" }), "t2");
  assert.equal(which({ role: "planner", named: "none" }), undefined);
  assert.throws(() => which({ named: "none" }), /only reads/);
  // A check.
  assert.equal(which({ role: "debugger", checked: c1 }), "t1");
  assert.equal(which({ role: "debugger", checked: c1, named: "t1" }), "t1");
  assert.throws(() => which({ role: "debugger", checked: c1, named: "t2" }), /c1 belongs to t1/);
  assert.throws(() => which({ role: "debugger", checked: c1, named: "none" }), /c1 belongs to t1/);
  // Over or parked.
  threads.close("done", "t1");
  assert.throws(() => which({ named: "t1" }), /t1 is done/);
  assert.equal(which({ role: "debugger", checked: c1 }), "t1", "work is checked in its own thread");
  assert.equal(which({ present: "t1" }), "t2");
  assert.equal(which({ present: "t1", working: true }), "t1", "a word to an agent at work stays in its run");
  // What a debugger still has to look at there has to be named, whether or not another one is open.
  const back = { role: "debugger", present: "t1", finding: "t1" } as const;
  assert.equal(which(back), "t2");
  assert.equal(which({ ...back, named: "t1" }), "t1");
  assert.deepEqual([threads.isOnly("t1"), threads.isOnly("t2")], [false, true]);
  threads.activate("three", "new");
  assert.equal(threads.isOnly("t2"), false);
  assert.throws(() => which(back), /2 threads are open.*still is in t1/);
  threads.close("done", "t3");
  threads.close("parked", "t2");
  assert.equal(which(back), undefined, "an instruction about something else would settle what waits there");
  assert.equal(which({ ...back, named: "t1" }), "t1");
  assert.equal(which({ ...back, named: "none" }), undefined);
  assert.throws(() => which({ named: "t2" }), /t2 is parked. Open it first/);
  assert.equal(which({ present: "t2" }), undefined);
  assert.equal(which({ role: "debugger", checked: c1 }), "t1", "also with none open");
  assert.equal(which({ role: "debugger", checked: { task: "c2", thread: "t2" } }), "t2", "also when it is parked");
});

test("locks: a claim that is taken back leaves what was there, a parked thread keeps its locks and waits for nothing, and the end gives all back", (t) => {
  const { open, file } = scratch(t);
  const threads = open();
  threads.activate("one");
  threads.claimLocks("t1", ["p:x"], [], 5);
  threads.keepLocks("t1", ["p:x"]);
  threads.claimLocks("t1", ["p:y"], [{ place: "/made-up", thread: "t9", lock: "p:y", at: 1 }]);
  // A commander that comes after one that died while it claimed has only what was certain.
  assert.deepEqual(open().find("t1")?.locks, [{ lock: "p:x", at: 5 }]);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).over.length, 1);
  threads.unclaimLocks("t1");
  assert.deepEqual(threads.find("t1")?.locks, [{ lock: "p:x", at: 5 }]);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).over, undefined);

  assert.equal(threads.wait("t1", ["p:z"], ["left"]), true);
  const { since } = threads.find("t1")!.waits!;
  threads.wait("t1", ["p:z"]);
  assert.deepEqual(open().find("t1")?.waits, { locks: ["p:z"], since });
  threads.activate(undefined, "t1", 0, undefined, true);
  assert.equal(threads.find("t1")?.goal, "one");
  threads.close("parked", "t1");
  assert.deepEqual([threads.find("t1")?.locks?.length, threads.find("t1")?.waits], [1, undefined]);
  assert.equal(threads.wait("t1", ["p:z"]), false);
  threads.close("dropped", "t1");
  assert.equal(threads.find("t1")?.locks, undefined);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).commander.pid, process.pid);
});
