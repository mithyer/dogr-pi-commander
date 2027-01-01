import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Crew, factsOfTask } from "../src/crew.ts";
import { type Role, settingsFile } from "../src/roles.ts";
import { openScope } from "../src/scope.ts";
import { changedFiles, changedLines, snapshot } from "../src/snapshot.ts";
import { type Report, TaskFolder, tasksPlace } from "../src/tasks.ts";
import { type Rig, crewRig, repository, submodule, until } from "./fixture.ts";

/** Opens the space of a rig with a crew whose agents are the stand-in. */
async function crewOf(r: Rig) {
  const scope = await openScope(r.env);
  return { scope, crew: new Crew(scope, { pi: r.env.DOGR_PI!, extension: "/made-up/worker.ts", prompts: "/made-up", env: r.env }) };
}

/** Opens the space of a rig with a crew that knows which goals ended, and what makes agents report in it. */
async function endings(r: Rig) {
  const scope = await openScope(r.env);
  const ended = new Set<string>();
  const crew = new Crew(scope, { pi: r.env.DOGR_PI!, extension: "/made-up/worker.ts", prompts: "/made-up", env: r.env, ended: (thread) => ended.has(thread) });
  const limits = { agents: 40, rounds: 3, minutes: 30 };
  const task = (id: string) => new TaskFolder(join(tasksPlace(r.env, scope.key), id));
  /** Has the commander hear of everything. */
  const hear = () => crew.news(30).map((news) => (crew.delivered(news), news));
  /** Waits until a run has begun after something was done, and keeps the times of two steps apart. */
  const busy = async (id: string, act: () => Promise<unknown>) => {
    const runs = () => task(id).notes().filter((note) => note.kind === "busy").length;
    const before = existsSync(task(id).path) ? runs() : 0;
    await act();
    await until(() => runs() > before);
    await new Promise((done) => setTimeout(done, 5));
  };
  const says = async (id: string, outcome: Report["outcome"]) => {
    task(id).note({ kind: "report", report: { outcome, summary: "made up" }, at: Date.now() });
    task(id).note({ kind: "rest", why: "report", at: Date.now() });
    await new Promise((done) => setTimeout(done, 5));
    hear();
  };
  const begin = async (role: Role, more: object = {}) => {
    const { task: id } = await crew.start({ ...wanted(r, "work", role), limits, ...more });
    await until(() => task(id).notes().some((note) => note.kind === "busy"));
    return id;
  };
  /** Starts an agent that reports this. */
  const reports = async (role: Role, outcome: Report["outcome"], more: object = {}) => {
    const id = await begin(role, more);
    await says(id, outcome);
    return id;
  };
  /** Gives an agent more to do, on which it reports this. */
  const again = async (id: string, outcome: Report["outcome"], thread = "t1") => {
    await busy(id, () => crew.send(id, "work", { thread }));
    await says(id, outcome);
  };
  return { crew, scope, ended, limits, task, hear, busy, begin, says, reports, again, names: () => crew.finished().map((agent) => agent.task) };
}

/** What `start` needs, with a given instruction. */
const wanted = (r: Rig, instruction: string, role: Role = "coder") => ({
  ...{ role, title: "made-up", instruction, folder: r.dir, models: [{ model: "made-up/fake" }] },
  limits: { agents: 3, rounds: 3, minutes: 30 },
});

/** Waits for news and returns the first. */
const next = (crew: Crew, minutes = 30) => until(() => crew.news(minutes)[0]);

test("start: a new tab of this space with the labels, and the agent shows up as directed", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  const agent = await crew.start({ ...wanted(r, "work"), git: { commit: "abc", changed: 0 } });
  assert.deepEqual([agent.task, agent.terminal, agent.state], ["c1", "t20", "working"]);
  const run = readFileSync(join(r.dir, "calls.jsonl"), "utf8").split("\n").find((line) => line.includes('"run"'))!;
  const { args } = JSON.parse(run);
  assert.ok(args.includes("herdr.space=sp-home") && args.includes("dogr.commander=sp-home") && args.includes("dogr.task=c1"));
  // The instruction is not on the command line, where every user of the computer could read it.
  assert.ok(!run.includes('"work"'));
  assert.ok(args.indexOf("--herdr") < args.indexOf("--"), "the backend is named in front of the program");
  const pane = (await scope.status()).panes.find((each) => each.terminal === "t20")!;
  assert.deepEqual([pane.owner, pane.task], ["directed", "c1"]);
});

test("one writer: one agent at a time changes the folder; one that rests is not in the way", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "work"));
  await assert.rejects(crew.start(wanted(r, "x", "debugger")), /c1 .* is working in/);
  assert.equal((await crew.start(wanted(r, "work", "planner"))).task, "p1");
  await crew.send("c1", "report");
  await until(() => crew.list()[0]!.state === "report");
  const checker = await crew.start({ ...wanted(r, "work", "debugger"), checks: "c1" });
  assert.deepEqual([checker.task, checker.checks], ["d1", "c1"]);
  await assert.rejects(crew.send("c1", "more"), /d1 .* is working in/);
  // An agent that is working itself can still be told more.
  await crew.send("d1", "report");
});

test("question: a waiting call is told once, shown as the agent wrote it, and answered once", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  await crew.start(wanted(r, "work"));
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c1"));
  const question = { id: 1, tool: "bash", what: "curl example.com", reason: "network" };
  folder.note({ kind: "busy", by: "commander" });
  folder.note({ kind: "ask", question, at: 1 });
  assert.deepEqual((await next(crew)).questions, [1]);
  assert.deepEqual(crew.news(30), []);
  assert.deepEqual(crew.report("c1").agent.asks, [question]);
  assert.throws(() => crew.answer("c1", 2, true), /does not wait/);
  crew.answer("c1", 1, false, "no");
  assert.deepEqual(folder.answers(), [{ id: 1, allow: false, reason: "no" }]);
  folder.note({ kind: "answered", id: 1, allow: false, by: "commander" });
  assert.equal(crew.list()[0]!.asks, undefined);
  assert.throws(() => crew.answer("c1", 1, true), /does not wait/);
  // Further calls are allowed only where the question offers that, and never with a no.
  const repeat = { tool: "tap", same: { device: "made-up" } };
  for (const [id, allow, offer] of [[2, true, true], [3, false, true], [4, true, false]] as const) {
    folder.note({ kind: "ask", question: { ...question, id, ...(offer ? { repeat } : {}) }, at: 1 });
    crew.answer("c1", id, allow, undefined, true);
    folder.note({ kind: "answered", id, allow, by: "commander" });
  }
  assert.deepEqual(folder.answers().slice(1), [{ id: 2, allow: true, further: true }, { id: 3, allow: false }, { id: 4, allow: true }]);
});

test("several questions: calls that wait at once are all told, and each one is answered by its number", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  await crew.start(wanted(r, "work"));
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c1"));
  const ask = (id: number) => folder.note({ kind: "ask", question: { id, tool: "tap", what: `made up ${id}`, reason: "plugin" }, at: 1 });
  folder.note({ kind: "busy", by: "commander" });
  ask(1);
  ask(2);
  assert.deepEqual((await next(crew)).questions, [1, 2]);
  ask(3);
  assert.deepEqual((await next(crew)).questions, [3], "only what is new is told");
  assert.deepEqual(crew.list()[0]!.asks?.map(({ id }) => id), [1, 2, 3]);
  // The last one first: the others must not be lost with it.
  assert.deepEqual(crew.answer("c1", 3, true), [1, 2]);
  folder.note({ kind: "answered", id: 3, allow: true, by: "commander" });
  assert.deepEqual(crew.news(30), []);
  assert.deepEqual(crew.answer("c1", 1, true), [2]);
  assert.deepEqual(crew.answer("c1", 2, false, "no"), []);
  folder.note({ kind: "rest", why: "report", at: 2 });
  assert.equal(crew.list()[0]!.asks, undefined, "nothing waits once the agent came to rest");
  assert.throws(() => crew.answer("c1", 2, true), /does not wait/);
});

test("planner writes: only while nobody else changes the folder, and nobody begins there until it is over", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  await crew.start(wanted(r, "work", "planner"));
  await crew.start(wanted(r, "work"));
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "p1"));
  const ask = (id: number, writes?: true) =>
    folder.note({ kind: "ask", question: { id, tool: "bash", what: "touch a", reason: "made-up", ...(writes ? { writes } : {}) }, at: 1 });
  ask(1);
  crew.answer("p1", 1, true);
  folder.note({ kind: "answered", id: 1, allow: true, by: "commander" });
  ask(2, true);
  assert.throws(() => crew.answer("p1", 2, true), /c1 .* is working in/);
  await crew.send("c1", "report");
  await until(() => crew.list().find(({ task }) => task === "c1")?.state === "report");
  // It waits for the answer, which is not in the way yet.
  crew.oneWriter(r.dir);
  crew.answer("p1", 2, true);
  await assert.rejects(crew.send("c1", "more"), /p1 .* is working in/);
  folder.note({ kind: "before", at: 2 });
  folder.note({ kind: "answered", id: 2, allow: true, by: "commander" });
  await assert.rejects(crew.send("c1", "more"), /p1 .* is working in/);
  folder.note({ kind: "after", at: 3 });
  await crew.send("c1", "report");
  // Git could not tell what it was.
  assert.deepEqual(crew.report("p1").wrote, { task: "p1", files: [], added: 0, removed: 0, unknown: true });
});

test("limit: no more agents than the user allows", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  const limits = { agents: 1, rounds: 3, minutes: 30 };
  await crew.start({ ...wanted(r, "report"), limits });
  await until(() => crew.list()[0]?.state === "report");
  // The commander has not heard of its report yet.
  await assert.rejects(crew.start({ ...wanted(r, "x"), limits }), /which is the limit\. .*c1/);
  assert.equal(crew.news(30).length, 1);
  await assert.rejects(crew.start({ ...wanted(r, "x"), limits }), /which is the limit/, "nobody decided about a check of its change");
  crew.skip("c1");
  // Now it is done, so it makes room, unless it is the one whose work is to be checked.
  assert.throws(() => crew.room("debugger", r.dir, limits, "c1"), /which is the limit/);
  const second = await crew.start({ ...wanted(r, "more"), limits });
  assert.deepEqual([second.task, second.closed], ["c2", "c1"]);
  assert.deepEqual(crew.list().map(({ task }) => task), ["c2"]);
  // One that works is never closed.
  await assert.rejects(crew.start({ ...wanted(r, "x", "planner"), limits }), /which is the limit/);
  await crew.end("c2");
  assert.deepEqual(crew.list(), []);
});

