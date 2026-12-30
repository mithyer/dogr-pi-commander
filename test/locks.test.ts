// What only one agent may use at a time, across agents, commanders and state folders.

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Env } from "../src/backend.ts";
import { Crew } from "../src/crew.ts";
import { Devices, addLock, circleOf, deviceLock, holderOf, holdersOf, knownLocks, noteRoot, ownLocks, projectLock, projectOf, readLocks, releaseLock, spacePlaces, waitersFor } from "../src/locks.ts";
import { neighbors } from "../src/neighbors.ts";
import { openScope } from "../src/scope.ts";
import { type Task, TaskFolder, tasksPlace } from "../src/tasks.ts";
import { Threads } from "../src/threads.ts";
import { type Rig, crewRig, repository, submodule, until } from "./fixture.ts";

/** A made-up device. */
const PHONE = "device:emulator-5554";

/** The id of no process: higher than any that a system gives. */
const NOBODY = 99_999_999;

/** The usual limits. */
const limits = { agents: 3, rounds: 3, minutes: 30 };

/** A home folder of its own. */
function home(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-locks-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Makes a task whose agent works, in the process of this test. */
function working(env: Env, key: string, more: Partial<Task> = {}): TaskFolder {
  const folder = TaskFolder.create(tasksPlace(env, key), { role: "coder", title: "made-up", folder: "/made-up", models: [{ model: "a/b" }], since: Date.now(), ...more });
  folder.order({ kind: "instruction", text: "work" });
  folder.note({ kind: "started", pid: process.pid, at: Date.now() });
  folder.note({ kind: "took", order: 0, at: Date.now() });
  folder.note({ kind: "busy", by: "commander" });
  return folder;
}

/** Runs the stand-in that takes a device, and collects what it says. */
function locker(t: TestContext, dir: string, folder: TaskFolder, rounds: number): { child: ChildProcess; said: () => string; ended: Promise<number | null> } {
  const script = fileURLToPath(new URL("fake-locker.mjs", import.meta.url));
  const child = spawn(process.execPath, [script, folder.path, "emulator-5554", String(rounds), join(dir, "inside")], { env: { PATH: process.env.PATH, HOME: dir } });
  let text = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => (text += part));
  t.after(() => child.kill("SIGKILL"));
  return { child, said: () => text.trim(), ended: new Promise((done) => child.on("close", done)) };
}

/** Runs the stand-in for a commander whose thread takes a lock, and collects what it says. */
function threadLocker(t: TestContext, dir: string, key: string, lock: string, rounds: number): ReturnType<typeof locker> {
  const script = fileURLToPath(new URL("fake-thread.mjs", import.meta.url));
  const child = spawn(process.execPath, [script, key, lock, String(rounds), join(dir, "inside")], { env: { PATH: process.env.PATH, HOME: dir } });
  let text = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => (text += part));
  t.after(() => child.kill("SIGKILL"));
  return { child, said: () => text.trim(), ended: new Promise((done) => child.on("close", done)) };
}

/** Opens the space of a terminal of a rig, with a crew whose agents are the stand-in. */
async function commanderIn(r: Rig, terminal: string, more: Env = {}) {
  const env = { ...r.env, HC_TERMINAL_ID: terminal, ...more };
  const scope = await openScope(env);
  const crew = new Crew(scope, { pi: r.env.DOGR_PI!, extension: "/made-up/worker.ts", prompts: "/made-up", env });
  const place = tasksPlace(env, scope.key);
  const start = (instruction: string, extra: Partial<Parameters<Crew["start"]>[0]> = {}) =>
    crew.start({ role: "planner", title: "made-up", instruction, folder: r.dir, models: [{ model: "made-up/fake" }], limits, ...extra });
  const rested = (id: string) => until(() => crew.list().find(({ task }) => task === id)?.state === "report");
  return { env, scope, crew, place, start, rested };
}

