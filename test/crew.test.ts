import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Crew, type News } from "../src/crew.ts";
import { openScope } from "../src/scope.ts";
import { type Rig, rig, until } from "./fixture.ts";

/** Opens the space of a rig with a crew whose agents are the stand-in. */
async function crewOf(r: Rig) {
  const scope = await openScope(r.env);
  const pi = fileURLToPath(new URL("fake-agent.mjs", import.meta.url));
  return { scope, crew: new Crew(scope, { pi, extension: "/made-up/worker.ts", prompt: "/made-up/worker.md", env: r.env }) };
}

/** Makes a rig whose agents are ended after the test. */
function set(t: TestContext): Rig {
  const r = rig();
  t.after(() => {
    try {
      for (const { pid } of Object.values<any>(JSON.parse(readFileSync(join(r.dir, "started.json"), "utf8")))) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    } catch {}
    r.remove();
  });
  return r;
}

/** Waits until a crew has news and returns them. */
const newsOf = (crew: Crew): Promise<News[]> =>
  until(() => {
    const news = crew.news();
    return news.length > 0 ? news : undefined;
  });

/** What `start` needs, with a given instruction. */
const wanted = (r: Rig, instruction: string) => ({ title: "made-up", instruction, folder: r.dir, model: "made-up/fake", thinking: "off" });

test("start: a new tab of this space with the labels, and the agent shows up as directed", async (t) => {
  const r = set(t);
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

test("one writer: a second agent in the same folder is refused until the first is ended", async (t) => {
  const r = set(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "report"));
  await until(() => crew.list()[0]?.state === "report");
  await assert.rejects(crew.start(wanted(r, "more")), /c1 .* already works in/);
  await crew.end("c1");
  assert.deepEqual(crew.list(), []);
  assert.equal((await crew.start(wanted(r, "more"))).task, "c2");
});

test("broken start: the error shows the screen, and nothing is left", async (t) => {
  const r = set(t);
  const { crew } = await crewOf(r);
  await assert.rejects(crew.start({ ...wanted(r, "x"), model: "made-up/broken" }), /did not start[^]*No API key found/);
  assert.deepEqual([crew.list(), crew.news()], [[], []]);
});

test("news: told once, for a report, for silence and for a crash", async (t) => {
  const r = set(t);
  const { crew } = await crewOf(r);
  await crew.start(wanted(r, "report"));
  const [first] = await newsOf(crew);
  assert.deepEqual([first!.agent.state, first!.outcome], ["report", "done"]);
  assert.deepEqual(crew.news(), []);
  crew.send("c1", "silent");
  assert.equal(crew.list()[0]!.state, "working");
  const [second] = await newsOf(crew);
  assert.deepEqual([second!.agent.state, second!.outcome], ["silent", undefined]);
  // A commander that was started again finds the agent and what is new, not what was already told.
  const again = (await crewOf(r)).crew;
  assert.deepEqual([again.news(), again.list().map((agent) => agent.state)], [[], ["silent"]]);
  again.send("c1", "crash");
  const [third] = await newsOf(again);
  assert.equal(third!.agent.state, "gone");
  assert.deepEqual([again.news(), again.list()], [[], []]);
  assert.throws(() => again.send("c1", "x"), /gone/);
});

test("report: the claim, the refusals of this round, and whether the user typed", async (t) => {
  const r = set(t);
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
  const r = set(t);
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
