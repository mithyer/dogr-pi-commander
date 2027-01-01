// Named locks and locks of threads as the commander's model uses them, beside a second commander.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { claimSpace } from "../src/claim.ts";
import { handOver } from "../src/launch.ts";
import { holderOf, projectLock, projectOf, spacePlaces } from "../src/locks.ts";
import { nameSpace } from "../src/neighbors.ts";
import { openScope } from "../src/scope.ts";
import { TaskFolder, tasksPlace } from "../src/tasks.ts";
import { Threads } from "../src/threads.ts";
import { QUESTIONS } from "../src/ask.ts";
import { crewRig, repository, submodule, until } from "./fixture.ts";
import { answersLater, inSpace, load } from "./space.ts";

/** The id of no process: higher than any that a system gives. */
const NOBODY = 99_999_999;

/** Opens the extension in a repository, beside the threads of another commander, whose process is that of the test. */
async function beside(t: TestContext, askWait?: number) {
  const space = await inSpace(t, {}, { askWait });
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
  assert.match(await goal({ thread: "t2", locks: ["release:lib"] }), /t2 holds release:lib until/);
  await assert.rejects(tag("v2", { submodule: "lib" }), /held by thread t2/);
  await assert.rejects(goal({ thread: "t2", locks: ["release:nowhere"] }), /No submodule "nowhere"/);
});

