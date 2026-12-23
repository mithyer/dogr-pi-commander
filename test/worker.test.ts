// Runs the worker extension in the real pi of node_modules, with a stand-in for the model.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { agentCommand } from "../src/launch.ts";
import type { Choice } from "../src/roles.ts";
import { type Note, TaskFolder } from "../src/tasks.ts";
import { type Answer, fakeModel } from "./fake-model.ts";
import { until } from "./fixture.ts";

/** Starts pi as an agent, in a folder of its own, and closes everything after the test. */
async function agent(t: TestContext, answers: Answer[], models: Choice[] = [{ model: "local/fake", thinking: "off" }]) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-worker-")));
  const work = join(dir, "work");
  for (const path of [work, join(dir, "pi")]) mkdirSync(path);
  const model = await fakeModel(answers);
  const provider = { baseUrl: model.url, api: "openai-completions", apiKey: "made-up", models: [{ id: "fake" }, { id: "second" }] };
  writeFileSync(join(dir, "pi", "models.json"), JSON.stringify({ providers: { local: provider } }));
  writeFileSync(join(dir, "pi", "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  const folder = TaskFolder.create(join(dir, "tasks"), { role: "coder", title: "made-up task", folder: work, models, since: 1 });
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const [program, ...args] = agentCommand(
    { pi: at("../node_modules/.bin/pi"), extension: at("../extensions/worker.ts"), prompts: [at("../prompts/agent.md"), at("../prompts/coder.md")], role: "coder", task: folder.path, choice: models[0]! },
    { PATH: process.env.PATH, PI_CODING_AGENT_DIR: join(dir, "pi") },
  );
  // RPC mode is pi without a screen. It stays open like the normal one, and its prompt command counts as typed by a person.
  const child: ChildProcess = spawn(program!, [...args, "--mode", "rpc"], {
    cwd: work,
    env: { HOME: dir, PI_OFFLINE: "1" },
    stdio: ["pipe", "ignore", "pipe"],
  });
  let errors = "";
  child.stderr!.on("data", (part) => (errors += part));
  t.after(() => {
    child.kill("SIGKILL");
    model.close();
    rmSync(dir, { recursive: true, force: true });
    if (errors) t.diagnostic(errors.slice(0, 600));
  });
  /** Waits for the next rest and returns the notes without the first one. */
  const rest = async (count = 1): Promise<Note[]> => {
    await until(() => folder.notes().filter((note) => note.kind === "rest").length >= count);
    return folder.notes().slice(1);
  };
  return { folder, work, dir, model, child, rest, type: (message: string) => child.stdin!.write(`${JSON.stringify({ type: "prompt", message })}\n`) };
}

const DONE: Answer = { tool: "report", args: { outcome: "done", summary: "made the file", commits: [], checks: [{ command: "ls", passed: true }] } };

test("report: an instruction is carried out and handed over", async (t) => {
  const { folder, work, model, rest } = await agent(t, [{ tool: "write", args: { path: "note.txt", content: "hello" } }, DONE, DONE]);
  folder.order({ kind: "instruction", text: "Make the file.\nIts second line." });
  const notes = await rest();
  assert.deepEqual(notes.map((note) => note.kind), ["took", "busy", "report", "rest"]);
  assert.deepEqual(notes[1], { kind: "busy", by: "commander" });
  assert.equal((notes[2] as any).report.summary, "made the file");
  assert.deepEqual(notes[3], { kind: "rest", why: "report" });
  assert.equal(readFileSync(join(work, "note.txt"), "utf8"), "hello");
  // The report ends the run: no further request to the model.
  assert.equal(model.requests.length, 2);
  assert.match(model.requests[0]!, /\[instruction of the commander\]\\nMake the file\.\\nIts second line\./);
  assert.match(model.requests[0]!, /Your place in this work[^]*Your role: coder/);
  const tools = JSON.parse(model.requests[0]!).tools.map((tool: any) => tool.function.name).sort();
  assert.deepEqual(tools, ["bash", "edit", "find", "grep", "ls", "read", "report", "write"]);

  // The same agent goes on with a second instruction, and remembers the first.
  folder.order({ kind: "instruction", text: "And now the rest." });
  assert.deepEqual((await rest(2)).slice(4).map((note) => note.kind), ["took", "busy", "report", "rest"]);
  assert.match(model.requests[2]!, /Its second line/);
});

test("refused: a write outside of the folder does not happen and is noted", async (t) => {
  const { folder, dir, rest } = await agent(t, [{ tool: "write", args: { path: "../outside.txt", content: "x" } }, { tool: "bash", args: { command: "git push" } }, DONE]);
  folder.order({ kind: "instruction", text: "Write somewhere else." });
  const refused = (await rest()).filter((note) => note.kind === "refused");
  assert.deepEqual(refused.map((note) => note.tool), ["write", "bash"]);
  assert.equal(existsSync(join(dir, "outside.txt")), false);
});

test("reminded: without a report the agent is asked for it once", async (t) => {
  const { folder, model, rest } = await agent(t, [{ text: "All done." }, DONE, { text: "Hm." }, { text: "Still nothing." }]);
  folder.order({ kind: "instruction", text: "Go." });
  assert.deepEqual((await rest()).at(-1), { kind: "rest", why: "report" });
  assert.match(model.requests[1]!, /You stopped without a report/);
  folder.order({ kind: "instruction", text: "Again." });
  assert.deepEqual((await rest(2)).at(-1), { kind: "rest", why: "silent" });
  assert.equal(model.requests.length, 4);
});

test("user: what the user types is told apart, and hands no report to the commander", async (t) => {
  const { folder, model, rest, type } = await agent(t, [DONE, { text: "Hello." }]);
  await until(() => folder.notes().length);
  type("Who are you?");
  assert.deepEqual(await rest(), [{ kind: "user" }, { kind: "busy", by: "user" }, { kind: "rest", why: "user" }]);
  assert.match(model.requests[1]!, /Not handed over/);
});

test("stop and end: both are orders, and pi closes itself", async (t) => {
  const { folder, model, child, rest } = await agent(t, ["hang"]);
  folder.order({ kind: "instruction", text: "Take long." });
  await until(() => model.requests.length);
  folder.order({ kind: "stop" });
  assert.deepEqual((await rest()).at(-1), { kind: "rest", why: "stopped" });
  folder.order({ kind: "end" });
  await until(() => child.exitCode !== null);
  assert.deepEqual(folder.notes().at(-1), { kind: "ended" });
});

test("error: a failing model is reported with its reason", async (t) => {
  const { folder, rest } = await agent(t, [{ status: 400 }]);
  folder.order({ kind: "instruction", text: "Go." });
  const last = (await rest()).at(-1) as any;
  assert.equal(last.why, "error");
  assert.match(last.error, /made-up refusal|400/);
});

test("next model: after a failure the next usable one goes on in the same session", async (t) => {
  const models = [{ model: "local/fake" }, { model: "local/missing" }, { model: "local/second" }];
  const { folder, model, rest } = await agent(t, [{ status: 400 }, DONE, { status: 400 }], models);
  folder.order({ kind: "instruction", text: "Make it so." });
  const notes = await rest();
  assert.deepEqual(notes.map((note) => note.kind), ["took", "busy", "model", "report", "rest"]);
  assert.deepEqual(notes[2], { kind: "model", model: "local/second", after: "local/fake" });
  assert.equal(JSON.parse(model.requests[1]!).model, "second");
  // The new model sees the instruction, which was given to the one before it.
  assert.match(model.requests[1]!, /Make it so\.[^]*The model before you failed/);
  folder.order({ kind: "instruction", text: "Again." });
  const later = await rest(2);
  assert.equal((later.at(-1) as any).why, "error", "after the last one the commander is told");
  assert.deepEqual(later.at(-2), { kind: "model", model: "local/fake", after: "local/second" }, "and the next instruction gets the first one");
});