test("places: a check closes a coder that is done although its change waits, and nothing that works or has an unchecked test", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  const limits = { agents: 3, rounds: 3, minutes: 30 };
  const folders = ["one", "two", "three"].map((name) => join(r.dir, name));
  for (const folder of folders) mkdirSync(folder);
  for (const folder of folders) await crew.start({ ...wanted(r, "work"), folder, limits });
  const stateOf = (id: string) => crew.list().find(({ task }) => task === id)?.state;
  const done = async (id: string) => {
    await crew.send(id, "report");
    await until(() => stateOf(id) === "report");
    crew.news(30);
  };
  const check = () => crew.start({ ...wanted(r, "report", "debugger"), folder: folders[0]!, checks: "c1", limits });
  await done("c1");
  await assert.rejects(check(), /which is the limit.*wait until another one is done.*higher limit of agents/);
  await done("c2");
  assert.throws(() => crew.room("planner", r.dir, limits), /which is the limit/, "only for a check");
  const first = await check();
  assert.deepEqual([first.task, first.closed], ["d1", "c2"]);
  assert.ok(crew.undecided("c2"), "the decision still waits");
});

test("passed: the report names the calls that ran without a question, the newest ones of this round", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  await crew.start(wanted(r, "work"));
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c1"));
  await until(() => folder.notes().some((note) => note.kind === "busy"));
  assert.equal(folder.task().settings, settingsFile(r.env));
  assert.equal(crew.report("c1").passed, undefined);
  const pass = (what: string) => folder.note({ kind: "passed", tool: "bash", what, reason: "It uses the network.", at: Date.now() });
  pass(`curl ${"x".repeat(1_000)}`);
  const [long] = crew.report("c1").passed!;
  assert.deepEqual([long!.tool, long!.what.length, long!.reason], ["bash", 200, "It uses the network."]);
  assert.equal(crew.report("c1").passedBefore, undefined);
  for (let i = 0; i < 31; i++) pass(`curl ${i}`);
  const { passed, passedBefore } = crew.report("c1");
  assert.deepEqual([passed!.length, passed!.at(-1)!.what, passedBefore], [30, "curl 30", 2]);
  assert.deepEqual(crew.news(30), [], "it wakes nobody");
});

test("news: a look between the report and the rest does not use the report up", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  const { folder: place } = repository(r.dir);
  await crew.start({ ...wanted(r, "work"), folder: place });
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c1"));
  await until(() => folder.notes().some((note) => note.kind === "busy"));
  const report = (outcome: Report["outcome"]) => folder.note({ kind: "report", report: { outcome, summary: "made up" }, at: Date.now() });
  const tree = snapshot(place)!.tree!;
  writeFileSync(join(place, "a.txt"), "made up\n");
  folder.note({ kind: "before", tree, at: Date.now() });
  report("question");
  assert.deepEqual(crew.news(30), []);
  folder.note({ kind: "after", tree: snapshot(place)!.tree!, files: ["a.txt"], at: Date.now() });
  assert.deepEqual(crew.news(30), []);
  folder.note({ kind: "rest", why: "report", at: Date.now() });
  const [told] = crew.news(30);
  assert.deepEqual([told?.outcome, told?.agent.outcome, told?.agent.state], ["question", "question", "report"]);
  assert.ok(told?.undecided, "what it changed is told as well");
  assert.deepEqual(crew.news(30), []);

  // Once told, a report does not come along with the end of the next run.
  await crew.send("c1", "work");
  await until(() => folder.notes().at(-1)?.kind === "busy");
  assert.deepEqual(crew.news(30), []);
  folder.note({ kind: "rest", why: "stopped", at: Date.now() });
  assert.equal(crew.news(30)[0]?.outcome, undefined);

  // Neither does one that a further instruction replaced before the agent came to rest.
  await crew.send("c1", "work");
  await until(() => folder.notes().at(-1)?.kind === "busy");
  report("done");
  assert.deepEqual(crew.news(30), []);
  await crew.send("c1", "work");
  await until(() => folder.notes().at(-1)?.kind === "busy");
  assert.deepEqual(crew.news(30), []);
  folder.note({ kind: "rest", why: "stopped", at: Date.now() });
  assert.equal(crew.news(30)[0]?.outcome, undefined);

  // The agent goes before it comes to rest.
  await crew.send("c1", "work");
  await until(() => folder.notes().at(-1)?.kind === "busy");
  report("failed");
  assert.deepEqual(crew.news(30), []);
  folder.note({ kind: "ended" });
  const [gone] = crew.news(30);
  assert.deepEqual([gone?.outcome, gone?.agent.state], ["failed", "gone"]);
});

test("places: two undecided coders and a debugger with an unchecked test leave room for the second debugger", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  const limits = { agents: 3, rounds: 3, minutes: 30 };
  const { folder } = repository(r.dir);
  const other = join(r.dir, "other");
  mkdirSync(other);
  const rested = async (id: string) => {
    await until(() => crew.list().find(({ task }) => task === id)?.state === "report");
    crew.news(30);
  };
  await crew.start({ ...wanted(r, "report"), folder, limits });
  await rested("c1");
  await crew.start({ ...wanted(r, "report"), folder: other, limits });
  await rested("c2");
  await crew.start({ ...wanted(r, "report", "debugger"), folder, checks: "c1", limits, git: { changed: 0 } });
  await rested("d1");
  const note = new TaskFolder(join(tasksPlace(r.env, scope.key), "d1"));
  const tree = snapshot(folder)!.tree!;
  writeFileSync(join(folder, "a.test.txt"), "made up");
  note.note({ kind: "before", tree, at: Date.now() });
  note.note({ kind: "after", tree: snapshot(folder)!.tree!, files: ["a.test.txt"], at: Date.now() });
  note.note({ kind: "rest", why: "report", at: Date.now() });
  crew.news(30);
  const second = await crew.start({ ...wanted(r, "report", "debugger"), folder, checks: "d1", limits, git: { changed: 0 } });
  assert.equal(second.task, "d2");
  assert.ok(["c1", "c2"].includes(second.closed!), second.closed);
  assert.ok(crew.list().some(({ task }) => task === "d1"), "the one that is checked stays");
});

test("planner: its plan lies outside of the project and is read with the report", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  const { plan } = await crew.start(wanted(r, "plan report", "planner"));
  assert.match(plan!, /dogr-pi-commander\/[0-9a-f]{16}\/p1\/plan\.md$/);
  await until(() => crew.report("p1").report);
  assert.equal(crew.report("p1").plan, "a made-up plan");
});

test("rounds: failed reports count until a check passes or the user speaks", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "failed report"));
  await until(() => crew.failedRounds(0).all === 1);
  await crew.start({ ...wanted(r, "failed report", "debugger"), checks: "c1" });
  await until(() => crew.failedRounds(0).all === 2);
  assert.equal(crew.failedRounds(Date.now()).all, 0);
  await crew.send("c1", "report");
  await until(() => crew.list().find((agent) => agent.task === "c1")?.state === "report");
  await crew.send("d1", "report");
  await until(() => crew.failedRounds(0).all === 0);
});

test("plan: a debugger that checks one is told where it is, also when it looks again", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  const { plan } = await crew.start(wanted(r, "plan report", "planner"));
  await until(() => crew.report("p1").report);
  const checker = await crew.start({ ...wanted(r, "report", "debugger"), checks: "p1" });
  assert.equal(checker.checks, "p1");
  await until(() => crew.list().find(({ task }) => task === "d1")?.state === "report");
  await crew.send("d1", "report again");
  const told = new TaskFolder(join(tasksPlace(r.env, scope.key), "d1")).orders().map((order) => (order.kind === "instruction" ? order.text : ""));
  assert.equal(told.length, 2);
  for (const text of told) assert.ok(text?.includes(`\n\nThe plan to check is in ${plan}. Its planner corrects it`), text);
});

test("rounds: a plan that passes clears what was wrong with the plan, and no failure of a coder", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  const place = tasksPlace(r.env, scope.key);
  let now = 0;
  /** Makes a task and returns what has it hand in a report, later than everything before it. */
  const add = (role: Role, checks?: string) => {
    const task = { role, title: "made-up", folder: r.dir, models: [{ model: "made-up/fake" }], since: 1 };
    const folder = TaskFolder.create(place, { ...task, ...(checks ? { checks } : {}) });
    return (outcome: "done" | "rejected" | "failed") => {
      folder.note({ kind: "report", report: { outcome, summary: "made up" }, at: ++now });
      return crew.failedRounds(0).all;
    };
  };
  const [coder, planner, checker] = [add("coder"), add("planner"), add("debugger", "p1")];
  assert.equal(coder("failed"), 1);
  assert.equal(planner("failed"), 2);
  assert.equal(planner("done"), 2);
  assert.equal(checker("rejected"), 3);
  assert.equal(checker("done"), 2, "the plan was not handed in again");
  assert.equal(planner("done"), 2);
  assert.equal(checker("done"), 1, "the work still failed");
  assert.equal(coder("done"), 1);
  assert.equal(add("debugger", "c1")("done"), 0);
});

test("rounds: a cause that was found clears nothing, and a rejection stays until the work was handed in again", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  const place = tasksPlace(r.env, scope.key);
  const add = (role: Role, checks?: string) =>
    TaskFolder.create(place, { role, title: "made-up", folder: r.dir, models: [{ model: "made-up/fake" }], since: 1, ...(checks ? { checks } : {}) });
  let now = 0;
  /** Has a task hand in a report, later than everything before it. */
  const says = (folder: TaskFolder, outcome: "done" | "rejected" | "failed") => {
    folder.note({ kind: "report", report: { outcome, summary: "made up" }, at: ++now });
    return crew.failedRounds(0).all;
  };
  const coder = add("coder");
  assert.equal(says(coder, "failed"), 1);
  assert.equal(says(add("debugger"), "done"), 1, "it only looked for the cause");
  const checker = add("debugger", "c1");
  assert.equal(says(checker, "done"), 1, "work that failed cannot pass");
  assert.equal(says(coder, "done"), 1);
  assert.equal(says(checker, "rejected"), 2);
  assert.equal(says(checker, "done"), 1, "the same work again, perhaps only with the cause");
  assert.equal(says(checker, "failed"), 2);
  assert.equal(says(coder, "done"), 2);
  assert.equal(says(checker, "done"), 0);
  // Work from before the user's last word can be checked after it.
  assert.equal(says(checker, "failed"), 1);
  assert.equal(says(checker, "done"), 0);
  assert.equal(crew.failedRounds(now - 2).all, 0);
});