test("taking over: a lock of a parked thread goes over with the yes of the user alone, and the first thread is told", async (t) => {
  const { goal, give, theirs, place, env, full, scope, asked, texts, user, call, sent } = await beside(t);
  give("staging");
  theirs.close("parked", "t1");
  user.confirm = false;
  assert.match(await goal({ summary: "one", locks: ["staging"], newLock: "x" }), /The user does not want it taken over/);
  assert.deepEqual(asked, [QUESTIONS.takingOver.title]);
  assert.match(texts[0]!, /held by thread t1 \("their goal"\) of another commander \(space "Other"\), which is parked\./);
  assert.equal(theirs.find("t1")?.locks?.length, 1);
  user.confirm = true;
  assert.match(await goal({ thread: "t1", locks: ["staging"] }), /t1 holds staging until .* Taken over, after the program asked the user and the user said yes: staging from t1 of the space "Other"/);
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
  assert.match(await call("goal_status", { state: "parked", thread: "t1" }), /It keeps staging: .* only with a yes of the user/);
  assert.match(await call("space_status"), /\{"thread":"t1","goal":"one","holds":"staging"\}/);
  assert.match(await goal({ summary: "two", locks: ["staging"] }), /t2 holds staging until .* Taken over, after the program asked the user and the user said yes: staging from t1\./);
  assert.deepEqual(asked, [QUESTIONS.takingOver.title]);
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
  assert.deepEqual(asked, [QUESTIONS.takingOver.title]);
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

test("branch_land: does not drop a thread lock while an agent of the thread still works, and tells waiters once it lands", async (t) => {
  const { goal, start, call, project, env, scope, full, sent } = await beside(t);
  const git = (...words: string[]) =>
    execFileSync("git", ["-c", "user.name=made-up", "-c", "user.email=made-up@example.invalid", "-C", project.folder, ...words], { encoding: "utf8" });
  const ownPlace = tasksPlace(env, scope.key);
  const task = (id: string) => new TaskFolder(join(ownPlace, id));

  await goal({ summary: "one", locks: ["staging"], newLock: "x" });
  await goal({ summary: "two", thread: "new" });
  await goal({ thread: "t2", locks: ["staging"] });
  await call("branch_add", { branch: "feat", why: "work" });
  await start("coder", "report", { thread: "t1" });
  await until(() => task("c1").notes().at(-1)?.kind === "rest");
  writeFileSync(join(project.folder, "a.txt"), "hello\n");
  git("add", "a.txt");
  git("commit", "--quiet", "-m", "feat: a");

  // Planner p1 works for t1 without its own run lock, relying on t1's thread lock staging.
  await start("planner", "work", { thread: "t1" });
  await until(() => task("p1").notes().some((note) => note.kind === "took"));
  await assert.rejects(call("branch_land", { why: "done", thread: "t1" }), /p1/);
  assert.equal(holderOf([full("staging")], { env, place: ownPlace, thread: "t2", whole: true })?.task, "t1", "staging stays held while p1 works");

  await call("agent_send", { task: "p1", instruction: "report" });
  await until(() => sent.some((line) => line.includes("p1 handed in a report")));
  assert.match(await call("branch_land", { why: "done", thread: "t1" }), /staging is free now, and thread t2 \("two"\) waited for it/);
  assert.equal(holderOf([full("staging")], { env, place: ownPlace, thread: "t2", whole: true }), undefined);
});

test("a tag: refused while an agent of the same thread holds the run lock release", async (t) => {
  const { goal, start, call, project, env, scope, sent } = await beside(t);
  for (const word of ["name", "email"]) project.git("config", `user.${word}`, "made-up@example.invalid");
  const task = new TaskFolder(join(tasksPlace(env, scope.key), "p1"));

  await goal({ summary: "one" });
  await start("planner", "work", { thread: "t1", locks: ["release"] });
  await until(() => task.notes().some((note) => note.kind === "took"));
  await assert.rejects(call("tag_add", { name: "v1", message: "x", thread: "t1" }), /p1/);

  await call("agent_send", { task: "p1", instruction: "report" });
  await until(() => sent.some((line) => line.includes("p1 handed in a report")));
  assert.match(await call("tag_add", { name: "v1", message: "x", thread: "t1" }), /^Made the tag v1/);
});

test("release of a submodule: keeps its submodule path in status, wake-ups and refusals", async (t) => {
  const { goal, call, project } = await beside(t);
  const lib = submodule(project, "lib");
  for (const git of [project.git, lib.git]) for (const word of ["name", "email"]) git("config", `user.${word}`, "made-up@example.invalid");

  await goal({ summary: "one", locks: ["release:lib"] });
  assert.match(await call("space_status"), /holds release:lib/);
  await goal({ summary: "two", thread: "new" });
  await goal({ thread: "t2", locks: ["release:lib"] });
  assert.match(await call("goal_status", { state: "done", thread: "t1" }), /release:lib is free now/);
  await goal({ thread: "t2", locks: ["release:lib"] });
  await call("goal_status", { state: "parked", thread: "t2" });
  await assert.rejects(call("tag_add", { name: "v1", message: "x", submodule: "lib" }), (error: Error) => {
    assert.match(error.message, /release:lib/);
    assert.doesNotMatch(error.message, /\["release"\]/);
    return true;
  });
});

test("taking over: a closed commander that restarts during a takeover waits for it and does not keep the lost lock", async (t) => {
  const r = crewRig(t);
  const project = repository(r.dir);
  const file = join(r.dir, "settings.json");
  writeFileSync(file, JSON.stringify({ templates: [], roles: {}, limits: {} }));
  const scope = await openScope(r.env);
  await claimSpace(scope.claimDoc(), { terminal: "t1", pid: process.pid, token: "made-up", since: 1 }, async () => false);
  const data = (await scope.repository(project.folder))!.data;
  const lock = projectLock(projectOf(data), "staging");
  const ownPlace = tasksPlace(r.env, scope.key);

  // Previous commander exited while t1 was open and held staging.
  const old = new Threads(r.env, scope.key);
  old.activate("one");
  old.claimLocks("t1", [lock], []);
  old.keepLocks("t1", [lock]);
  const ownFile = join(ownPlace, "threads.json");
  const raw = JSON.parse(readFileSync(ownFile, "utf8"));
  const lockAt = raw.threads[0].locks[0].at;
  writeFileSync(ownFile, JSON.stringify({ ...raw, commander: { pid: NOBODY, at: Date.now() } }));

  // Another commander passed its second look and commits the takeover shortly after this commander writes its pid.
  nameSpace(r.env, "other", "Other");
  const theirs = new Threads(r.env, "other");
  theirs.activate("their goal");
  theirs.claimLocks("t1", [lock], [{ place: realpathSync(ownPlace), thread: "t1", lock, at: lockAt }]);
  let commitTakeover: NodeJS.Timeout | undefined;
  const watchPid = setInterval(() => {
    if (JSON.parse(readFileSync(ownFile, "utf8")).commander?.pid !== process.pid) return;
    clearInterval(watchPid);
    commitTakeover = setTimeout(() => theirs.keepLocks("t1", [lock]), 150);
  }, 5);
  t.after(() => {
    clearInterval(watchPid);
    clearTimeout(commitTakeover);
  });

  const before = { ...process.env };
  Object.assign(process.env, r.env, handOver(scope.home, "made-up"), { DOGR_COMMANDER_CONFIG: file, DOGR_COMMANDER_BACKEND: "herdr" });
  delete process.env.XDG_STATE_HOME;
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
  });

  const pi = load();
  const ctx = {
    cwd: project.folder,
    isIdle: () => true,
    model: { provider: "own", id: "model" },
    modelRegistry: { find: () => ({ provider: "own", id: "model" }), hasConfiguredAuth: () => true, getAvailable: () => [] },
    sessionManager: { getBranch: () => [] },
    ui: { notify: () => {}, setStatus: () => {}, confirm: async () => true, select: async () => undefined },
  };
  await pi.handlers.get("session_start")!({ reason: "startup" }, ctx);
  t.after(() => pi.handlers.get("session_shutdown")!({}));

  // Wait until the other commander committed keepLocks, still well before the 5-second lock watch tick.
  await until(() => Boolean(theirs.find("t1")?.locks?.length && theirs.find("t1")!.locks!.every(({ claiming }) => !claiming)));
  const status = (await pi.tools.get("space_status").execute("1", {}, undefined, undefined, ctx)).content[0].text;
  assert.doesNotMatch(status, /holds staging/);
  assert.equal(JSON.parse(readFileSync(ownFile, "utf8")).threads[0].locks, undefined);
});