test("names: a simulator has one name in small and in capital letters, and what is neither a device, a release nor a plain name is refused", () => {
  const id = "0a1b2c3d-0000-4000-8000-0123456789ab";
  assert.equal(deviceLock(id), deviceLock(id.toUpperCase()));
  assert.notEqual(deviceLock("emulator-a"), deviceLock("emulator-A"));
  assert.deepEqual(readLocks([`device:${id}`, `device:${id.toUpperCase()}`, PHONE]), [`device:${id.toUpperCase()}`, PHONE]);
  assert.deepEqual(readLocks(undefined), []);
  assert.deepEqual(readLocks(["release", "release:lib/", "staging", "", "none"]), ["release", "release:lib", "staging"]);
  for (const wrong of ["device", "device:", "device:booted", "device:ALL", "device:iPhone 18 Pro", "release:", "Staging", "a b", "a".repeat(41), 3, null]) assert.throws(() => readLocks([wrong]), /is no lock/);
  assert.throws(() => readLocks(PHONE), /is a list/);
});

test("two processes: in 500 rounds never both have the device, and both go on", { timeout: 110_000 }, async (t) => {
  const dir = home(t);
  const both = ["one", "two"].map((key) => locker(t, dir, working({ HOME: dir }, key), 250));
  assert.deepEqual(await Promise.all(both.map(({ ended }) => ended)), [0, 0], both.map(({ said }) => said()).join("\n"));
  assert.deepEqual(both.map(({ said }) => said()), ["250", "250"]);
});

test("threads of two processes: in 200 rounds never both have the lock, both go on, and an agent sees it as well", { timeout: 110_000 }, async (t) => {
  const dir = home(t);
  const lock = "made-up:staging";
  const both = ["one", "two"].map((key) => threadLocker(t, dir, key, lock, 100));
  assert.deepEqual(await Promise.all(both.map(({ ended }) => ended)), [0, 0], both.map(({ said }) => said()).join("\n"));
  assert.deepEqual(both.map(({ said }) => said()), ["100", "100"]);

  // It stays when its commander is gone, and then it can be taken over.
  const holder = threadLocker(t, dir, "three", lock, 0);
  await until(() => holder.said() === "has it");
  const env = { HOME: dir };
  const look = () => holderOf([lock], { env, place: tasksPlace(env, "two") });
  assert.deepEqual([look()?.task, look()?.space, look()?.claim?.left], ["t1", "another space", undefined]);
  holder.child.kill("SIGKILL");
  await holder.ended;
  assert.equal(look()?.claim?.left, "closed");
  // While an agent of it works nobody takes it over.
  const folder = TaskFolder.create(tasksPlace(env, "three"), { role: "coder", title: "made-up", folder: "/made-up", models: [{ model: "a/b" }], since: Date.now() });
  folder.order({ kind: "instruction", text: "work", thread: "t1" });
  folder.note({ kind: "started", pid: process.pid, at: Date.now() });
  folder.note({ kind: "took", order: 0, at: Date.now() });
  assert.deepEqual([look()?.claim !== undefined, look()?.claim?.left], [true, undefined]);
});

test("same name: two processes that add one leave one file, and a file that is still empty counts as a name", async (t) => {
  const env = { HOME: home(t) };
  const script = `import { addLock } from ${JSON.stringify(new URL("../src/locks.ts", import.meta.url).href)};
    for (let i = 0; i < 50; i++) addLock(process.env, "p", "n" + i, process.argv[1], "s");`;
  const writers = ["one", "two"].map((text) => spawn(process.execPath, ["--input-type=module", "-e", script, text], { env: { ...env, PATH: process.env.PATH }, stdio: "inherit" }));
  assert.deepEqual(await Promise.all(writers.map((child) => new Promise((done) => child.on("close", done)))), [0, 0]);
  const known = knownLocks(env, "p");
  assert.equal(known.length, 50);
  assert.ok(known.every(({ protects }) => protects === "one" || protects === "two"));
  addLock(env, "p", "n0", "three", "s");
  assert.deepEqual(knownLocks(env, "p"), known, "what is there stays");
  writeFileSync(join(env.HOME, ".local/state/dogr-pi-commander/projects/p/locks/empty.json"), "");
  assert.deepEqual(knownLocks(env, "p")[0], { name: "empty" });
  assert.deepEqual(knownLocks(env, "q"), []);
  assert.deepEqual(spacePlaces(env, tasksPlace(env, "s")), [], "the names are no space");
});