test("rounds: they are counted for each work, and what is only about an added check does not count for the work", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  const place = tasksPlace(r.env, scope.key);
  const add = (role: Role, checks?: string, reviewer?: true) =>
    TaskFolder.create(place, {
      ...{ role, title: "made-up", folder: r.dir, models: [{ model: "made-up/fake" }], since: 1 },
      ...(checks ? { checks } : {}),
      ...(reviewer ? { reviewer } : {}),
    });
  // Real times, because leaving out a check takes the clock.
  let now = Date.now() - 1000;
  const says = (folder: TaskFolder, outcome: "done" | "rejected" | "failed") => {
    folder.note({ kind: "report", report: { outcome, summary: "made up" }, at: ++now });
    return crew.failedRounds(0);
  };
  const [one, two] = [add("coder"), add("coder")];
  const [first, second] = [add("debugger", "c1"), add("debugger", "c2")];
  says(one, "done");
  says(two, "done");
  says(first, "rejected");
  assert.deepEqual(says(second, "rejected"), { work: 1, task: "c1", all: 2 });
  assert.deepEqual(says(second, "rejected"), { work: 2, task: "c2", all: 3 });
  assert.deepEqual(crew.failedRounds(0, "c1"), { work: 1, task: "c1", all: 3 });
  assert.deepEqual(crew.failedRounds(0, "c9"), { work: 0, all: 3 });
  const reviewer = add("debugger", "d1", true);
  says(reviewer, "rejected");
  says(reviewer, "rejected");
  assert.deepEqual(says(reviewer, "failed"), { work: 3, task: "d1", all: 3 }, "two debuggers can go round in circles, too");
  assert.deepEqual(says(reviewer, "done"), { work: 2, task: "c2", all: 3 });
  // The commander judges the repair itself, once it was handed in.
  two.save({ ...two.task(), skipped: ++now });
  assert.equal(crew.failedRounds(0, "c2").work, 2);
  says(two, "done");
  two.save({ ...two.task(), skipped: ++now });
  assert.deepEqual(crew.failedRounds(0), { work: 1, task: "c1", all: 1 });
});

test("rounds: a check that passes clears the failures of its own folder only", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  const other = join(r.dir, "other");
  mkdirSync(other);
  await crew.start(wanted(r, "failed report"));
  await crew.start({ ...wanted(r, "failed report"), folder: other });
  await until(() => crew.failedRounds(0).all === 2);
  await crew.send("c2", "report");
  await until(() => crew.list().find((agent) => agent.task === "c2")?.state === "report");
  await crew.start({ ...wanted(r, "report", "debugger"), folder: other, checks: "c2" });
  await until(() => crew.list().find((agent) => agent.task === "d1")?.state === "report");
  assert.equal(crew.failedRounds(0).all, 1, "the failure in the first folder is still open");
});

test("threads: a check that passes clears no failure of another thread that goes on", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  const place = tasksPlace(r.env, scope.key);
  const add = (role: Role, checks?: string) =>
    TaskFolder.create(place, { role, title: "made-up", folder: r.dir, models: [{ model: "made-up/fake" }], since: 1, ...(checks ? { checks } : {}) });
  let now = 0;
  /** Has a task take an instruction for a thread and hand in a report on it. */
  const says = (folder: TaskFolder, thread: string | undefined, outcome: "done" | "failed") => {
    folder.order({ kind: "instruction", text: "made up", at: ++now, ...(thread ? { thread } : {}) });
    folder.note({ kind: "took", order: folder.orders().length - 1, at: now });
    folder.note({ kind: "report", report: { outcome, summary: "made up" }, at: ++now });
  };
  const all = (...live: string[]) => crew.failedRounds(0, undefined, live).all;
  const [one, two] = [add("coder"), add("coder")];
  says(one, "t1", "failed");
  says(two, "t2", "failed");
  says(two, "t2", "done");
  assert.equal(all("t1", "t2"), 2);
  says(add("debugger", "c2"), "t2", "done");
  assert.equal(all("t1", "t2"), 1, "that of t1 stays");
  assert.equal(all("t2"), 0, "nobody checks what is over");
  says(one, "t1", "done");
  says(add("debugger", "c1"), "t1", "done");
  assert.equal(all("t1", "t2"), 0);
  // The same for a check that is left out: it is about the thread of the last report.
  says(one, "t1", "failed");
  says(one, "t2", "failed");
  says(one, "t2", "done");
  one.save({ ...one.task(), skipped: ++now });
  assert.equal(all("t1", "t2"), 1);
  assert.equal(all(), 0);
});

test("threads: a debugger's pass is measured against the work of its own thread, not against what the coder did in another", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  const place = tasksPlace(r.env, scope.key);
  const add = (role: Role, checks?: string) =>
    TaskFolder.create(place, { role, title: "made-up", folder: r.dir, models: [{ model: "made-up/fake" }], since: 1, ...(checks ? { checks } : {}) });
  let now = 0;
  /** Has a task report on an instruction for a thread, and counts the failures after it. */
  const says = (folder: TaskFolder, thread: string | undefined, outcome: Report["outcome"]) => {
    folder.order({ kind: "instruction", text: "made up", at: ++now, ...(thread ? { thread } : {}) });
    folder.note({ kind: "took", order: folder.orders().length - 1, at: now });
    folder.note({ kind: "report", report: { outcome, summary: "made up" }, at: ++now });
    return crew.failedRounds(0, undefined, ["t1", "t2"]).all;
  };
  const coder = add("coder");
  const checker = add("debugger", "c1");
  says(coder, "t1", "failed");
  says(coder, "t2", "done");
  assert.equal(says(checker, "t1", "done"), 1, "it found the cause, and nothing is mended in t1");
  assert.equal(says(checker, undefined, "done"), 1, "without a thread it is about none of them");
  says(coder, "t1", "done");
  assert.equal(says(coder, "t2", "failed"), 2);
  assert.equal(says(checker, "t1", "done"), 1, "t1 is mended, whatever failed in t2");
  says(coder, "t2", "done");
  assert.equal(says(checker, undefined, "done"), 1, "a run without a thread clears nothing in t2");
  assert.equal(says(checker, "t2", "done"), 0);
  says(coder, undefined, "failed");
  says(coder, "t1", "done");
  assert.equal(says(checker, "t1", "done"), 0, "what belongs to none is cleared by everything");
});

test("late: told once per instruction, and the end is still news", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "work"));
  assert.deepEqual(crew.news(30), []);
  assert.equal((await next(crew, 0)).late, 0);
  assert.deepEqual(crew.news(0), []);
  await crew.send("c1", "report");
  assert.equal((await until(() => crew.news(30)[0])).outcome, "done");
});

test("level: only what the agent told about the model in use, since it was last opened", (t) => {
  const folder = TaskFolder.create(join(crewRig(t).dir, "level"), { role: "coder", title: "x", folder: "/made-up", models: [{ model: "a/b", thinking: "high" }], since: 1 });
  const level = () => factsOfTask(folder).level;
  // What the task asks for is no proof, and an older agent tells nothing.
  assert.equal(level(), undefined);
  folder.tellLevel({ model: "a/b", level: "medium", at: 10 });
  assert.equal(level(), "medium");
  // The user took another model in the pane, which the card does not name.
  folder.tellLevel({ model: "a/c", level: "xhigh", at: 11 });
  assert.equal(level(), undefined);
  folder.note({ kind: "model", model: "a/c", after: "a/b" });
  assert.equal(level(), "xhigh");
  folder.note({ kind: "reopened", orders: 0, at: 20 });
  folder.tellLevel({ model: "a/b", level: "low", at: 19 });
  assert.equal(level(), undefined);
  folder.tellLevel({ model: "a/b", level: "low", at: 21 });
  assert.equal(level(), "low");
});

test("news: a task that cannot be read does not take the news of the others with it", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  await crew.start(wanted(r, "report"));
  await crew.start(wanted(r, "plan report", "planner"));
  await until(() => crew.report("c1").report && crew.report("p1").report);
  const notes = join(tasksPlace(r.env, scope.key), "p1", "notes.jsonl");
  rmSync(notes);
  mkdirSync(notes);
  assert.deepEqual(crew.news(30).map(({ agent, outcome }) => [agent.task, outcome]), [["c1", "done"]]);
  assert.throws(() => crew.list(), /EISDIR/);
});

test("crashed: the conversation of an agent whose pi was killed is moved, and not before it is gone", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  await crew.start(wanted(r, "report"));
  const place = tasksPlace(r.env, scope.key);
  const folder = new TaskFolder(join(place, "c1"));
  const session = join(r.dir, "one.jsonl");
  writeFileSync(session, "made-up");
  const started = folder.notes().find((note) => note.kind === "started")!;
  folder.note({ ...started, session });
  await next(crew);
  assert.ok(existsSync(session), "it rests, and its pane still shows the conversation");
  process.kill(started.pid, "SIGKILL");
  assert.equal((await next(crew)).agent.state, "gone");
  assert.deepEqual([existsSync(session), readdirSync(join(place, "agent-conversations"))], [false, ["one.jsonl"]]);
});

test("prune: files of agents that are gone for long are removed", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  const place = join(r.dir, ".local/state/dogr-pi-commander");
  await crew.start(wanted(r, "report"));
  await crew.start({ ...wanted(r, "report", "planner") });
  await crew.end("c1");
  const [key] = readdirSync(place);
  const at = (id: string) => join(place, key!, id);
  for (const id of ["c1", "p1"]) {
    const file = join(at(id), "task.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), since: 1 }));
  }
  crew.prune();
  assert.deepEqual(readdirSync(join(place, key!)), ["c1", "p1"], "it rested a moment ago, however long ago it began");
  // The time of its last rest counts, and the beginning only for one that never rested.
  const notes = join(at("c1"), "notes.jsonl");
  const kept = readFileSync(notes, "utf8");
  writeFileSync(notes, kept.replace(/("kind":"rest".*"at":)\d+/, "$11"));
  crew.prune();
  assert.deepEqual(readdirSync(join(place, key!)), ["p1"], "one that is still open stays");
  await crew.start(wanted(r, "work"));
  await crew.end("c1");
  const file = join(at("c1"), "task.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), since: 1 }));
  crew.prune();
  assert.deepEqual(readdirSync(join(place, key!)), ["p1"]);
});

test("broken start: the error shows the screen, and nothing is left", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await assert.rejects(crew.start({ ...wanted(r, "x"), models: [{ model: "made-up/broken" }] }), /did not start[^]*No API key found/);
  assert.deepEqual([crew.list(), crew.news(30)], [[], []]);
});

test("broken start: one that dies while it starts is told by `start` alone, not by the watch too", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  const told: unknown[] = [];
  const watch = setInterval(() => told.push(...crew.news(30)), 10);
  t.after(() => clearInterval(watch));
  await assert.rejects(crew.start({ ...wanted(r, "x"), models: [{ model: "made-up/early" }] }), /did not start/);
  clearInterval(watch);
  assert.deepEqual(told, []);
});