test("waiting behind a parked thread: a waiter is told once, and the open holder is not treated as left behind", async (t) => {
  const { goal, theirs, full, env, scope, sent, asked } = await beside(t);
  theirs.activate("second", "new", Date.now(), ["t1"]);
  theirs.claimLocks("t2", [full("staging")], []);
  theirs.keepLocks("t2", [full("staging")]);
  await goal({ summary: "one", locks: ["staging"], newLock: "x" });
  theirs.close("parked", "t1");
  await until(() => sent.length);
  assert.match(sent[0]!, /parked/);
  // The open thread belongs to a live commander and must not count as left behind.
  assert.equal(holderOf([full("staging")], { env, place: tasksPlace(env, scope.key), thread: "t1", whole: true })?.claim?.left, undefined);
  await new Promise((next) => setTimeout(next, 6_000));
  assert.equal(sent.length, 1);
  await goal({ thread: "t1", locks: ["staging"] });
  assert.equal(asked.length, 0);
});

/** Closes the commander of a space and opens it again, as after a restart. */
async function again(t: TestContext, { handlers, ctx, scope, notified }: Awaited<ReturnType<typeof beside>>) {
  await handlers.get("session_shutdown")!({});
  Object.assign(process.env, handOver(scope.home, "made-up"));
  notified.length = 0;
  const pi = load();
  const began = Date.now();
  await pi.handlers.get("session_start")!({ reason: "startup" }, ctx);
  t.after(() => pi.handlers.get("session_shutdown")!({}));
  const call = async (name: string, params: object = {}): Promise<string> => (await pi.tools.get(name).execute("1", params, undefined, undefined, ctx)).content[0].text;
  return { ...pi, call, took: Date.now() - began };
}

test("behind a parked thread: said at once within one space, also when it was parked before and further along the order", async (t) => {
  const { goal, call, env, scope, full, sent, asked } = await beside(t);
  await goal({ summary: "one" });
  await goal({ summary: "two", thread: "new", after: ["t1"] });
  await goal({ summary: "three", thread: "new", after: ["t2"], locks: ["staging"], newLock: "x" });
  await call("goal_status", { state: "parked", thread: "t1" });
  const said = await goal({ summary: "four", thread: "new", locks: ["staging"] });
  assert.match(said, /t4 did not get staging\. .*it comes after t1, which is parked\..*does not come free by itself/);
  assert.deepEqual(asked, [], "an open thread cannot lose its lock");
  assert.equal(holderOf([full("staging")], { env, place: tasksPlace(env, scope.key), thread: "t4" })?.claim?.left, undefined);
  await new Promise((next) => setTimeout(next, 6_000));
  assert.deepEqual(sent, [], "told once");
  await goal({ thread: "t1" });
  assert.match(await goal({ thread: "t4", locks: ["staging"] }), /t4 waits for it: you are woken when it is free/);
});

