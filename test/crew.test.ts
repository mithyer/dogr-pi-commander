import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Crew } from "../src/crew.ts";
import type { Role } from "../src/roles.ts";
import { openScope } from "../src/scope.ts";
import { TaskFolder } from "../src/tasks.ts";
import { tasksPlace } from "../src/tasks.ts";
import { type Rig, crewRig, until } from "./fixture.ts";

/** Opens the space of a rig with a crew whose agents are the stand-in. */
async function crewOf(r: Rig) {
  const scope = await openScope(r.env);
  return { scope, crew: new Crew(scope, { pi: r.env.DOGR_PI!, extension: "/made-up/worker.ts", prompts: "/made-up", env: r.env }) };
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
  crew.send("c1", "report");
  await until(() => crew.list()[0]!.state === "report");
  const checker = await crew.start({ ...wanted(r, "work", "debugger"), checks: "c1" });
  assert.deepEqual([checker.task, checker.checks], ["d1", "c1"]);
  assert.throws(() => crew.send("c1", "more"), /d1 .* is working in/);
  // An agent that is working itself can still be told more.
  crew.send("d1", "report");
});

test("question: a waiting call is told once, shown as the agent wrote it, and answered once", async (t) => {
  const r = crewRig(t);
  const { scope, crew } = await crewOf(r);
  await crew.start(wanted(r, "work"));
  const folder = new TaskFolder(join(tasksPlace(r.env, scope.key), "c1"));
  const question = { id: 1, tool: "bash", what: "curl example.com", reason: "network" };
  folder.note({ kind: "busy", by: "commander" });
  folder.note({ kind: "ask", question, at: 1 });
  assert.deepEqual((await next(crew)).question, 1);
  assert.deepEqual(crew.news(30), []);
  assert.deepEqual(crew.report("c1").agent.asks, question);
  assert.throws(() => crew.answer("c1", 2, true), /does not wait/);
  crew.answer("c1", 1, false, "no");
  assert.deepEqual(folder.answers(), [{ id: 1, allow: false, reason: "no" }]);
  folder.note({ kind: "answered", id: 1, allow: false, by: "commander" });
  assert.equal(crew.list()[0]!.asks, undefined);
  assert.throws(() => crew.answer("c1", 1, true), /does not wait/);
});

test("limit: no more agents than the user allows", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  const limits = { agents: 1, rounds: 3, minutes: 30 };
  await crew.start({ ...wanted(r, "report"), limits });
  await until(() => crew.list()[0]?.state === "report");
  await assert.rejects(crew.start({ ...wanted(r, "x"), limits }), /which is the limit\. .*c1/);
  await crew.end("c1");
  assert.deepEqual(crew.list(), []);
  assert.equal((await crew.start({ ...wanted(r, "more"), limits })).task, "c2");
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
  await until(() => crew.failedRounds(0) === 1);
  await crew.start(wanted(r, "failed report", "debugger"));
  await until(() => crew.failedRounds(0) === 2);
  assert.equal(crew.failedRounds(Date.now()), 0);
  crew.send("d1", "report");
  await until(() => crew.failedRounds(0) === 0);
});

test("rounds: a check that passes clears the failures of its own folder only", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  const other = join(r.dir, "other");
  mkdirSync(other);
  await crew.start(wanted(r, "failed report"));
  await crew.start({ ...wanted(r, "failed report"), folder: other });
  await until(() => crew.failedRounds(0) === 2);
  await crew.start({ ...wanted(r, "report", "debugger"), folder: other });
  await until(() => crew.list().find((agent) => agent.task === "d1")?.state === "report");
  assert.equal(crew.failedRounds(0), 1, "the failure in the first folder is still open");
});

test("late: told once per instruction, and the end is still news", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "work"));
  assert.deepEqual(crew.news(30), []);
  assert.equal((await next(crew, 0)).late, 0);
  assert.deepEqual(crew.news(0), []);
  crew.send("c1", "report");
  assert.equal((await until(() => crew.news(30)[0])).outcome, "done");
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

test("prune: files of agents that are gone for long are removed", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  const place = join(r.dir, ".local/state/dogr-pi-commander");
  await crew.start(wanted(r, "report"));
  await crew.start({ ...wanted(r, "report", "planner") });
  await crew.end("c1");
  const [key] = readdirSync(place);
  for (const id of ["c1", "p1"]) {
    const file = join(place, key!, id, "task.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), since: 1 }));
  }
  crew.prune();
  assert.deepEqual(readdirSync(join(place, key!)), ["p1"], "one that is still open stays");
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
  crew.send("c1", "silent");
  assert.equal(crew.list()[0]!.state, "working");
  const second = await next(crew);
  assert.deepEqual([second.agent.state, second.outcome], ["silent", undefined]);
  // A commander that was started again finds the agent and what is new, not what was already told.
  const again = (await crewOf(r)).crew;
  assert.deepEqual([again.news(30), again.list().map((agent) => agent.state)], [[], ["silent"]]);
  again.send("c1", "crash");
  const third = await next(again);
  assert.equal(third.agent.state, "gone");
  assert.deepEqual([again.news(30), again.list()], [[], []]);
  assert.throws(() => again.send("c1", "x"), /gone/);
});

test("report: the claim, the refusals of this round, and whether the user typed", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "refused report user"));
  await until(() => crew.report("c1").agent.userTyped);
  const { report, refused, agent } = crew.report("c1");
  assert.deepEqual([report?.outcome, refused, agent.state], ["done", [{ tool: "write", reason: "outside" }], "report"]);
  crew.send("c1", "report");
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
  crew.send("c1", "silent");
  await next(crew);
  assert.deepEqual([crew.report("c1").report?.outcome, crew.report("c1").earlier], ["done", true]);
});

test("rounds: an agent that stops without a report counts as failed", async (t) => {
  const r = crewRig(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "silent"));
  await next(crew);
  assert.equal(crew.failedRounds(0), 1);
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