test("news: told once, for a report, for silence and for a crash", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "report"));
  const first = await next(crew);
  assert.deepEqual([first.agent.state, first.outcome], ["report", "done"]);
  assert.deepEqual(crew.news(30), []);
  await crew.send("c1", "silent");
  assert.equal(crew.list()[0]!.state, "working");
  const second = await next(crew);
  assert.deepEqual([second.agent.state, second.outcome], ["silent", undefined]);
  // A commander that was started again finds the agent and what is new, not what was already told.
  const again = (await crewOf(r)).crew;
  assert.deepEqual([again.news(30), again.list().map((agent) => agent.state)], [[], ["silent"]]);
  await again.send("c1", "crash");
  const third = await next(again);
  assert.equal(third.agent.state, "gone");
  assert.deepEqual([again.news(30), again.list()], [[], []]);
  await assert.rejects(again.send("c1", "x"), /gone/);
});

test("closed: an agent whose work was over and told leaves nothing to do, and every other one is told as before", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const task = (id: string) => new TaskFolder(join(tasksPlace(r.env, scope.key), id));
  const limits = { agents: 30, rounds: 3, minutes: 30 };
  /** Keeps the times of two steps apart, which decide what came after what. */
  const later = () => new Promise((done) => setTimeout(done, 5));
  /** Has an agent hand in a report, and the commander hear of it. */
  const reports = async (id: string, outcome: Report["outcome"]) => {
    await later();
    task(id).note({ kind: "report", report: { outcome, summary: "made up" }, at: Date.now() });
    task(id).note({ kind: "rest", why: "report", at: Date.now() });
    await later();
    crew.news(30);
  };
  const begin = async (role: Role, more: object = {}) => {
    const { task: id } = await crew.start({ ...wanted(r, "work", role), limits, ...more });
    await until(() => task(id).notes().some((note) => note.kind === "busy"));
    return id;
  };
  /** Gives an agent more to do. */
  const goOn = async (id: string) => {
    const runs = task(id).notes().filter((note) => note.kind === "busy").length;
    await crew.send(id, "work");
    await until(() => task(id).notes().filter((note) => note.kind === "busy").length > runs);
  };
  /** Closes the pane of an agent and returns what is told. */
  const closes = (id: string) => {
    task(id).note({ kind: "ended" });
    const [news, ...more] = crew.news(30);
    assert.deepEqual([news?.agent.task, news?.agent.state, more], [id, "gone", []]);
    return news!.finished === true;
  };

  const planner = await begin("planner");
  await reports(planner, "done");
  assert.equal(closes(planner), true);
  // Its report comes together with the end, so nobody heard of it yet.
  const quick = await begin("planner");
  task(quick).note({ kind: "report", report: { outcome: "done", summary: "made up" }, at: Date.now() });
  task(quick).note({ kind: "rest", why: "report", at: Date.now() });
  assert.equal(closes(quick), false);
  for (const outcome of ["question", "failed"] as const) {
    const id = await begin("planner");
    await reports(id, outcome);
    assert.equal(closes(id), false, outcome);
  }
  assert.equal(closes(await begin("planner")), false, "it was working");
  const asks = await begin("planner");
  task(asks).note({ kind: "ask", question: { id: 1, tool: "bash", what: "made up", reason: "made up" }, at: 1 });
  crew.news(30);
  assert.equal(closes(asks), false, "a call waited for an answer");
  const users = await begin("planner");
  await reports(users, "done");
  task(users).note({ kind: "user" });
  task(users).note({ kind: "busy", by: "user" });
  assert.equal(closes(users), false, "the user let it work");
  for (const why of ["silent", "stopped", "error", "unreported"] as const) {
    const id = await begin("planner");
    task(id).note({ kind: "rest", why, at: Date.now() });
    crew.news(30);
    assert.equal(closes(id), false, why);
  }

  // A coder whose change waits for a decision, and one whose change was checked.
  const undecided = await begin("coder");
  await reports(undecided, "done");
  assert.equal(closes(undecided), false);
  const checked = await begin("coder");
  await reports(checked, "done");
  const checks = await begin("debugger", { checks: checked });
  await reports(checks, "done");
  assert.deepEqual([closes(checks), closes(checked)], [true, true]);

  // What a debugger found is left to do until it was mended and somebody decided about a second check.
  const made = await begin("coder");
  await reports(made, "done");
  const finds: string[] = [];
  for (let i = 0; i < 2; i++) {
    finds.push(await begin("debugger", { checks: made }));
    await reports(finds[i]!, "rejected");
  }
  assert.equal(closes(finds[0]!), false);
  await goOn(made);
  await reports(made, "done");
  crew.skip(made);
  assert.deepEqual([closes(finds[1]!), closes(made)], [true, true]);
  const broken = await begin("coder");
  await reports(broken, "done");
  await reports(await begin("debugger", { checks: broken }), "rejected");
  assert.equal(closes(broken), false, "nobody mended it");

  // A passed check in another thread does not clear an unmended rejection in the first thread.
  const reused = await begin("coder", { thread: "t1" });
  await reports(reused, "done");
  const first = await begin("debugger", { checks: reused, thread: "t1" });
  await reports(first, "rejected");
  const runs = task(reused).notes().filter((note) => note.kind === "busy").length;
  await crew.send(reused, "work", { thread: "t2" });
  await until(() => task(reused).notes().filter((note) => note.kind === "busy").length > runs);
  await reports(reused, "done");
  const second = await begin("debugger", { checks: reused, thread: "t2" });
  await reports(second, "done");
  assert.equal(crew.finder(reused, "t1")?.agent.task, first);
  assert.equal(closes(first), false, "its finding in t1 still stands");
  assert.equal(closes(second), true, "it found nothing");

  // A repair and a decision in another thread leave the finding as well, and so does a pass by the same debugger there.
  const moveOn = async (id: string, thread: string) => {
    const before = task(id).notes().filter((note) => note.kind === "busy").length;
    await crew.send(id, "work", { thread });
    await until(() => task(id).notes().filter((note) => note.kind === "busy").length > before);
    await reports(id, "done");
  };
  const moved = await begin("coder", { thread: "t1" });
  await reports(moved, "done");
  const both = [await begin("debugger", { checks: moved, thread: "t1" })];
  await reports(both[0]!, "rejected");
  both.push(await begin("debugger", { checks: moved, thread: "t1" }));
  await reports(both[1]!, "rejected");
  await moveOn(moved, "t2");
  crew.skip(moved);
  assert.equal(closes(both[0]!), false, "mended in t2 only");
  await moveOn(moved, "t1");
  crew.skip(moved);
  await moveOn(moved, "t2");
  assert.equal(closes(both[1]!), true, "mended and decided in t1; what waits in t2 is another matter");
  const turns = await begin("coder", { thread: "t1" });
  await reports(turns, "done");
  const same = await begin("debugger", { checks: turns, thread: "t1" });
  await reports(same, "rejected");
  await moveOn(turns, "t2");
  await moveOn(same, "t2");
  assert.equal(closes(same), false, "it passed t2 and not t1");
});

test("finished: only who rests, was heard, and has nothing left to do; closing one of them is no news", async (t) => {
  const r = crewRig(t);
  const { crew, ended, limits, task, hear, begin, reports, names } = await endings(r);
  const on = { thread: "t1" };
  const coder = await reports("coder", "done", on);
  assert.deepEqual(names(), [], "its change waits for a decision");
  const checker = await reports("debugger", "done", { ...on, checks: coder });
  const planner = await reports("planner", "done", on);
  await reports("planner", "question", on);
  await reports("planner", "failed", on);
  await begin("planner", on);
  const typed = await reports("planner", "done", on);
  task(typed).note({ kind: "user" });
  hear();
  const unheard = await begin("planner", on);
  task(unheard).note({ kind: "report", report: { outcome: "done", summary: "made up" }, at: Date.now() });
  task(unheard).note({ kind: "rest", why: "report", at: Date.now() });
  assert.ok(!names().includes(unheard));
  const [news] = crew.news(30);
  assert.ok(!names().includes(unheard), "the news is on its way");
  crew.delivered(news!);
  ended.add("t1");
  assert.deepEqual(names(), [coder, checker, planner, unheard]);

  // One that the user brought back stays until it worked again.
  converse(r, task(planner));
  await crew.end(planner);
  await crew.bringBack(planner, { models: [{ model: "made-up/fake" }], limits });
  hear();
  assert.deepEqual(names(), [coder, checker, unheard]);

  for (const id of names()) {
    task(id).note({ kind: "ended" });
    assert.deepEqual(hear().map(({ agent, finished }) => [agent.task, finished]), [[id, true]]);
  }
  assert.deepEqual(names(), []);
});

test("finished: a debugger whose finding nobody goes on with once its goal is over, and not while something waits for it", async (t) => {
  const r = crewRig(t);
  const { crew, ended, task, hear, begin, reports, again, says, names } = await endings(r);
  const on = { thread: "t1" };
  /** Starts a coder whose work is rejected. */
  const rejected = async () => {
    const coder = await reports("coder", "done", on);
    return [coder, await reports("debugger", "rejected", { ...on, checks: coder })] as const;
  };
  const [, left] = await rejected();
  const [repaired, looks] = await rejected();
  await again(repaired, "done");
  const [tried, waits] = await rejected();
  await again(tried, "failed");
  const [skipped, found] = await rejected();
  await again(skipped, "done");
  crew.skip(skipped);
  // A finding for a goal that goes on.
  const other = await reports("coder", "done", { thread: "t2" });
  const open = await reports("debugger", "rejected", { thread: "t2", checks: other });
  const plan = await reports("planner", "done", on);
  const reader = await reports("debugger", "rejected", { ...on, checks: plan });
  const [working, next] = await rejected();
  const begun = task(working).notes().length;
  await crew.send(working, "work", on);
  await until(() => task(working).notes().slice(begun).some((note) => note.kind === "busy"));
  hear();
  assert.ok(![left, looks, waits, next, open, reader].some((id) => names().includes(id)), "while the goal goes on each finding stands");
  ended.add("t1");
  assert.deepEqual(names(), [left, skipped, found, reader]);
  // A repair waits for a second look, or is under way; once that is settled, they are done as well.
  crew.skip(repaired);
  assert.ok(names().includes(looks));
  await says(working, "failed");
  hear();
  assert.ok(!names().includes(working));
  assert.ok(!names().includes(open));

  // The user closes one: it is no news either.
  task(left).note({ kind: "ended" });
  assert.deepEqual(hear().map(({ agent, finished }) => [agent.task, finished]), [[left, true]]);
  task(open).note({ kind: "ended" });
  assert.deepEqual(hear().map(({ agent, finished }) => [agent.task, finished]), [[open, undefined]]);
  // A coder is not done while somebody still checks it, also when the goal is over.
  const late = await reports("coder", "done", on);
  await begin("debugger", { ...on, checks: late });
  assert.ok(!names().includes(late));
});