test("two circles: once the first one is open the second one is told, too", async (t) => {
  const { goal, give, theirs, full, sent } = await beside(t);
  theirs.activate("another", "new");
  give("staging");
  theirs.claimLocks("t2", [full("server")], []);
  theirs.keepLocks("t2", [full("server")]);
  await goal({ summary: "one", locks: ["queue"], newLock: "x" });
  await goal({ thread: "t1", locks: ["queue", "staging", "server"], newLock: "x" });
  theirs.wait("t1", [full("queue")]);
  theirs.wait("t2", [full("queue")]);
  await until(() => sent.length);
  assert.match(sent[0]!, /waits for staging of t1/);
  theirs.keepLocks("t1", []);
  await until(() => sent.length > 1);
  assert.match(sent[1]!, /wait for each other.*waits for server of t2/);
});

test("a taking over that stands still: opening waits for a while only, and says that it is not decided", async (t) => {
  const space = await beside(t);
  const { goal, theirs, scope, env, full, notified } = space;
  await goal({ summary: "one", locks: ["staging"], newLock: "x" });
  const place = realpathSync(tasksPlace(env, scope.key));
  const { at } = JSON.parse(readFileSync(join(place, "threads.json"), "utf8")).threads[0].locks[0];
  theirs.claimLocks("t1", [full("staging")], [{ place, thread: "t1", lock: full("staging"), at }]);
  const { took, call, sent } = await again(t, space);
  assert.ok(took >= 1_900 && took < 10_000, `${took}`);
  assert.ok(notified.some((line) => /not decided yet whether t1 still holds staging/.test(line)));
  assert.match(await call("space_status"), /not decided yet whether t1 still holds staging/);
  theirs.keepLocks("t1", [full("staging")]);
  await until(() => sent.some((line) => /t1 does not hold staging any more/.test(line)));
  assert.doesNotMatch(await call("space_status"), /not decided yet|holds staging/);
});

test("opened cold: the user sees what was left behind and what was taken over, and no turn starts", async (t) => {
  const space = await beside(t);
  const { goal, give, theirs, scope, env, full, notified, handlers } = space;
  give("staging");
  await goal({ summary: "one", locks: ["queue"], newLock: "x" });
  await goal({ thread: "t1", locks: ["queue", "staging"], newLock: "x" });
  await handlers.get("session_shutdown")!({});
  const place = realpathSync(tasksPlace(env, scope.key));
  const { at } = JSON.parse(readFileSync(join(place, "threads.json"), "utf8")).threads[0].locks[0];
  theirs.close("parked", "t1");
  theirs.activate("next", "new");
  theirs.claimLocks("t2", [full("queue")], [{ place, thread: "t1", lock: full("queue"), at }]);
  theirs.keepLocks("t2", [full("queue")]);
  await again(t, space);
  assert.ok(notified.some((line) => /^t1 \("one"\) waits for staging, and nobody goes on there: .*which is parked/.test(line)), notified.join("\n"));
  assert.ok(notified.some((line) => /^t1 does not hold queue any more/.test(line)));
});

test("waiting for more: what the agent has already does not keep back the news about the rest", async (t) => {
  const { goal, give, theirs, start, call, env, scope, full, sent } = await beside(t);
  const task = new TaskFolder(join(tasksPlace(env, scope.key), "p1"));
  const waits = () => JSON.parse(readFileSync(join(tasksPlace(env, scope.key), "threads.json"), "utf8")).threads[0].waits?.locks;
  give("staging");
  await goal({ summary: "one" });
  await start("planner", "work", { thread: "t1", locks: ["queue"], newLock: "x" });
  await until(() => task.notes().some((note) => note.kind === "took"));
  await assert.rejects(call("agent_send", { task: "p1", instruction: "work", locks: ["queue", "staging"], newLock: "x" }), /staging is held by thread t1/);
  assert.deepEqual(waits(), [full("staging")]);
  assert.match(await goal({ thread: "t1", locks: ["queue", "staging"] }), /did not get/);
  assert.deepEqual(waits(), [full("staging")]);
  theirs.keepLocks("t1", []);
  await until(() => sent.some((line) => /staging is free now/.test(line)));
  assert.equal(task.notes().at(-1)?.kind === "rest", false, "p1 still works");
});