test("projects: a repository, its submodules, nested ones and their worktrees share the names, and each repository has its own release", async (t) => {
  const r = crewRig(t);
  const project = repository(r.dir);
  const lib = submodule(project, "lib");
  // One in the submodule, too.
  const from = join(r.dir, "deep");
  mkdirSync(from);
  lib.git("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", repository(from).folder, "deep");
  const tree = join(r.dir, "tree");
  lib.git("worktree", "add", "--quiet", "-b", "other", tree);
  const apart = join(r.dir, "apart");
  mkdirSync(apart);
  const { scope } = await commanderIn(r, "t1");
  const data = async (folder: string) => (await scope.repository(folder))!.data;
  const [top, inside, nested, worktree, other] = await Promise.all([project.folder, lib.folder, join(lib.folder, "deep"), tree, repository(apart).folder].map(data));
  assert.equal(new Set([top, inside, nested, worktree].map((each) => projectOf(each!))).size, 1);
  assert.notEqual(projectOf(other!), projectOf(top!));
  assert.equal(releaseLock(worktree!), releaseLock(inside!));
  assert.equal(new Set([top, inside, nested, other].map((each) => releaseLock(each!))).size, 4);
});

test("thread: what it holds keeps out everybody else, its own agents only from each other", async (t) => {
  const r = crewRig(t);
  const { crew, env, scope, place, start } = await commanderIn(r, "t1");
  const theirs = await commanderIn(r, "t4");
  const lock = projectLock("p", "staging");
  const threads = new Threads(env, scope.key);
  threads.activate("one");
  threads.activate("two", "new");
  threads.claimLocks("t1", [lock], []);
  await assert.rejects(theirs.start("work", { locks: [lock] }), /staging is held by thread t1 \("one"\) of another commander/, "a claim counts");
  threads.keepLocks("t1", [lock]);
  await assert.rejects(start("work", { locks: [lock] }), /staging is held by thread t1 \("one"\) until that thread gives it back/);
  await assert.rejects(start("work", { locks: [lock], thread: "t2" }), /held by thread t1/);
  await start("work", { locks: [lock], thread: "t1" });
  await assert.rejects(start("work", { locks: [lock], thread: "t1" }), /staging is in use by p1/);
  // The thread itself is not held up by its own agent.
  assert.equal(holderOf([lock], { env, place, thread: "t1", whole: true }), undefined);
  assert.equal(holdersOf([lock], { env, place, thread: "t2", whole: true }).length, 2);
  assert.deepEqual(crew.list().map(({ task }) => task), ["p1"]);
  // Parked it keeps it. Over it does not.
  threads.close("parked", "t1");
  assert.equal(holderOf([lock], { env, place, thread: "t2", whole: true })?.task, "p1");
  assert.equal(holdersOf([lock], { env, place, thread: "t2", whole: true })[1]?.claim?.left, undefined, "an agent of it still works");
  threads.close("dropped", "t1");
  assert.equal(holdersOf([lock], { env, place, thread: "t2", whole: true }).length, 1);
});

test("its own: what an agent has counts for itself and for its thread, and never what another commander has", async (t) => {
  const r = crewRig(t);
  const { env, scope, place, start } = await commanderIn(r, "t1");
  const theirs = await commanderIn(r, "t4");
  const [mine, other] = [projectLock("p", "staging"), projectLock("p", "queue")];
  const threads = new Threads(env, scope.key);
  threads.activate("one");
  await start("work", { locks: [mine], thread: "t1" });
  await theirs.start("work", { locks: [other], thread: "t1" });
  assert.deepEqual(ownLocks([mine, other], { env, place, thread: "t1", self: join(place, "p1") }), [mine]);
  assert.deepEqual(ownLocks([mine, other], { env, place, thread: "t1", whole: true }), [mine]);
  assert.deepEqual(ownLocks([mine, other], { env, place, thread: "t1" }), []);
  assert.deepEqual(ownLocks([mine, other], { env, place, thread: "t2", whole: true }), []);
});