test("finished: a pass or a repair outside of all threads settles no finding in one", async (t) => {
  const r = crewRig(t);
  const { crew, task, hear, busy, says, reports } = await endings(r);
  const on = { thread: "t1" };
  const passes = async (id: string) => {
    await busy(id, () => crew.send(id, "work"));
    await says(id, "done");
  };
  const coder = await reports("coder", "done", on);
  const finder = await reports("debugger", "rejected", { ...on, checks: coder });
  await passes(finder);
  // Without git each end of the coder is a change, so the check of this one is left out.
  await passes(coder);
  crew.skip(coder);
  task(finder).note({ kind: "ended" });
  assert.deepEqual(hear().map(({ agent, finished }) => [agent.task, finished]), [[finder, undefined]]);
});

test("finished: a debugger with a test that nobody passed, and the one that rejected it, stay until that is settled", async (t) => {
  const r = crewRig(t);
  const { folder } = repository(r.dir);
  const { crew, ended, task, hear, begin, says, reports, names } = await endings(r);
  ended.add("t1");
  const on = { thread: "t1", folder, git: { commit: "abc", changed: 0 } };
  const first = await begin("debugger", on);
  const before = snapshot(folder)!.tree!;
  writeFileSync(join(folder, "test.txt"), "made up\n");
  const after = snapshot(folder)!.tree!;
  task(first).note({ kind: "before", tree: before, at: Date.now() });
  task(first).note({ kind: "after", tree: after, files: ["test.txt"], at: Date.now() });
  await says(first, "done");
  const second = await reports("debugger", "rejected", { ...on, checks: first });
  assert.equal(task(second).task().reviewer, true);
  hear();
  assert.deepEqual(names(), []);
  crew.accept(crew.unchecked(folder));
  assert.deepEqual(names(), [first, second]);
});

test("closed lately: the last ones that can come back, by when they were closed", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const task = (id: string) => new TaskFolder(join(tasksPlace(r.env, scope.key), id));
  const names = () => crew.closedLately().map((agent) => agent.task);
  for (let at = 1; at <= 7; at++) {
    await crew.start({ ...wanted(r, "report", "planner"), limits: { agents: 9, rounds: 3, minutes: 30 } });
    // The stand-in keeps no conversation: without one it cannot come back.
    if (at !== 7) converse(r, task(`p${at}`));
    // It rested for days before it was closed.
    task(`p${at}`).note({ kind: "rest", why: "report", at: Date.now() - 5 * 24 * 60 * 60_000 });
  }
  assert.deepEqual(names(), []);
  for (const at of [7, 1, 2, 3, 4, 5, 6]) {
    await crew.end(`p${at}`);
    await new Promise((done) => setTimeout(done, 5));
  }
  assert.deepEqual(names(), ["p6", "p5", "p4", "p3", "p2"]);
  task("p6").markSeen({ ...task("p6").seen(), goneAt: Date.now() - 3 * 24 * 60 * 60_000 });
  assert.deepEqual(names(), ["p5", "p4", "p3", "p2", "p1"]);
});

test("untold: news is found again until it reached the model, also of an agent that is closed or gone by now", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  await crew.start(wanted(r, "report"));
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c1"));
  /** What a commander that was started again finds. */
  const again = async () => {
    const { crew } = await crewOf(r);
    crew.takeBack();
    const found = crew.news(30);
    return { crew, found, news: found.map(({ agent, outcome }) => [agent.task, agent.state, outcome]) };
  };
  await next(crew);
  assert.deepEqual(crew.news(30), []);
  assert.deepEqual(folder.seen().untold?.gone, false);
  assert.deepEqual((await again()).news, [["c1", "report", "done"]]);
  const later = await again();
  assert.deepEqual(later.news, [["c1", "report", "done"]], "until somebody says that it arrived");
  later.crew.delivered(later.found[0]!);
  assert.equal(folder.seen().untold, undefined);
  assert.deepEqual((await again()).news, []);

  // The first of two arrived and the second did not.
  const { crew: last } = await again();
  await last.send("c1", "report");
  const first = await next(last);
  assert.equal(first.outcome, "done");
  const between = folder.notes().length;
  await last.send("c1", "silent");
  const second = await next(last);
  assert.equal(second.agent.state, "silent");
  last.delivered(first);
  last.delivered(first);
  assert.equal(folder.seen().untold?.notes, between);
  // The commander closes it, and the model still has not heard of it.
  await last.end("c1");
  const closed = await again();
  assert.deepEqual(closed.news.map(([task, state]) => [task, state]), [["c1", "gone"]]);
  closed.crew.delivered(closed.found[0]!);
  assert.deepEqual([(await again()).news, folder.seen().gone], [[], true]);
  closed.crew.delivered({ agent: { ...first.agent, task: "made-up" } });
});

test("untold: news that overtook older news of the same agent does not count for it", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  await crew.start(wanted(r, "report"));
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c1"));
  const first = await next(crew);
  const from = folder.seen().untold;
  await crew.send("c1", "silent");
  const second = await next(crew);
  crew.delivered(second);
  assert.deepEqual([folder.seen().untold, from !== undefined], [from, true]);
  crew.delivered(first);
  assert.equal(folder.seen().untold, undefined);
});

test("report: the claim, the refusals of this round, and whether the user typed", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "refused report user"));
  await until(() => crew.report("c1").agent.userTyped);
  const { report, refused, agent } = crew.report("c1");
  assert.deepEqual([report?.outcome, refused, agent.state], ["done", [{ tool: "write", reason: "outside" }], "report"]);
  await crew.send("c1", "report");
  await until(() => !crew.report("c1").agent.userTyped && crew.list()[0]!.state === "report");
  assert.deepEqual(crew.report("c1").refused, []);
  assert.throws(() => crew.report("c9"), /no task c9/);
});

test("stop: an interrupted agent stays; one that does not close itself is ended", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  await crew.start(wanted(r, "stubborn"));
  crew.interrupt("c1");
  await until(() => crew.list()[0]!.state === "stopped");
  writeFileSync(join(r.dir, "screen-t20"), "a line  \n\n  another\n");
  assert.equal(await crew.read("c1"), "a line\n  another");
  await crew.end("c1");
  assert.deepEqual(crew.list(), []);
  await until(async () => !(await scope.terminalExists("t20")));
});

test("end: closing an agent is no news, although somebody looks while it closes", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "report"));
  await next(crew);
  const told: unknown[] = [];
  const timer = setInterval(() => told.push(...crew.news(30)), 5);
  t.after(() => clearInterval(timer));
  await crew.end("c1");
  assert.deepEqual([told, crew.news(30), crew.list()], [[], [], []]);
});

test("start: a backend that cannot open a terminal leaves no task behind", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await assert.rejects(crew.start({ ...wanted(r, "x"), models: [{ model: "made-up/norun" }] }), /no terminal/);
  assert.deepEqual([crew.list(), crew.news(0)], [[], []]);
  assert.equal((await crew.start(wanted(r, "work"))).state, "working", "the folder is free");
});

test("news: a report is not lost when the user types into the pane right after it", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "report typed-after"));
  await until(() => crew.report("c1").agent.state === "working");
  const news = crew.news(0);
  assert.deepEqual(news.map((each) => [each.agent.state, each.outcome, each.late]), [["report", "done", undefined]]);
  // The run of the user is not late, however long it takes, and is told no second time.
  assert.deepEqual(crew.news(0), []);
});

test("user: an interrupt does not wipe out that the user typed", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "report user"));
  await until(() => crew.report("c1").agent.userTyped);
  crew.interrupt("c1");
  await until(() => crew.list()[0]!.state === "stopped");
  assert.equal(crew.report("c1").agent.userTyped, true);
});

test("report: one of an earlier instruction is marked as such", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "report"));
  await next(crew);
  assert.equal(crew.report("c1").earlier, undefined);
  await crew.send("c1", "silent");
  await next(crew);
  assert.deepEqual([crew.report("c1").report?.outcome, crew.report("c1").earlier], ["done", true]);
});

test("rounds: an agent that stops without a report counts as failed", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "silent"));
  await next(crew);
  assert.equal(crew.failedRounds(0).all, 1);
});

test("review: a debugger's change waits for a second one, and a coder is told to leave the checks alone", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const { folder } = repository(r.dir);
  const task = (id: string) => new TaskFolder(join(tasksPlace(r.env, scope.key), id));
  const git = { changed: 0 };
  /** Does what the worker extension would note about one run that changed files. */
  const ran = (id: string, change: () => void, outcome: "done" | "rejected") => {
    const before = snapshot(folder)!.tree!;
    task(id).note({ kind: "before", tree: before, at: Date.now() });
    change();
    const after = snapshot(folder)!.tree!;
    task(id).note({ kind: "report", report: { outcome, summary: "made up" }, at: Date.now() });
    task(id).note({ kind: "after", tree: after, files: changedFiles(folder, before, after)!, at: Date.now() });
    task(id).note({ kind: "rest", why: "report", at: Date.now() });
    return { before, after };
  };
  const taken = (id: string) => until(() => task(id).notes().some((note) => note.kind === "busy"));

  await crew.start({ ...wanted(r, "work", "debugger"), folder, git });
  await taken("d1");
  const { before, after } = ran("d1", () => writeFileSync(join(folder, "a.test.txt"), "a check\n"), "rejected");
  assert.deepEqual(crew.unchecked(folder).map((change) => [change.task, change.files]), [["d1", ["a.test.txt"]]]);
  assert.equal((await next(crew)).unchecked, true);
  assert.deepEqual(crew.report("d1").unchecked?.map((change) => change.files), [["a.test.txt"]]);

  const second = await crew.start({ ...wanted(r, "work", "debugger"), folder, git, checks: "d1" });
  assert.deepEqual([second.task, second.reviewer], ["d2", true]);
  assert.deepEqual([task("d2").task().readOnly, task("d2").task().reviewer], [true, true]);
  const [order] = task("d2").orders();
  assert.ok(order!.text!.includes(`git diff ${before} ${after}`));
  assert.deepEqual(order!.reviews, [after]);
  const run = readFileSync(join(r.dir, "calls.jsonl"), "utf8").split("\n").findLast((line) => line.includes("dogr.task=d2"))!;
  assert.ok(run.includes("reviewer.md") && !run.includes("debugger.md") && run.includes('"read,bash,grep,find,ls,report"'));
  await taken("d2");
  ran("d2", () => {}, "done");
  assert.deepEqual(crew.unchecked(folder), []);
  // The yes of a reviewer is about the check, not about the work: the failure of the debugger stays.
  assert.equal(crew.failedRounds(0).all, 1);

  await crew.start({ ...wanted(r, "work"), folder, git });
  const told = task("c1").orders()[0]!.text!;
  assert.match(told, /checks in these files[^]*"a\.test\.txt"[^]*without changing or removing them/);
  await until(() => crew.list().find((agent) => agent.task === "c1")?.state !== undefined);
  await taken("c1");
  ran("c1", () => writeFileSync(join(folder, "a.test.txt"), "weakened\n"), "done");
  assert.deepEqual(crew.report("c1").touched, ["a.test.txt"]);

  // A reviewer that writes passes nothing, and its own change waits as well.
  await crew.send("d1", "work");
  await until(() => task("d1").notes().filter((note) => note.kind === "busy").length === 2);
  ran("d1", () => writeFileSync(join(folder, "b.test.txt"), "another\n"), "rejected");
  await crew.send("d2", "work");
  await until(() => task("d2").notes().filter((note) => note.kind === "busy").length === 2);
  ran("d2", () => writeFileSync(join(folder, "a.txt"), "changed by the reviewer\n"), "done");
  assert.equal(crew.report("d2").discarded, true);
  assert.deepEqual(crew.unchecked(folder).map((change) => change.task), ["d1", "d2"]);
  crew.accept(crew.unchecked(folder));
  assert.deepEqual(crew.unchecked(folder), []);
});