test("a name that is refused: nothing of the call is written, neither the name nor the goal", async (t) => {
  const { goal, start, call } = await beside(t);
  await goal({ summary: "one", locks: ["staging"], newLock: "x" });
  await assert.rejects(goal({ summary: "changed", locks: ["queue", "release:nowhere"], newLock: "x" }), /No submodule/);
  await assert.rejects(goal({ summary: "changed", after: ["t9"], locks: ["queue"], newLock: "x" }));
  await assert.rejects(goal({ summary: "changed", locks: "queue" }), /locks is a list/);
  await start("planner", "work", { thread: "t1" });
  await assert.rejects(goal({ summary: "changed", locks: ["none"] }), /p1 still works for it/);
  const status = await call("space_status");
  assert.doesNotMatch(status, /queue|changed/);
  assert.match(status, /holds staging/);
});

test("left behind: without a thread the way to take it over is a goal", async (t) => {
  const { give, theirs, start } = await beside(t);
  give("staging");
  theirs.close("parked", "t1");
  await assert.rejects(start("planner", "work", { locks: ["staging"], newLock: "x" }), /which is parked\. Nobody goes on with that\. goal_status, state "active", with a summary and locks \["staging"\] can take it over/);
});

test("branch_land: refused as well when an agent begins to work while the user is asked", async (t) => {
  const { goal, start, call, project, env, scope, ctx } = await beside(t);
  await goal({ summary: "one", locks: ["staging"], newLock: "x" });
  await call("branch_add", { branch: "feat", why: "work" });
  await start("coder", "report", { thread: "t1" });
  await until(() => new TaskFolder(join(tasksPlace(env, scope.key), "c1")).notes().at(-1)?.kind === "rest");
  for (const word of ["name", "email"]) project.git("config", `user.${word}`, "made-up@example.invalid");
  writeFileSync(join(project.folder, "a.txt"), "hello\n");
  project.git("add", "a.txt");
  project.git("commit", "--quiet", "-m", "feat: a");
  const { confirm } = ctx.ui;
  ctx.ui.confirm = async (title: string, text: string) => {
    const yes = await confirm(title, text);
    if (/^Move|commit\(s\) of/m.test(text)) await start("planner", "work", { thread: "t1" });
    return yes;
  };
  assert.match(await call("branch_land", { why: "done", thread: "t1" }), /Not landed, because something changed while the user was asked: t1 holds staging and p1 still works for it/);
  assert.match(await call("space_status"), /holds staging/);
});

test("a waiting commander with a state folder of its own is found by the others", async (t) => {
  const { goal, give, env, scope, r } = await beside(t);
  give("staging");
  await goal({ summary: "one" });
  // From here on this commander is one whose terminal has a state folder of its own.
  process.env.XDG_STATE_HOME = join(r.dir, "own-state");
  mkdirSync(join(process.env.XDG_STATE_HOME, "dogr-pi-commander"), { recursive: true });
  cpSync(tasksPlace(env, scope.key), tasksPlace(process.env, scope.key), { recursive: true });
  await goal({ thread: "t1", locks: ["staging"], newLock: "x" });
  const root = realpathSync(join(r.dir, "own-state", "dogr-pi-commander"));
  assert.ok(spacePlaces(env, tasksPlace(env, "other")).some((place) => place.startsWith(root)));
});

test("two agents of one thread: a new instruction to the one that has the lock does not end the waiting of the other", async (t) => {
  const { goal, start, call, env, scope, full, sent } = await beside(t);
  const waits = () => JSON.parse(readFileSync(join(tasksPlace(env, scope.key), "threads.json"), "utf8")).threads[0].waits?.locks;
  const task = new TaskFolder(join(tasksPlace(env, scope.key), "p1"));
  await goal({ summary: "one" });
  await start("planner", "work", { thread: "t1", locks: ["staging"], newLock: "x" });
  await until(() => task.notes().some((note) => note.kind === "took"));
  await assert.rejects(start("planner", "work", { thread: "t1", locks: ["staging"] }), /in use by p1/);
  assert.match(await call("agent_send", { task: "p1", instruction: "work", locks: ["staging"] }), /holds staging/);
  assert.deepEqual(waits(), [full("staging")]);
  await call("agent_send", { task: "p1", instruction: "report" });
  await until(() => sent.some((line) => /staging is free now, and thread t1/.test(line)));
});