test("circle: commanders that wait for each other see the same one, also through the order of threads, and none without a lock that is held", (t) => {
  const env = { HOME: home(t) };
  const [one, two] = [new Threads(env, "one"), new Threads(env, "two")];
  const look = (key: string, thread: string) => circleOf({ env, place: tasksPlace(env, key), thread });
  one.activate("a");
  two.activate("b");
  one.claimLocks("t1", ["p:x"], []);
  one.keepLocks("t1", ["p:x"]);
  two.claimLocks("t1", ["p:y"], []);
  two.keepLocks("t1", ["p:y"]);
  one.wait("t1", ["p:y"]);
  assert.equal(look("one", "t1"), undefined);
  assert.deepEqual(waitersFor(["p:y"], { env, place: tasksPlace(env, "two"), thread: "t1" }), ['t1 of another commander (space "another space")']);
  two.wait("t1", ["p:x"]);
  const [mine, theirs] = [look("one", "t1"), look("two", "t1")];
  assert.equal(mine?.way, 't1 waits for y of t1 of another commander (space "another space"), which waits for x of t1');
  // Each sees itself as the own one, so exactly one of them is told to give way.
  assert.equal([mine, theirs].filter((each) => each?.gives === "t1").length, 1);
  one.keepLocks("t1", []);
  assert.equal(look("two", "t1"), undefined);

  // The thread that has the lock comes after the one that waits for it.
  const three = new Threads(env, "three");
  three.activate("first");
  three.activate("second", "new", Date.now(), ["t1"]);
  three.claimLocks("t2", ["p:z"], []);
  three.keepLocks("t2", ["p:z"]);
  three.wait("t1", ["p:z"]);
  assert.equal(look("three", "t1")?.way, "t1 waits for z of t2, which comes after t1");
});

test("killed: a device is free as soon as the process that had it is gone", async (t) => {
  const dir = home(t);
  const env = { HOME: dir };
  const holder = locker(t, dir, working(env, "one"), 0);
  await until(() => holder.said() === "has it");
  const look = () => holderOf([PHONE], { env, place: tasksPlace(env, "two") });
  assert.deepEqual(look(), { lock: PHONE, task: "c1", title: "made-up", space: "another space" });
  assert.match((await new Devices(working(env, "two"), env).take([PHONE]))!, /in use by c1 .*another commander/);
  holder.child.kill("SIGKILL");
  await holder.ended;
  assert.equal(look(), undefined);
});

test("later process: one that got the same id does not hold what the earlier one had", (t) => {
  const env = { HOME: home(t) };
  const place = tasksPlace(env, "two");
  const folder = working(env, "one");
  // This process was started long after what the file says.
  folder.use({ pid: process.pid, at: Date.now() - 60 * 60_000, devices: ["emulator-5554"] });
  assert.equal(holderOf([PHONE], { env, place }), undefined);
  folder.use({ pid: process.pid, at: Date.now(), devices: ["emulator-5554"] });
  assert.ok(holderOf([PHONE], { env, place }));
  folder.use({ pid: process.pid, at: Date.now(), devices: [] });
  folder.save({ ...folder.task(), locks: [PHONE], claiming: { pid: process.pid, at: Date.now() - 60 * 60_000 } });
  folder.note({ kind: "rest", why: "report", at: Date.now() });
  assert.equal(holderOf([PHONE], { env, place }), undefined, "nor does its claim count");
});

test("declared: locks count while the agent works on the instruction, and a run of the user counts only while a report is owed", (t) => {
  const env = { HOME: home(t) };
  const folder = working(env, "one", { locks: [PHONE] });
  const held = () => holderOf([PHONE], { env, place: folder.path.replace(/\/c1$/, "") }) !== undefined;
  assert.ok(held());
  assert.equal(holderOf([PHONE], { env, place: folder.path.replace(/\/c1$/, ""), self: folder.path }), undefined, "its own are not in its way");
  folder.note({ kind: "rest", why: "stopped", at: Date.now() });
  assert.ok(!held());
  folder.note({ kind: "busy", by: "user" });
  assert.ok(held(), "the user lets it go on");
  folder.note({ kind: "report", report: { outcome: "question", summary: "made up" }, at: Date.now() });
  folder.note({ kind: "rest", why: "report", at: Date.now() });
  folder.note({ kind: "busy", by: "user" });
  assert.ok(!held());
  folder.note({ kind: "rest", why: "user", at: Date.now() });
  folder.order({ kind: "instruction", text: "more" });
  assert.ok(held(), "an instruction that it did not take yet counts");
  folder.note({ kind: "ended" });
  assert.ok(!held());
});