test("files: a process id that another process has meanwhile is not the agent", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "work"));
  const place = join(r.dir, ".local/state/dogr-pi-commander");
  const folder = new TaskFolder(join(place, readdirSync(place)[0]!, "c1"));
  // This test's own process started after the note says, so it cannot be the one that wrote it.
  folder.note({ kind: "started", pid: process.pid, at: Date.now() - 24 * 60 * 60_000 });
  assert.equal(crew.list()[0]!.state, "gone");
  folder.note({ kind: "started", pid: process.pid, at: Date.now() });
  assert.equal(crew.list()[0]!.state, "working");
  // A note of an older version has no time: the id alone decides then.
  folder.note({ kind: "started", pid: process.pid });
  assert.equal(crew.list()[0]!.state, "working");
});

test("files: a broken task does not take the others with it", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "report"));
  await next(crew);
  const place = join(r.dir, ".local/state/dogr-pi-commander");
  const [key] = readdirSync(place);
  mkdirSync(join(place, key!, "c9"));
  writeFileSync(join(place, key!, "c9", "task.json"), "{ half");
  writeFileSync(join(place, key!, "c1", "seen.json"), "");
  assert.deepEqual(crew.list().map((agent) => agent.task), ["c1"]);
});

test("decide: a coder's change waits until a check is left out or a debugger is asked, and a further change waits again", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const { folder } = repository(r.dir);
  const task = (id: string) => new TaskFolder(join(tasksPlace(r.env, scope.key), id));
  /** Keeps the times of two steps apart, which decide what came after what. */
  const later = () => new Promise((done) => setTimeout(done, 5));
  /** Does what the worker extension would note about one run of the coder that added a file of two lines. */
  const ran = async (file: string) => {
    await later();
    const before = snapshot(folder)!.tree!;
    task("c1").note({ kind: "before", tree: before, at: Date.now() });
    writeFileSync(join(folder, file), "one\ntwo\n");
    const after = snapshot(folder)!.tree!;
    const seen = { files: changedFiles(folder, before, after)!, lines: changedLines(folder, before, after)! };
    task("c1").note({ kind: "after", tree: after, ...seen, at: Date.now() });
    task("c1").note({ kind: "rest", why: "report", at: Date.now() });
    await later();
  };
  const waiting = () => crew.undecided("c1")?.files;

  await crew.start({ ...wanted(r, "work"), folder });
  await until(() => task("c1").notes().some((note) => note.kind === "busy"));
  await ran("a.ts");
  assert.deepEqual((await next(crew)).undecided, { task: "c1", files: ["a.ts"], added: 2, removed: 0 });
  assert.deepEqual(crew.report("c1").undecided?.files, ["a.ts"]);
  assert.deepEqual(crew.skip("c1").files, ["a.ts"]);
  assert.equal(waiting(), undefined);
  assert.throws(() => crew.skip("c1"), /Nothing to decide/);

  await ran("b.ts");
  assert.deepEqual(waiting(), ["b.ts"]);
  await crew.start({ ...wanted(r, "work", "debugger"), folder, checks: "c1" });
  assert.equal(waiting(), undefined, "a debugger was asked");
  assert.equal(crew.undecided("d1"), undefined, "only a coder's change waits");

  // One that is gone without a report did not look, so the change waits again.
  await crew.end("d1");
  assert.deepEqual(waiting(), ["b.ts"]);
  await crew.start({ ...wanted(r, "report", "debugger"), folder, checks: "c1" });
  await until(() => crew.report("d2").report);
  await crew.end("d2");
  assert.equal(waiting(), undefined, "a report counts although its agent is gone");
  await ran("c.ts");
  assert.deepEqual(waiting(), ["c.ts"]);
  assert.equal(crew.undecided("c1")!.rejectedBy, undefined);

  // The repair of what a debugger found is told as such, and what comes after a decision is not.
  await later();
  task("d2").note({ kind: "report", report: { outcome: "rejected", summary: "made up" }, at: Date.now() });
  await ran("d.ts");
  assert.equal(crew.undecided("c1")!.rejectedBy, "d2");
  crew.skip("c1");
  await ran("e.ts");
  assert.deepEqual([waiting(), crew.undecided("c1")!.rejectedBy], [["e.ts"], undefined]);
});

test("decide: a debugger that checked earlier work of the coder and is still open is named for what is new", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const task = (id: string) => new TaskFolder(join(tasksPlace(r.env, scope.key), id));
  const later = () => new Promise((done) => setTimeout(done, 5));
  const reports = async (id: string, outcome: Report["outcome"]) => {
    await later();
    task(id).note({ kind: "report", report: { outcome, summary: "made up" }, at: Date.now() });
    task(id).note({ kind: "rest", why: "report", at: Date.now() });
    await later();
  };
  const begin = async (role: Role, more: object = {}) => {
    const { task: id } = await crew.start({ ...wanted(r, "work", role), limits: { agents: 9, rounds: 3, minutes: 30 }, ...more });
    await until(() => task(id).notes().some((note) => note.kind === "busy"));
  };
  await begin("coder");
  await reports("c1", "done");
  assert.equal(crew.undecided("c1")!.checkedBy, undefined, "nobody checked it yet");
  await begin("debugger", { checks: "c1" });
  await reports("d1", "done");
  assert.equal(crew.undecided("c1"), undefined);
  await reports("c1", "done");
  assert.deepEqual([crew.undecided("c1")!.checkedBy, crew.undecided("c1")!.rejectedBy], ["d1", undefined]);
  // One that could not check anything knows nothing of the work.
  await begin("debugger", { checks: "c1" });
  await reports("d2", "failed");
  await reports("c1", "done");
  assert.equal(crew.undecided("c1")!.checkedBy, "d1");
  await crew.end("d1");
  assert.equal(crew.undecided("c1")!.checkedBy, undefined, "it is closed");

  // A debugger that only checked an earlier thread of a reused coder is not named for a new thread.
  await begin("coder", { thread: "t1" });
  await reports("c2", "done");
  await begin("debugger", { checks: "c2", thread: "t1" });
  await reports("d3", "done");
  const runs = task("c2").notes().filter((note) => note.kind === "busy").length;
  await crew.send("c2", "work", { thread: "t2" });
  await until(() => task("c2").notes().filter((note) => note.kind === "busy").length > runs);
  await reports("c2", "done");
  assert.equal(crew.undecided("c2")!.checkedBy, undefined, "d3 checked t1, not t2");

  // A rejection goes by thread as well: it is not about work in another one, and a pass there does not hide it.
  const goOn = async (id: string, thread: string, outcome: Report["outcome"]) => {
    const before = task(id).notes().filter((note) => note.kind === "busy").length;
    await crew.send(id, "work", { thread });
    await until(() => task(id).notes().filter((note) => note.kind === "busy").length > before);
    await reports(id, outcome);
  };
  await begin("coder", { thread: "t1" });
  await reports("c3", "done");
  await begin("debugger", { checks: "c3", thread: "t1" });
  await reports("d4", "rejected");
  await goOn("c3", "t2", "done");
  assert.deepEqual([crew.undecided("c3")!.rejectedBy, crew.undecided("c3")!.checkedBy], [undefined, undefined]);
  await begin("debugger", { checks: "c3", thread: "t2" });
  await reports("d5", "done");
  await goOn("c3", "t1", "done");
  assert.deepEqual([crew.undecided("c3")!.rejectedBy, crew.undecided("c3")!.checkedBy], ["d4", undefined]);
});

test("decide: a debugger at rest counts only for the work it was asked about and reported on", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const task = (id: string) => new TaskFolder(join(tasksPlace(r.env, scope.key), id));
  const later = () => new Promise((done) => setTimeout(done, 5));
  const busy = (id: string) => task(id).notes().filter((note) => note.kind === "busy").length;
  const reports = (id: string, outcome: Report["outcome"]) => {
    task(id).note({ kind: "report", report: { outcome, summary: "made up" }, at: Date.now() });
    task(id).note({ kind: "rest", why: "report", at: Date.now() });
  };
  /** Has the coder change a file, as the worker extension notes it. */
  const changes = async (file: string) => {
    await later();
    task("c1").note({ kind: "before", tree: `before ${file}`, at: Date.now() });
    task("c1").note({ kind: "after", tree: `after ${file}`, files: [file], lines: [1, 0], at: Date.now() });
    reports("c1", "done");
    await later();
  };
  const waiting = () => crew.undecided("c1")?.files;
  await crew.start({ ...wanted(r, "work"), thread: "t1" });
  await until(() => busy("c1"));
  await changes("a.ts");
  await crew.start({ ...wanted(r, "work", "debugger"), checks: "c1", thread: "t1" });
  await until(() => busy("d1"));
  // One that waits for an answer, or goes on with another model, is still at it.
  task("d1").note({ kind: "ask", question: { id: 1 } as any, at: Date.now() });
  task("d1").note({ kind: "model", model: "b", after: "a" } as any);
  assert.equal(waiting(), undefined, "it only pauses");
  task("d1").note({ kind: "rest", why: "stopped", at: Date.now() });
  assert.notEqual(crew.report("d1").agent.state, "gone");
  assert.deepEqual(waiting(), ["a.ts"], "it is open, and nobody looked");

  // What it says later is about what was there when it was asked.
  await changes("b.ts");
  reports("d1", "done");
  assert.deepEqual(waiting(), ["b.ts"]);
  await crew.end("d1");
  assert.deepEqual(waiting(), ["b.ts"]);

  // The work of another thread is named, seen from the thread of the coder or from that of a check.
  await crew.send("c1", "work", { thread: "t2" });
  await until(() => busy("c1") === 2);
  await changes("c.ts");
  assert.deepEqual(crew.undecided("c1")!.elsewhere, [{ thread: "t1", files: ["b.ts"] }]);
  assert.deepEqual(crew.undecided("c1", {})!.elsewhere, [{ thread: "t1", files: ["b.ts"] }, { thread: "t2", files: ["c.ts"] }]);
  assert.deepEqual(crew.skip("c1").elsewhere, [{ thread: "t1", files: ["b.ts"] }]);
  await changes("d.ts");
  assert.equal(crew.undecided("c1")!.elsewhere, undefined, "that was decided");
});