test("taken up while a taking over stands still: what is not decided is not said to be held", async (t) => {
  const { goal, call, theirs, scope, env, full } = await beside(t);
  await goal({ summary: "one", locks: ["staging"], newLock: "x" });
  await goal({ thread: "t1", locks: ["staging", "queue"], newLock: "x" });
  await call("goal_status", { state: "parked", thread: "t1" });
  const place = realpathSync(tasksPlace(env, scope.key));
  const { at } = JSON.parse(readFileSync(join(place, "threads.json"), "utf8")).threads[0].locks.find(({ lock }: { lock: string }) => lock === full("staging"));
  theirs.claimLocks("t1", [full("staging")], [{ place, thread: "t1", lock: full("staging"), at }]);
  const said = await goal({ thread: "t1" });
  assert.match(said, /not decided yet whether t1 still holds staging.* It holds queue\./);
  await call("goal_status", { state: "parked", thread: "t1" });
  const named = await goal({ thread: "t1", locks: ["staging", "queue"] });
  assert.match(named, /not decided yet whether t1 still holds staging.* t1 holds queue until/);
});

test("a no to a taking over: who waits then is found by the others, also with a state folder of its own", async (t) => {
  const { goal, give, theirs, env, scope, r, user } = await beside(t);
  give("staging");
  theirs.close("parked", "t1");
  await goal({ summary: "one" });
  process.env.XDG_STATE_HOME = join(r.dir, "own-state");
  mkdirSync(join(process.env.XDG_STATE_HOME, "dogr-pi-commander"), { recursive: true });
  cpSync(tasksPlace(env, scope.key), tasksPlace(process.env, scope.key), { recursive: true });
  user.confirm = false;
  assert.match(await goal({ thread: "t1", locks: ["staging"], newLock: "x" }), /does not want it taken over/);
  const root = realpathSync(join(r.dir, "own-state", "dogr-pi-commander"));
  assert.ok(spacePlaces(env, tasksPlace(env, "other")).some((place) => place.startsWith(root)));
});

test("an agent at rest: the lock it gave back is told in the same message as its report", async (t) => {
  const { goal, start, call, sent } = await beside(t);
  await goal({ summary: "one" });
  await goal({ summary: "two", thread: "new" });
  await start("planner", "work", { thread: "t1", locks: ["staging"], newLock: "x" });
  await assert.rejects(start("planner", "work", { thread: "t2", locks: ["staging"] }), /t2 waits for it/);
  await call("agent_send", { task: "p1", instruction: "report" });
  await until(() => sent.some((line) => line.includes("p1 handed in a report")));
  assert.match(sent.find((line) => line.includes("p1 handed in a report"))!, /staging is free now, and thread t2 \("two"\) waited for it/);
  assert.equal(sent.filter((line) => line.includes("staging is free now")).length, 1);
});

test("overtaken: a lock that comes free while the model works is told after its turn, and not when the thread got it meanwhile", async (t) => {
  const { goal, give, theirs, user, sent } = await beside(t);
  give("staging");
  await goal({ summary: "one", locks: ["staging"], newLock: "x" });
  user.idle = false;
  theirs.keepLocks("t1", []);
  // Longer than the time between two looks at the locks.
  await new Promise((next) => setTimeout(next, 6_500));
  assert.deepEqual(sent, [], "nothing is put behind the turn");
  await goal({ thread: "t1", locks: ["staging"] });
  user.idle = true;
  await new Promise((next) => setTimeout(next, 2_500));
  assert.deepEqual(sent, [], "it has the lock");

  await goal({ thread: "t1", locks: ["none"] });
  give("staging");
  await goal({ thread: "t1", locks: ["staging"] });
  user.idle = false;
  theirs.keepLocks("t1", []);
  await new Promise((next) => setTimeout(next, 6_500));
  user.idle = true;
  await until(() => sent.length);
  assert.match(sent[0]!, /staging is free now, and thread t1/);
});