test("phantom: a commander that died before the pi of its agent was up holds nothing, in its own space and in others", async (t) => {
  const r = crewRig(t);
  const mine = await commanderIn(r, "t1");
  const theirs = await commanderIn(r, "t4");
  const left = (more: Partial<Task>) => TaskFolder.create(theirs.place, { role: "coder", title: "left", folder: r.dir, models: [{ model: "a/b" }], since: Date.now(), locks: [PHONE], ...more });
  const seen = () => [holderOf([PHONE], { env: mine.env, place: mine.place })?.task, neighbors(mine.env, mine.scope.key).length, theirs.crew.list()[0]?.state];

  const folder = left({ claiming: { pid: process.pid, at: Date.now() } });
  assert.deepEqual(seen(), ["c1", 1, "working"], "while it is claimed");
  folder.save({ ...folder.task(), claiming: { pid: NOBODY, at: Date.now() } });
  assert.deepEqual(seen(), [undefined, 0, "gone"]);
  theirs.crew.oneWriter(r.dir);
  // Its pi may still come up, so nobody writes it off in the first minute.
  assert.deepEqual([theirs.crew.news(30), folder.seen().gone], [[], false]);
  folder.save({ ...folder.task(), claiming: { pid: NOBODY, at: Date.now() - 2 * 60_000 } });
  assert.deepEqual(theirs.crew.news(30).map(({ agent }) => agent.state), ["gone"]);
  folder.remove();

  // An older version writes no claim. Its agent gets a minute.
  const older = left({});
  assert.equal(seen()[1], 1);
  older.save({ ...older.task(), since: Date.now() - 2 * 60_000 });
  assert.deepEqual(seen(), [undefined, 0, "gone"]);
});

test("closed agent: the claim for one that is opened again is seen, although its files say that it is gone", async (t) => {
  const r = crewRig(t);
  const mine = await commanderIn(r, "t1");
  const theirs = await commanderIn(r, "t4");
  await theirs.start("work", { role: "coder", locks: [PHONE] });
  await theirs.crew.end("c1");
  const look = () => [holderOf([PHONE], { env: mine.env, place: mine.place })?.task, neighbors(mine.env, mine.scope.key).length];
  assert.deepEqual(look(), [undefined, 0]);
  const folder = new TaskFolder(join(theirs.place, "c1"));
  folder.save({ ...folder.task(), claiming: { pid: process.pid, at: Date.now() } });
  assert.deepEqual(look(), ["c1", 1]);
});

test("send: a further instruction has its own locks, and a word to an agent at work only adds some", async (t) => {
  const r = crewRig(t);
  const { crew, place, env, start, rested } = await commanderIn(r, "t1");
  const other = "device:other";
  const locks = () => new TaskFolder(join(place, "p1")).task().locks;
  const free = (lock: string) => holderOf([lock], { env, place }) === undefined;
  await start("work", { locks: [PHONE] });
  await assert.rejects(start("work", { locks: [PHONE] }), /emulator-5554 is in use by p1 \("made-up"\) until/, "also within one commander");
  assert.deepEqual(crew.list().map(({ task }) => task), ["p1"], "nothing is left of it");
  await start("work", { locks: [other] });
  // What it has stays, whether or not the word to it gets through.
  await assert.rejects(crew.send("p1", "more", { needs: { locks: [other] } }), /in use by p2/);
  assert.throws(() => crew.unlocked([PHONE, other], "p1"), /device:other is in use by p2/);
  crew.unlocked([PHONE], "p1");
  assert.deepEqual([locks(), free(PHONE)], [[PHONE], false]);
  await crew.send("p2", "report");
  await rested("p2");
  await crew.send("p1", "more", { needs: { locks: [other] } });
  assert.deepEqual(locks(), [PHONE, other]);
  await crew.send("p1", "report");
  await rested("p1");
  assert.ok(free(PHONE) && free(other), "at rest it holds nothing");
  await crew.send("p1", "work");
  assert.deepEqual([locks(), free(PHONE)], [[], true], "nothing of the last instruction comes back");
  assert.equal(new TaskFolder(join(place, "p1")).task().claiming, undefined);
});