test("decide: a debugger at work in another thread counts for what it reported on, and not for a check that was cut off", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const task = (id: string) => new TaskFolder(join(tasksPlace(r.env, scope.key), id));
  const later = () => new Promise((done) => setTimeout(done, 5));
  const busy = (id: string) => task(id).notes().filter((note) => note.kind === "busy").length;
  const reports = async (id: string) => {
    await later();
    task(id).note({ kind: "report", report: { outcome: "done", summary: "made up" }, at: Date.now() });
    task(id).note({ kind: "rest", why: "report", at: Date.now() });
    await later();
  };
  /** Sends the debugger on and waits until it works. */
  const goes = async (thread: string) => {
    const before = busy("d1");
    await crew.send("d1", "work", { thread });
    await until(() => busy("d1") > before);
    assert.equal(crew.report("d1").agent.state, "working");
  };
  await crew.start({ ...wanted(r, "work"), thread: "t1" });
  await until(() => busy("c1"));
  await reports("c1");
  await crew.start({ ...wanted(r, "work", "debugger"), checks: "c1", thread: "t1" });
  await until(() => busy("d1"));
  await reports("d1");
  await goes("t2");
  assert.equal(crew.undecided("c1"), undefined, "it reported on that before it went to t2");

  // A check that was interrupted, and one whose pi crashed in the middle of it.
  for (const cut of ["rest", "reopened"]) {
    await reports("d1");
    await reports("c1");
    assert.ok(crew.undecided("c1"));
    await goes("t1");
    assert.equal(crew.undecided("c1"), undefined, "it is at it");
    const d1 = task("d1");
    if (cut === "rest") d1.note({ kind: "rest", why: "stopped", at: Date.now() });
    else {
      const started = d1.notes().findLast((note) => note.kind === "started")!;
      d1.note({ kind: "reopened", orders: d1.orders().length, at: Date.now() });
      d1.note(started);
    }
    await later();
    await goes("t2");
    assert.ok(crew.undecided("c1"), `nobody looked: ${cut}`);
  }
});

/** Gives an agent of the stand-in a conversation, as the real worker extension notes it. */
function converse(r: Rig, folder: TaskFolder): string {
  const session = join(r.dir, "pi-sessions", "one.jsonl");
  mkdirSync(join(r.dir, "pi-sessions"), { recursive: true });
  writeFileSync(session, "made-up");
  folder.note({ ...folder.notes().find((note) => note.kind === "started")!, session });
  return session;
}

test("reopen: the same task goes on with its own conversation, and old orders are void", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const limits = { agents: 1, rounds: 3, minutes: 30 };
  const again = { instruction: "report again", models: [{ model: "made-up/fake" }], limits };
  await crew.start(wanted(r, "work"));
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c1"));
  const session = converse(r, folder);
  assert.throws(() => crew.canReopen("c1", limits), /still open/);
  await crew.end("c1");
  assert.ok(!existsSync(session), "it was kept elsewhere");
  // An order nobody took: it must not close the agent that comes back.
  folder.order({ kind: "end" });
  assert.equal(crew.canReopen("c1", limits), "commander");

  const agent = await crew.reopen("c1", again);
  assert.deepEqual([agent.task, agent.terminal], ["c1", "t21"]);
  assert.ok(existsSync(session), "it is back where the conversation panels look");
  const run = readFileSync(join(r.dir, "calls.jsonl"), "utf8").split("\n").findLast((line) => line.includes('"run"'))!;
  const { args } = JSON.parse(run);
  assert.equal(args[args.indexOf("--session") + 1], session);
  assert.equal((await next(crew)).outcome, "done");
  assert.match(folder.orders().at(-1)!.text!, /^You were closed[^]*report again$/);
  assert.equal(crew.list()[0]!.state, "report");
  assert.throws(() => crew.canReopen("c1", limits), /still open/);

  // Closed by somebody else, and then a crash.
  process.kill(folder.notes().findLast((note) => note.kind === "started")!.pid, "SIGKILL");
  assert.equal((await next(crew)).agent.state, "gone");
  assert.equal(crew.canReopen("c1", limits), "nobody");
  folder.note({ kind: "ended" });
  assert.equal(crew.canReopen("c1", limits), "user");
});

test("reopen: refused without a conversation, over a limit and beside a writer; a failed one is gone as before", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const limits = { agents: 3, rounds: 3, minutes: 30 };
  await crew.start(wanted(r, "report"));
  await crew.end("c1");
  assert.throws(() => crew.canReopen("c1", limits), /conversation of c1 is not there/);
  await crew.start(wanted(r, "report"));
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c2"));
  const session = converse(r, folder);
  await crew.end("c2");
  await crew.start(wanted(r, "work"));
  assert.throws(() => crew.canReopen("c2", { ...limits, agents: 1 }), /which is the limit/);
  await assert.rejects(crew.reopen("c2", { instruction: "x", models: [{ model: "made-up/fake" }], limits }), /c3 .* is working in/);
  await crew.end("c3");
  for (const model of ["made-up/broken", "made-up/norun"]) {
    await assert.rejects(crew.reopen("c2", { instruction: "x", models: [{ model }], limits }), /did not start|no terminal/);
    assert.deepEqual([crew.list(), crew.news(30), existsSync(session)], [[], [], false]);
  }
  assert.equal((await crew.reopen("c2", { instruction: "report", models: [{ model: "made-up/fake" }], limits })).task, "c2");
});

test("reopen: a folder that is gone may be missing only for who makes it again, and the agent is told of it", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const limits = { agents: 3, rounds: 3, minutes: 30 };
  const place = join(r.dir, "tree");
  mkdirSync(place);
  await crew.start({ ...wanted(r, "report"), folder: place });
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c1"));
  converse(r, folder);
  await crew.end("c1");
  rmSync(place, { recursive: true });
  assert.throws(() => crew.canReopen("c1", limits), /folder c1 worked in is not there any more/);
  assert.equal(crew.canReopen("c1", limits, { noFolder: true }), "commander");
  const again = { instruction: "report again", models: [{ model: "made-up/fake" }], limits };
  await assert.rejects(crew.reopen("c1", again), /is not there any more/);
  mkdirSync(place);
  await crew.reopen("c1", { ...again, remade: true });
  assert.match(folder.orders().at(-1)!.text!, /^You were closed[^]*made again from its branch[^]*dependencies[^]*report again$/);
});

test("bring back: an agent is there again as it rested, without an instruction, and learns of it with the next one", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const limits = { agents: 1, rounds: 3, minutes: 30 };
  const back = { models: [{ model: "made-up/fake" }], limits };
  await crew.start({ ...wanted(r, "report"), locks: ["release:/made-up"] });
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c1"));
  const session = converse(r, folder);
  await next(crew);
  await assert.rejects(crew.bringBack("c1", back), /c1 is open already/);
  await crew.end("c1");
  const orders = folder.orders();
  // Pressed twice: the second one finds it there.
  const [first, second] = await Promise.allSettled([crew.bringBack("c1", back), crew.bringBack("c1", back)]);
  assert.equal(first.status, "fulfilled");
  assert.match(String((second as PromiseRejectedResult).reason), /c1 is open already/);
  const [agent] = crew.list();
  assert.deepEqual([agent!.task, agent!.state, agent!.outcome], ["c1", "report", "done"]);
  assert.deepEqual([folder.orders(), folder.task().locks, existsSync(session)], [orders, undefined, true]);
  assert.deepEqual([crew.news(30), (await crewOf(r)).crew.news(30)], [[], []]);
  const run = readFileSync(join(r.dir, "calls.jsonl"), "utf8").split("\n").findLast((line) => line.includes('"run"'))!;
  const { args } = JSON.parse(run);
  assert.equal(args[args.indexOf("--session") + 1], session);

  await crew.send("c1", "report more");
  assert.match(folder.orders().at(-1)!.text!, /^You were closed and are open again[^]*\n\nreport more$/);
  assert.equal((await next(crew)).outcome, "done");
  await crew.send("c1", "report once more");
  assert.equal(folder.orders().at(-1)!.text, "report once more", "it is told once");
});

test("bring back: refused in the middle of its work and at the limit, beside a writer it is not, and a failed one is gone without old news", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const limits = { agents: 2, rounds: 3, minutes: 30 };
  const back = { models: [{ model: "made-up/fake" }], limits };
  const folder = (id: string) => new TaskFolder(join(tasksPlace(r.env, scope.key), id));
  await crew.start(wanted(r, "work"));
  converse(r, folder("c1"));
  await crew.end("c1");
  await assert.rejects(crew.bringBack("c1", back), /c1 was closed in the middle of its work/);

  await crew.start(wanted(r, "report"));
  converse(r, folder("c2"));
  await next(crew);
  await crew.end("c2");
  for (const model of ["made-up/broken", "made-up/norun"]) {
    await assert.rejects(crew.bringBack("c2", { models: [{ model }], limits }), /did not start|no terminal/);
    assert.deepEqual([crew.list(), crew.news(30)], [[], []]);
  }
  // A resting agent writes nothing, so it may come back beside one at work.
  await crew.start(wanted(r, "work"));
  await crew.bringBack("c2", back);
  assert.deepEqual(crew.news(30), []);
  await crew.end("c2");
  await crew.start(wanted(r, "report", "planner"));
  await next(crew);
  folder("p1").note({ kind: "user" });
  await assert.rejects(crew.bringBack("c2", back), /which is the limit/);
  assert.deepEqual(crew.list().map(({ task }) => task), ["c3", "p1"]);
  // One that is surely done goes for it.
  await crew.send("p1", "report");
  await next(crew);
  assert.equal((await crew.bringBack("c2", back)).closed, "p1");
});

test("bring back: at the limit one that did not work since is closed after all others", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const limits = { agents: 3, rounds: 3, minutes: 30 };
  const back = { models: [{ model: "made-up/fake" }], limits };
  const start = async (instruction: string) => (await crew.start({ ...wanted(r, instruction, "planner"), limits })).closed;
  for (const id of ["p1", "p2", "p3"]) {
    await start("report");
    converse(r, new TaskFolder(join(tasksPlace(r.env, scope.key), id)));
    await next(crew);
  }
  await crew.end("p1");
  await crew.bringBack("p1", back);
  assert.deepEqual(crew.news(30), [], "the commander knows all of it");
  assert.equal(await start("work"), "p2", "p1 rests longer, but the user wants it there");
  assert.equal((await crew.bringBack("p2", back)).closed, "p3");
  crew.news(30);
  // Once it worked again it is like any other.
  await crew.send("p1", "report");
  await next(crew);
  assert.equal(await start("work"), "p1");
  // When nobody else is left it goes all the same.
  assert.equal(await start("work"), "p2");
});