test("taking over, later: the goal waits for the lock, no second one is opened, and a yes counts for this holder alone", async (t) => {
  const space = await beside(t, 20);
  const { goal, give, theirs, asked, call, handlers, sent } = space;
  const answer = answersLater(space);
  give("staging");
  theirs.close("parked", "t1");
  const said = await goal({ summary: "one", thread: "new", locks: ["staging"], newLock: "x" });
  assert.match(said, /^Active goal recorded as t1: one\. t1 did not get staging\. The user is asked whether to let t1 \("one"\) take over staging/);
  assert.match(said, /The thread is t1; it waits for the lock meanwhile/);
  assert.match(await call("space_status"), /waits for staging/);
  await handlers.get("agent_settled")!({});
  assert.deepEqual(sent, [], "nobody is reminded of a goal that waits for the user");
  // The other one takes it up and parks it again: the lock is the same, but something else may be half done.
  theirs.activate("their goal", "t1");
  theirs.keepLocks("t1", []);
  await new Promise((next) => setTimeout(next, 5));
  give("staging");
  theirs.close("parked", "t1");
  await answer(true);
  assert.match(sent.find((line) => /answered with yes/.test(line))!, /call goal_status for t1 again with state "active", thread "t1" and the same locks, and nothing else\./);
  assert.match(await goal({ thread: "t1", locks: ["staging"] }), /The user is asked/, "it is held since another time");
  assert.equal(asked.length, 2);
  await answer(true);
  assert.equal(theirs.find("t1")?.locks?.length, 1);
  assert.match(await goal({ thread: "t1", locks: ["staging"] }), /t1 holds staging until .* Taken over, after the program asked the user and the user said yes/);
  assert.equal(asked.length, 2);
  assert.doesNotMatch(await call("space_status"), /"thread":"t2"/);
});

test("taking over, later: a yes does nothing while the other one works again, and a no leaves the goal waiting", async (t) => {
  const space = await beside(t, 20);
  const { goal, give, theirs, runBy, call } = space;
  const answer = answersLater(space);
  give("staging");
  runBy(NOBODY);
  assert.match(await goal({ summary: "one", locks: ["staging"], newLock: "x" }), /The user is asked/);
  runBy(process.pid);
  await answer(true);
  assert.match(await goal({ thread: "t1", locks: ["staging"] }), /t1 did not get staging\..*until that thread gives it back/);
  assert.equal(theirs.find("t1")?.locks?.length, 1);
  theirs.close("parked", "t1");
  // What the user agreed to was asked about the same holder, which was closed then.
  const again = await goal({ thread: "t1", locks: ["staging"] });
  if (/The user is asked/.test(again)) await answer(false);
  assert.match(again, /The user is asked/, "why nobody goes on with it is another reason now");
  assert.match(await call("space_status"), /waits for staging/);
  assert.equal(theirs.find("t1")?.locks?.length, 1);
});

test("taking over, later: with its goal the question goes, and a call without locks leaves it", async (t) => {
  for (const state of ["done", "dropped", "parked"]) {
    const space = await beside(t, 20);
    const { goal, give, theirs, runBy, call, asked, sent } = space;
    const answer = answersLater(space);
    give("staging");
    runBy(NOBODY);
    await goal({ summary: "one", locks: ["staging"], newLock: "x" });
    assert.doesNotMatch(await goal({ thread: "t1", summary: "one, in other words" }), /closed without an answer/);
    assert.match(await call("goal_status", { state, thread: "t1" }), /Its question to the user is closed without an answer\./);
    sent.length = 0;
    await answer(true, false);
    assert.deepEqual([asked.length, sent, theirs.find("t1")?.locks?.length], [1, [], 1], state);
  }
});

test("taking over, later: a yes is gone once the other commander works again, even if it closes again later", async (t) => {
  const space = await beside(t, 20);
  const { goal, give, theirs, runBy, asked } = space;
  const answer = answersLater(space);
  give("staging");
  runBy(NOBODY);
  assert.match(await goal({ summary: "one", locks: ["staging"], newLock: "x" }), /The user is asked/);
  runBy(process.pid);
  await answer(true);
  assert.match(await goal({ thread: "t1", locks: ["staging"] }), /t1 did not get staging\..*until that thread gives it back/);
  assert.equal(theirs.find("t1")?.locks?.length, 1);
  // The other commander closes again while still holding the same claim: the earlier yes must not count.
  runBy(NOBODY);
  const again = await goal({ thread: "t1", locks: ["staging"] });
  assert.match(again, /The user is asked/, "the earlier yes was for before the other commander worked again");
  assert.equal(asked.length, 2);
  assert.equal(theirs.find("t1")?.locks?.length, 1);
});