test("nothing is left: a start that is refused after its claim closes no agent and leaves no task", async (t) => {
  const r = crewRig(t);
  const { crew, place, start, rested } = await commanderIn(r, "t1");
  const one = { ...limits, agents: 1 };
  await start("report", { limits: one });
  await rested("p1");
  crew.news(30);
  let looks = 0;
  // Free at the first look, and somebody is there once the claim is written.
  const others = async () => (looks++ % 2 ? "Somebody began there." : undefined);
  await assert.rejects(start("work", { role: "coder", limits: one, others }), /Somebody began there/);
  assert.equal(looks, 6, "three times");
  assert.deepEqual([readdirSync(place).filter((name) => name.startsWith("c")), crew.list().map(({ state }) => state)], [[], ["report"]]);
  const second = await start("work", { role: "coder", limits: one });
  assert.deepEqual([second.task, second.closed], ["c1", "p1"]);
});

test("folder: of two commanders that start a writer at the same moment at most one goes on, and the later one is told", async (t) => {
  const r = crewRig(t);
  const both = [await commanderIn(r, "t1"), await commanderIn(r, "t4")];
  const starts = both.map(({ start, env, scope }) =>
    start("work", { role: "coder", others: async () => (neighbors(env, scope.key).length ? "Another commander is there." : undefined) }),
  );
  const ended = await Promise.allSettled(starts);
  assert.ok(ended.filter(({ status }) => status === "fulfilled").length <= 1);
  for (const each of ended) if (each.status === "rejected") assert.match(each.reason.message, /Another commander is there/);
  const working = both.flatMap(({ crew }) => crew.list());
  assert.equal(working.length, ended.filter(({ status }) => status === "fulfilled").length);
});

test("roots: commanders with different state folders see each other, and several can write the same entry at once", async (t) => {
  const dir = home(t);
  const [one, two] = ["one", "two"].map((name) => ({ HOME: dir, XDG_STATE_HOME: join(dir, name) }));
  const usual = { HOME: dir };
  const list = join(dir, ".local/state/dogr-pi-commander/roots");
  const folder = working(one!, "space", { locks: [PHONE] });
  const look = (env: Env) => holderOf([PHONE], { env, place: tasksPlace(env, "space") })?.space;
  assert.equal(look(two!), undefined, "nobody said where it is");

  const script = `import { noteRoot } from ${JSON.stringify(new URL("../src/locks.ts", import.meta.url).href)};
    for (let i = 0; i < 50; i++) noteRoot(process.env, ${JSON.stringify(tasksPlace(one!, "space"))});`;
  const writers = [1, 2].map(() => spawn(process.execPath, ["--input-type=module", "-e", script], { env: { ...one, PATH: process.env.PATH }, stdio: "inherit" }));
  assert.deepEqual(await Promise.all(writers.map((child) => new Promise((done) => child.on("close", done)))), [0, 0]);
  assert.equal(readdirSync(list).length, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(list, readdirSync(list)[0]!), "utf8")), { path: join(dir, "one/dogr-pi-commander") });

  // The same key in another state folder is another space.
  assert.equal(look(two!), "another space");
  assert.equal(look(usual), "another space");
  assert.equal(neighbors(two!, "space").length, 1);
  assert.equal(neighbors(one!, "space").length, 0);
  // The usual folder is always looked at and needs no entry, and a state folder that is gone is in nobody's way.
  noteRoot(usual, tasksPlace(usual, "space"));
  assert.equal(readdirSync(list).length, 1);
  rmSync(join(dir, "one"), { recursive: true });
  assert.deepEqual(spacePlaces(two!, tasksPlace(two!, "space")), []);
  assert.ok(!existsSync(folder.path));
  mkdirSync(tasksPlace(usual, "third"), { recursive: true });
  assert.deepEqual(spacePlaces(two!, tasksPlace(two!, "space")), [tasksPlace(usual, "third")]);
});