test("bring back: a change that waits stays in sight when its coder does not come up", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const limits = { agents: 2, rounds: 3, minutes: 30 };
  for (let at = 0; at < 2; at++) {
    await crew.start({ ...wanted(r, "report"), limits });
    await next(crew);
  }
  assert.equal((await crew.start({ ...wanted(r, "work", "debugger"), limits, checks: "c2" })).closed, "c1");
  converse(r, new TaskFolder(join(tasksPlace(r.env, scope.key), "c1")));
  const waiting = () => crew.closedUndecided().map(({ task }) => task);
  assert.deepEqual(waiting(), ["c1"]);
  const more = { limits: { ...limits, agents: 9 } };
  for (const model of ["made-up/broken", "made-up/norun"]) {
    await assert.rejects(crew.bringBack("c1", { ...more, models: [{ model }] }), /did not start|no terminal/);
    assert.deepEqual(waiting(), ["c1"], `brought back with ${model}`);
  }
  await crew.end("d1");
  for (const model of ["made-up/broken", "made-up/norun"]) {
    await assert.rejects(crew.reopen("c1", { ...more, models: [{ model }], instruction: "report" }), /did not start|no terminal/);
    assert.deepEqual(waiting(), ["c1"], `opened again with ${model}`);
  }
  // The instruction that it never took still waits, so it comes back with one.
  await crew.reopen("c1", { ...more, models: [{ model: "made-up/fake" }], instruction: "report" });
  assert.deepEqual(waiting(), [], "its pane shows it again");
});

test("bring back: a folder that was made again is told with the first instruction, also when it was closed in between", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const limits = { agents: 3, rounds: 3, minutes: 30 };
  const back = { models: [{ model: "made-up/fake" }], limits };
  await crew.start(wanted(r, "report"));
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c1"));
  converse(r, folder);
  await next(crew);
  await crew.end("c1");
  await crew.bringBack("c1", { ...back, remade: true });
  await crew.end("c1");
  await crew.reopen("c1", { ...back, instruction: "report" });
  assert.match(folder.orders().at(-1)!.text!, /made again from its branch/);
});

test("reopen: one that never came up because its commander was closed does not stay open for ever", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  await crew.start(wanted(r, "report"));
  await crew.end("c1");
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c1"));
  folder.note({ kind: "reopened", orders: folder.orders().length, at: Date.now() });
  folder.markSeen({ notes: folder.notes().length, gone: false });
  assert.notEqual(crew.list()[0]!.state, "gone");
  folder.note({ kind: "reopened", orders: folder.orders().length, at: Date.now() - 10 * 60_000 });
  assert.equal(crew.list()[0]!.state, "gone");
});

test("free: those that rest come first, then the last closed ones that can come back without a question", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const limits = { agents: 9, rounds: 3, minutes: 30 };
  const task = (id: string) => new TaskFolder(join(tasksPlace(r.env, scope.key), id));
  const named = (checks?: string) => crew.free("debugger", r.dir, limits, checks).map((agent) => agent.task);
  /** Starts an agent that reports and rests since some hours. */
  const rested = async (role: Role, hours: number, checks?: string) => {
    const { task: id } = await crew.start({ ...wanted(r, "report", role), limits, ...(checks ? { checks } : {}) });
    await until(() => task(id).notes().some((note) => note.kind === "rest"));
    converse(r, task(id));
    task(id).note({ kind: "rest", why: "report", at: Date.now() - hours * 60 * 60_000 });
    return id;
  };
  await rested("coder", 1);
  await rested("coder", 1);
  for (const hours of [5, 2, 3, 4, 60]) await crew.end(await rested("debugger", hours, "c1"));
  // A debugger belongs to one task, and one that checks a task finds no cause for another: what it says would count as a check.
  assert.deepEqual(named(), []);
  const open = await rested("debugger", 6, "c2");
  const cause = await rested("debugger", 6);
  assert.deepEqual(named(), [cause]);
  // The fifth rests for more than two days, and only three are named.
  assert.deepEqual(named("c1"), ["d2", "d3", "d4"]);
  assert.deepEqual(named("c2"), [open]);
  // One that the user closed or typed to is left alone, and the next one takes its place.
  task("d2").note({ kind: "reopened", orders: task("d2").orders().length, at: 1 });
  task("d2").note({ kind: "ended" });
  task("d4").note({ kind: "user" });
  assert.deepEqual(named("c1"), ["d3", "d1"]);
});

test("submodules: one writer for a project and its submodule, one for each submodule beside it, and unchecked changes count for both", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  const project = repository(r.dir);
  const [one, two] = [submodule(project, "libs/one"), submodule(project, "two")];
  const at = (folder: string, instruction: string, role: Role = "coder") => ({ ...wanted(r, instruction, role), folder, around: project.folder });
  await crew.start(at(one.folder, "work"));
  await assert.rejects(crew.start({ ...wanted(r, "x"), folder: project.folder }), /c1 .* is working in .*libs\/one\. /);
  assert.equal((await crew.start(at(two.folder, "work"))).task, "c2");
  assert.deepEqual(crew.works(project.folder).map(({ task }) => task.id), ["c1", "c2"]);
  assert.deepEqual(crew.works(one.folder).map(({ task }) => task.id), ["c1"]);

  await crew.send("c1", "report");
  await until(() => crew.list().find(({ task }) => task === "c1")?.state === "report");
  await crew.start(at(one.folder, "work", "debugger"));
  const checker = new TaskFolder(join(tasksPlace(r.env, scope.key), "d1"));
  await until(() => checker.notes().some((note) => note.kind === "busy"));
  const before = snapshot(one.folder)!.tree!;
  writeFileSync(join(one.folder, "a.test.txt"), "a check\n");
  checker.note({ kind: "before", tree: before, at: Date.now() });
  checker.note({ kind: "after", tree: snapshot(one.folder)!.tree!, files: ["a.test.txt"], at: Date.now() });
  const unchecked = (folder: string) => crew.unchecked(folder).map(({ task }) => task);
  assert.deepEqual([project, one, two].map(({ folder }) => unchecked(folder)), [["d1"], ["d1"], []]);
});

test("outcome and unansweredAsks: facts expose report outcome and exclude answers written before worker notes them", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  await crew.start(wanted(r, "work"));
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c1"));
  await until(() => folder.notes().some((note) => note.kind === "busy"));
  assert.equal(crew.report("c1").agent.outcome, undefined);
  folder.note({ kind: "ask", question: { id: 1, tool: "bash", what: "cmd1", reason: "outside" }, at: Date.now() });
  folder.note({ kind: "ask", question: { id: 2, tool: "bash", what: "cmd2", reason: "outside" }, at: Date.now() });
  assert.deepEqual(crew.unansweredAsks("c1"), [1, 2]);
  // Writing an answer removes it immediately even before the worker logs `answered`.
  crew.answer("c1", 1, false, "no");
  assert.deepEqual(crew.unansweredAsks("c1"), [2]);
  folder.note({ kind: "report", report: { outcome: "question", summary: "Need a choice", question: "A or B?" }, at: Date.now() });
  folder.note({ kind: "rest", why: "report", at: Date.now() });
  assert.deepEqual([crew.report("c1").agent.state, crew.report("c1").agent.outcome], ["report", "question"]);
  assert.deepEqual(crew.unansweredAsks("c1"), []);
  // Sending a new instruction clears outcome while working.
  await crew.send("c1", "work");
  assert.deepEqual([crew.report("c1").agent.state, crew.report("c1").agent.outcome], ["working", undefined]);
});

test("finder: a check without a thread is held back only by what was found without one, and clears nothing else", async (t) => {
  const r = crewRig(t);
  const { crew, reports, again } = await endings(r);
  const coder = await reports("coder", "done", { thread: "t1" });
  const first = await reports("debugger", "rejected", { thread: "t1", checks: coder });
  await again(coder, "done", "t2");
  const second = await reports("debugger", "rejected", { thread: "t2", checks: coder });
  const finder = (thread?: string) => crew.finder(coder, thread)?.agent.task;
  assert.equal(finder("t2"), second);
  assert.equal(finder("t1"), first);
  assert.equal(finder(), undefined);
  const third = await reports("debugger", "rejected", { checks: coder });
  assert.equal(finder(), third);
  assert.deepEqual([finder("t1"), finder("t2")], [first, second], "what was found in the thread itself comes first");
  const fourth = await reports("debugger", "done", { checks: coder });
  assert.equal(finder(), undefined);
  assert.deepEqual([finder("t1"), finder("t2")], [first, second], "the pass without a thread clears nothing there");
  // What was found without a thread is cleared by a pass in any.
  await reports("debugger", "rejected", { checks: coder });
  assert.notEqual(finder(), fourth);
  await again(second, "done", "t2");
  assert.deepEqual([finder(), finder("t1"), finder("t2")], [undefined, first, undefined]);
});

test("finder: only the debugger that found problems may look again, also closed, until it cannot any more", async (t) => {
  const r = crewRig(t);
  const { crew, scope } = await crewOf(r);
  const limits = { agents: 9, rounds: 9, minutes: 30 };
  const task = (id: string) => new TaskFolder(join(tasksPlace(r.env, scope.key), id));
  const rested = (id: string, count = 1) => until(() => task(id).notes().filter((note) => note.kind === "rest").length === count);
  for (const role of ["coder", "planner"] as const) {
    const { task: author } = await crew.start({ ...wanted(r, "report", role), limits });
    await rested(author);
    assert.equal(crew.finder(author), undefined, "nobody checked it");
    const { task: checker } = await crew.start({ ...wanted(r, "report rejected", "debugger"), limits, checks: author });
    await rested(checker);
    assert.equal(crew.finder(author)?.agent.task, checker);
    assert.equal(crew.finder(checker), undefined, "what a debugger changed is judged by another one");
    // Closed it can come back, and that it is closed is no reason for a new one.
    converse(r, task(checker));
    await crew.end(checker);
    assert.deepEqual([crew.finder(author)?.agent.state, crew.finder(author)?.cannot], ["gone", undefined]);
    // Its conversation is lost.
    rmSync(task(checker).lastSession()!.now);
    assert.match(crew.finder(author)!.cannot!, /conversation .* is not there any more/);
    // The files of the work were removed after a while.
    task(author).remove();
    assert.equal(crew.finder(author), undefined);
  }
});
