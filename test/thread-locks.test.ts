// Named locks and locks of threads as the commander's model uses them, beside a second commander.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { holderOf, projectLock, projectOf } from "../src/locks.ts";
import { nameSpace } from "../src/neighbors.ts";
import { tasksPlace } from "../src/tasks.ts";
import { Threads } from "../src/threads.ts";
import { TAKING_OVER } from "../src/unattended.ts";
import { repository, submodule, until } from "./fixture.ts";
import { inSpace } from "./space.ts";

/** The id of no process: higher than any that a system gives. */
const NOBODY = 99_999_999;

/** Opens the extension in a repository, beside the threads of another commander, whose process is that of the test. */
async function beside(t: TestContext) {
  const space = await inSpace(t, {});
  const project = repository(space.r.dir);
  space.ctx.cwd = project.folder;
  const { env } = space.r;
  const data = (await space.scope.repository(project.folder))!.data;
  const full = (name: string) => projectLock(projectOf(data), name);
  nameSpace(env, "other", "Other");
  const theirs = new Threads(env, "other");
  theirs.activate("their goal");
  const place = tasksPlace(env, "other");
  /** Gives locks to the thread of the other commander. */
  const give = (...names: string[]) => {
    theirs.claimLocks("t1", names.map(full), []);
    theirs.keepLocks("t1", names.map(full));
  };
  /** Changes in the file of the other commander which process it is. */
  const runBy = (pid: number) => {
    const file = join(place, "threads.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), commander: { pid, at: Date.now() } }));
  };
  const goal = (more: object) => space.call("goal_status", { state: "active", ...more });
  return { ...space, project, env, full, theirs, place, give, runBy, goal };
}

test("a name: an unknown one is refused with the known ones, and a new one is there for everybody", async (t) => {
  const { goal, start, call } = await beside(t);
  await assert.rejects(goal({ summary: "ship", locks: ["staging"] }), /no lock named staging\. It has none yet\..*newLock/);
  assert.doesNotMatch(await call("space_status"), /Active goal/, "nothing is recorded by that");
  assert.equal(await goal({ summary: "ship", locks: ["staging"], newLock: "the test server" }), "Active goal recorded: ship. t1 holds staging until it gives that back or is over, also while it is parked.");
  await assert.rejects(start("planner", "work", { locks: ["test-server"] }), /Known: staging \("the test server"\)/);
  const status = await call("space_status");
  assert.match(status, /Active goal: ship \(thread t1, holds staging\)/);
  assert.match(status, /Names of locks in this project, as data: \[\{"name":"staging","protects":"the test server"\}\]/);
  await assert.rejects(goal({ thread: "t1", locks: ["device:one"] }), /A device belongs to one agent/);
  await assert.rejects(call("goal_status", { state: "parked", locks: ["staging"] }), /locks goes with state "active" only/);
});

test("a thread: others wait for its lock, its end says who can go on, and it gives nothing back while an agent of it works", async (t) => {
  const { goal, start, call, sent } = await beside(t);
  await goal({ summary: "one", locks: ["staging"], newLock: "x" });
  await goal({ summary: "two", thread: "new" });
  await assert.rejects(start("planner", "work", { thread: "t2", locks: ["staging"] }), /staging is held by thread t1 \("one"\).*t2 waits for it: you are woken when it is free/);
  assert.match(await call("space_status"), /"thread":"t2","goal":"two","standing":"waits for staging"/);
  assert.match(await start("planner", "work", { thread: "t1", locks: ["staging"] }), /It holds staging until it comes to rest/);
  await assert.rejects(goal({ thread: "t1", locks: ["none"] }), /t1 holds staging and p1 still works for it/);
  await assert.rejects(call("goal_status", { state: "done", thread: "t1" }), /p1 still works for it/);
  await call("agent_send", { task: "p1", instruction: "report" });
  await until(() => sent.some((line) => line.includes("p1 handed in a report")));
  const woken = sent.length;
  assert.match(await call("goal_status", { state: "done", thread: "t1" }), /staging is free now, and thread t2 \("two"\) waited for it: name it in locks again\./);
  assert.match(await goal({ thread: "t2", locks: ["staging"] }), /recorded as t2: two\. t2 holds staging until/);
  assert.match(await goal({ thread: "t2", locks: ["none"] }), /t2 holds no lock\. Given back: staging\./);
  assert.equal(sent.length, woken);
});

test("another commander: one line wakes the model when all that a thread waits for is free, and a waiting goal is no resting one", async (t) => {
  const { goal, give, theirs, sent, handlers, notified } = await beside(t);
  give("staging");
  const said = await goal({ summary: "one", locks: ["staging"], newLock: "x" });
  assert.match(said, /t1 did not get staging\. staging is held by thread t1 \("their goal"\) of another commander \(space "Other"\) until that thread/);
  assert.match(said, /t1 waits for it: you are woken when it is free/);
  await handlers.get("agent_settled")!({});
  assert.deepEqual(sent, [], "no reminder");
  theirs.keepLocks("t1", []);
  await until(() => sent.length);
  assert.match(sent[0]!, /^\[note of dgrm, not a message of the user\] staging is free now, and thread t1 \("one"\) waited for it/);
  assert.ok(notified.includes('staging is free, and t1 ("one") waited for it.'));
  await new Promise((next) => setTimeout(next, 6_000));
  assert.equal(sent.length, 1, "told once");
  await handlers.get("agent_settled")!({});
  assert.match(sent[1]!, /Your active goal is still open/);
});

test("a tag: only the thread that holds the release of this repository makes one, and another repository is not held back", async (t) => {
  const { goal, call, project } = await beside(t);
  const lib = submodule(project, "lib");
  await goal({ summary: "one", locks: ["release"] });
  await goal({ summary: "two", thread: "new" });
  // Tags need a name in the settings of git, which the test has only for its own calls.
  for (const git of [project.git, lib.git]) for (const word of ["name", "email"]) git("config", `user.${word}`, "made-up@example.invalid");
  const tag = (name: string, more: object = {}) => call("tag_add", { name, message: "x", ...more });
  await assert.rejects(tag("v1"), /release is held by thread t1 \("one"\).*name thread "t1"/);
  await assert.rejects(tag("v1", { thread: "t2" }), /held by thread t1/);
  await assert.rejects(call("git_push", { why: "x", tag: "v1" }), /held by thread t1/);
  assert.match(await tag("v1", { thread: "t1" }), /^Made the tag v1/);
  assert.match(await tag("v1", { submodule: "lib" }), /^Made the tag v1/);
  assert.match(await goal({ thread: "t2", locks: ["release:lib"] }), /t2 holds release until/);
  await assert.rejects(tag("v2", { submodule: "lib" }), /held by thread t2/);
  await assert.rejects(goal({ thread: "t2", locks: ["release:nowhere"] }), /No submodule "nowhere"/);
});

test("taking over: a lock of a parked thread goes over with the yes of the user alone, and the first thread is told", async (t) => {
  const { goal, give, theirs, place, env, full, scope, asked, texts, user, call, sent } = await beside(t);
  give("staging");
  theirs.close("parked", "t1");
  user.confirm = false;
  assert.match(await goal({ summary: "one", locks: ["staging"], newLock: "x" }), /The user does not want it taken over/);
  assert.deepEqual(asked, [TAKING_OVER]);
  assert.match(texts[0]!, /held by thread t1 \("their goal"\) of another commander \(space "Other"\), which is parked\./);
  assert.equal(theirs.find("t1")?.locks?.length, 1);
  user.confirm = true;
  assert.match(await goal({ thread: "t1", locks: ["staging"] }), /t1 holds staging until .* Taken over: staging from t1 of the space "Other"/);
  // The other one still has it in its file, and nobody counts it.
  const looker = { env, place, thread: "t9" };
  assert.ok(holderOf([full("staging")], looker)?.space, "it is held by this space now");
  const mine = () => JSON.parse(readFileSync(join(tasksPlace(env, scope.key), "threads.json"), "utf8"));
  assert.equal(mine().over.length, 1);
  theirs.loseLock("t1", full("staging"), theirs.find("t1")!.locks![0]!.at);
  await until(() => mine().over === undefined);

  // The other way round: this commander is the one that loses it, and hears of it.
  await call("goal_status", { state: "parked", thread: "t1" });
  const { at } = mine().threads[0].locks[0];
  theirs.activate("their goal", "t1");
  const here = holderOf([full("staging")], looker)!.claim!;
  assert.deepEqual([here.at, here.left], [at, "parked"]);
  theirs.claimLocks("t1", [full("staging")], [{ place: here.place, thread: "t1", lock: full("staging"), at }]);
  assert.equal(mine().threads[0].locks.length, 1);
  theirs.keepLocks("t1", [full("staging")]);
  await until(() => sent.some((line) => /t1 does not hold staging any more: with the yes of the user thread t1 of another commander \(space "Other"\) took it over/.test(line)));
  assert.equal(mine().threads[0].locks, undefined);
  assert.match(await goal({ thread: "t1" }), /^Active goal recorded as t1: one\.$/);
});

test("taking over: within one space the parked thread loses the lock at once", async (t) => {
  const { goal, call, asked } = await beside(t);
  await goal({ summary: "one", locks: ["staging"], newLock: "x" });
  assert.match(await call("goal_status", { state: "parked", thread: "t1" }), /It keeps staging/);
  assert.match(await call("space_status"), /\{"thread":"t1","goal":"one","holds":"staging"\}/);
  assert.match(await goal({ summary: "two", locks: ["staging"] }), /t2 holds staging until .* Taken over: staging from t1\./);
  assert.deepEqual(asked, [TAKING_OVER]);
  assert.doesNotMatch(await goal({ thread: "t1" }), /holds/);
  assert.match(await call("goal_status", { state: "done", thread: "t2" }), /^t2 \("two"\) is done now/);
});

test("taking over: a closed commander that comes back while the question stands keeps its lock", async (t) => {
  const { goal, give, theirs, runBy, ctx, asked } = await beside(t);
  give("staging");
  runBy(NOBODY);
  const { confirm } = ctx.ui;
  ctx.ui.confirm = async (title: string, text: string) => {
    const yes = await confirm(title, text);
    assert.match(text, /whose commander is closed/);
    runBy(process.pid);
    return yes;
  };
  assert.match(await goal({ summary: "one", locks: ["staging"], newLock: "x" }), /t1 did not get staging\..*until that thread gives it back or is over\..*t1 waits for it/);
  assert.deepEqual(asked, [TAKING_OVER]);
  assert.equal(theirs.find("t1")?.locks?.length, 1);
  assert.match(await goal({ thread: "t1", locks: ["staging"] }), /did not get staging/);
  assert.equal(asked.length, 1, "nobody is asked while the other one works");
});

test("left behind: a thread that waits is told once when nobody goes on with the lock any more", async (t) => {
  const { goal, give, theirs, sent, start } = await beside(t);
  give("staging");
  await goal({ summary: "one", locks: ["staging"], newLock: "x" });
  theirs.close("parked", "t1");
  await until(() => sent.length);
  assert.match(sent[0]!, /Nobody goes on with what thread t1 \("one"\) waits for: .*which is parked\. .*can take it over; the program asks the user/);
  await assert.rejects(start("planner", "work", { locks: ["staging"] }), /which is parked/);
  await new Promise((next) => setTimeout(next, 6_000));
  assert.equal(sent.length, 1);
});

test("a circle: a commander whose thread waits for one that waits for it is told once", async (t) => {
  const { goal, give, theirs, full, sent } = await beside(t);
  give("staging");
  await goal({ summary: "one", locks: ["queue"], newLock: "x" });
  assert.match(await goal({ thread: "t1", locks: ["queue", "staging"], newLock: "x" }), /t1 did not get staging and still has queue\./);
  theirs.wait("t1", [full("queue")]);
  await until(() => sent.length);
  assert.match(sent[0]!, /wait for each other.*t1 waits for staging of t1 of another commander \(space "Other"\), which waits for queue of t1\. .*should give way/);
  await new Promise((next) => setTimeout(next, 6_000));
  assert.equal(sent.length, 1);
});