test("booting: a commander that dies after starting pi still keeps the device and folder while pi comes up", async (t) => {
  const r = crewRig(t);
  const slowPi = join(r.dir, "slow-pi.mjs");
  writeFileSync(
    slowPi,
    `#!${process.execPath}
import { setTimeout as wait } from "node:timers/promises";
import { TaskFolder } from ${JSON.stringify(new URL("../src/tasks.ts", import.meta.url).href)};
const folder = new TaskFolder(process.env.DOGR_COMMANDER_TASK);
await wait(500);
folder.note({ kind: "started", pid: process.pid, at: Date.now() });
folder.note({ kind: "took", order: 0, at: Date.now() });
folder.note({ kind: "busy", by: "commander" });
setInterval(() => {}, 1000);
`,
    { mode: 0o755 },
  );
  r.env.DOGR_PI = slowPi;
  const mine = await commanderIn(r, "t1");
  const theirs = await commanderIn(r, "t4");
  const starting = theirs.start("work", { role: "coder", locks: [PHONE] });
  const folder = new TaskFolder(join(theirs.place, "c1"));
  try {
    await until(() => existsSync(join(folder.path, "task.json")) && Boolean(folder.task().terminal));
    // Simulate the first commander dying while the already-spawned pi is still starting.
    const task = folder.task();
    if (task.claiming) folder.save({ ...task, claiming: { ...task.claiming, pid: NOBODY } });
    assert.equal(folder.notes().length, 0, "pi has not written started yet");
    assert.equal(holderOf([PHONE], { env: mine.env, place: mine.place })?.task, "c1");
    assert.equal(neighbors(mine.env, mine.scope.key).length, 1);
    await assert.rejects(mine.start("work", { role: "coder", locks: [PHONE] }), /emulator-5554 is in use by c1/);
  } finally {
    await starting.catch(() => undefined);
  }
});

test("marked gone: a still-running agent cannot treat its old declared lock as held once others do not", async (t) => {
  const env = { HOME: home(t) };
  const place = tasksPlace(env, "one");
  const first = working(env, "one", { locks: [PHONE] });
  // Marked gone (for example after end or start timed out) while its pi process still runs.
  first.markSeen({ notes: first.notes().length, gone: true });
  const second = working(env, "one", { locks: [PHONE] });
  assert.equal(holderOf([PHONE], { env, place, self: second.path }), undefined);
  const devices = new Devices(first, env);
  assert.match(devices.trouble([PHONE]) ?? "", /in use by c2/);
  assert.match((await devices.take([PHONE])) ?? "", /in use by c2/);
  // Once the other agent rests, this agent takes the device in using.json so others see it.
  second.note({ kind: "rest", why: "report", at: Date.now() });
  assert.equal(await devices.take([PHONE]), undefined);
  assert.equal(holderOf([PHONE], { env, place, self: second.path })?.task, "c1");
});

test("send: an agent that comes to rest before the claim does not keep the locks of its finished run", async (t) => {
  const r = crewRig(t);
  const { crew, place, env, start } = await commanderIn(r, "t1");
  await start("work", { role: "coder", locks: [PHONE] });
  await start("work", { role: "planner" });
  const coder = new TaskFolder(join(place, "c1"));
  const planner = new TaskFolder(join(place, "p1"));

  // The user lets it go on while a report is owed, so its declared lock counts until that run rests.
  coder.note({ kind: "rest", why: "stopped", at: Date.now() });
  coder.note({ kind: "busy", by: "user" });
  let rested = false;
  await crew.send("c1", "no device needed", {
    needs: {
      locks: [],
      others: async () => {
        if (!rested) {
          rested = true;
          coder.note({ kind: "rest", why: "unreported", at: Date.now() });
          planner.use({ pid: process.pid, at: Date.now(), devices: ["emulator-5554"] });
        }
        return undefined;
      },
    },
  });
  assert.deepEqual(coder.task().locks, []);
  assert.equal(holderOf([PHONE], { env, place, self: planner.path }), undefined);
  assert.equal(holderOf([PHONE], { env, place, self: coder.path })?.task, "p1");
});

test("steered: an agent that comes to rest while a word to it is on its way keeps its locks, or nothing is sent", async (t) => {
  const r = crewRig(t);
  const { crew, scope, place, env, start } = await commanderIn(r, "t1");
  await start("work", { role: "coder", locks: [PHONE] });
  await start("work");
  const coder = new TaskFolder(join(place, "c1"));
  const planner = new TaskFolder(join(place, "p1"));
  /** Whether the other agent takes the device at that moment. */
  let taken = false;
  // Git is asked for the instruction, after the look at whether the agent works.
  scope.uncommitted = async () => {
    coder.note({ kind: "rest", why: "stopped", at: Date.now() });
    if (taken) planner.use({ pid: process.pid, at: Date.now(), devices: ["emulator-5554"] });
    return [];
  };
  const more = coder.orders().length;
  assert.deepEqual(await crew.send("c1", "work"), { held: [PHONE], dropped: [] });
  assert.equal(holderOf([PHONE], { env, place, self: planner.path })?.task, "c1");
  await until(() => coder.notes().at(-1)?.kind === "busy");
  taken = true;
  await assert.rejects(crew.send("c1", "work"), /in use by p1/);
  assert.equal(coder.orders().length, more + 1);
  // Now it is known to rest, so the instruction goes without the device, and that is said.
  assert.deepEqual(await crew.send("c1", "work"), { held: [], dropped: [PHONE] });
});

test("booting: the minute counts from the instruction, however long the commander waited before it", (t) => {
  const env = { HOME: home(t) };
  const place = tasksPlace(env, "one");
  const old = Date.now() - 5 * 60_000;
  const more = { since: old, locks: [PHONE], claiming: { pid: NOBODY, at: old } };
  const folder = TaskFolder.create(place, { role: "coder", title: "made-up", folder: "/made-up", models: [{ model: "a/b" }], ...more });
  const held = () => holderOf([PHONE], { env, place }) !== undefined;
  assert.ok(!held(), "no pi was started");
  folder.order({ kind: "instruction", text: "work", at: Date.now() - 2 * 60_000 });
  assert.ok(!held(), "it never came up");
  folder.order({ kind: "instruction", text: "work", at: Date.now() });
  assert.ok(held());
});

test("release path: a trailing slash alone is refused", () => {
  for (const wrong of ["release:/", "release:///"]) assert.throws(() => readLocks([wrong]), /is no lock/);
});

test("circle with after: gives names a thread that holds a lock in the circle, not one without locks", (t) => {
  const env = { HOME: home(t) };
  const look = (key: string, thread: string) => circleOf({ env, place: tasksPlace(env, key), thread });

  // Same space: t1 holds no lock, while t2 holds z and comes after t1.
  const three = new Threads(env, "three");
  three.activate("first");
  three.activate("second", "new", Date.now(), ["t1"]);
  three.claimLocks("t2", ["p:z"], []);
  three.keepLocks("t2", ["p:z"]);
  three.wait("t1", ["p:z"]);
  assert.equal(look("three", "t1")?.gives, "t2");

  // Two spaces: one.t2 holds nothing and began waiting last; only two.t1 and one.t1 hold locks in the circle.
  const [one, two] = [new Threads(env, "one"), new Threads(env, "two")];
  one.activate("a");
  one.activate("b", "new");
  one.activate(undefined, "t1", Date.now(), ["t2"]);
  one.claimLocks("t1", ["p:x"], []);
  one.keepLocks("t1", ["p:x"]);
  two.activate("c");
  two.claimLocks("t1", ["p:y"], []);
  two.keepLocks("t1", ["p:y"]);
  two.wait("t1", ["p:x"]);
  // Ensure one.t2 has a later wait timestamp than two.t1.
  const later = (two.find("t1")?.waits?.since ?? Date.now()) + 10;
  one.wait("t2", ["p:y"]);
  const file = join(tasksPlace(env, "one"), "threads.json");
  const raw = JSON.parse(readFileSync(file, "utf8"));
  raw.threads[1].waits.since = later;
  writeFileSync(file, JSON.stringify(raw));

  const [fromOne, fromTwo] = [look("one", "t2"), look("two", "t1")];
  assert.ok(fromOne && fromTwo);
  assert.notEqual(fromOne.gives, "t2");
  assert.doesNotMatch(fromTwo.gives, /^t2\b/);
  assert.equal([fromOne.gives === "t1", fromTwo.gives === "t1"].filter(Boolean).length, 1, "both sides agree on the same lock holder");
});
