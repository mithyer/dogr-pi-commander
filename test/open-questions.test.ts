// A question that the work does not wait for, with the real pi of node_modules and a scripted model: the window is played by the test.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { TAKEN_BACK } from "../src/ask.ts";
import { claimSpace } from "../src/claim.ts";
import { Undelivered } from "../src/delivery.ts";
import { STOP_ALL, STOP_RUN, handOver } from "../src/launch.ts";
import { openScope } from "../src/scope.ts";
import { tasksPlace } from "../src/tasks.ts";
import { fakeModel } from "./fake-model.ts";
import { repository, rig, until } from "./fixture.ts";

test("real pi: a question outlives its run, a yes wakes the model and only its call commits, and a new conversation takes one back", async (t) => {
  const r = rig();
  const { folder, git } = repository(r.dir);
  for (const word of ["name", "email"]) git("config", `user.${word}`, "made-up@example.invalid");
  const commit = { tool: "git_commit", args: { files: ["a.txt"], message: "feat: change a file", why: "made up" } };
  const model = await fakeModel([commit, commit, { text: "Done." }, commit]);
  const piDir = join(r.dir, "pi");
  mkdirSync(piDir);
  const provider = { baseUrl: model.url, api: "openai-completions", apiKey: "made-up", models: [{ id: "fake", contextWindow: 100_000, maxTokens: 1_000 }] };
  writeFileSync(join(piDir, "models.json"), JSON.stringify({ providers: { local: provider } }));
  const settings = join(r.dir, "settings.json");
  writeFileSync(settings, "{}");
  const scope = await openScope(r.env);
  await claimSpace(scope.claimDoc(), { terminal: "t1", pid: process.pid, token: "made-up", since: 1 }, async () => false);
  const sessions = join(tasksPlace(r.env, scope.key), "conversations");
  mkdirSync(sessions, { recursive: true });
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const env: NodeJS.ProcessEnv = { ...process.env, ...r.env, ...handOver(scope.home, "made-up"), DOGR_COMMANDER_CONFIG: settings, DOGR_COMMANDER_BACKEND: "herdr", PI_CODING_AGENT_DIR: piDir, PI_OFFLINE: "1" };
  delete env.XDG_STATE_HOME;
  const words = ["-ne", "-ns", "-nbt", "--no-mcp", "--no-approve", "--session-dir", sessions, "-e", at("../extensions/commander.ts"), "--model", "local/fake", "--mode", "rpc"];
  const child = spawn(at("../node_modules/.bin/pi"), words, { cwd: folder, env, stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => {
    child.kill("SIGKILL");
    model.close();
    r.remove();
  });
  let out = "";
  child.stdout.on("data", (piece) => (out += piece));
  const records = (): any[] => out.split("\n").slice(0, -1).map((line) => JSON.parse(line));
  const send = (record: object) => child.stdin.write(`${JSON.stringify(record)}\n`);
  const questions = () => records().filter(({ method }) => method === "confirm");
  const settled = () => records().filter(({ type }) => type === "agent_settled").length;

  writeFileSync(join(folder, "a.txt"), "two\n");
  send({ type: "prompt", message: "Begin." });
  await until(() => questions().length === 1);
  // The user stops the run and not the question.
  send({ type: "abort" });
  await until(() => settled() === 1);
  assert.equal(git("log", "-1", "--format=%s"), "first");
  send({ type: "extension_ui_response", id: questions()[0].id, confirmed: true });
  await until(() => settled() === 2);
  assert.match(out, /was answered with yes\. Nothing is done yet/);
  assert.equal(git("log", "-1", "--format=%s"), "feat: change a file");
  assert.equal(questions().length, 1, "it is not asked again");

  writeFileSync(join(folder, "a.txt"), "three\n");
  send({ type: "prompt", message: "Once more." });
  await until(() => questions().length === 2);
  send({ type: "abort" });
  await until(() => settled() === 3);
  send({ id: "new", type: "new_session" });
  await until(() => records().some(({ command }) => command === "new_session"));
  const back = records().filter(({ statusKey }) => statusKey === TAKEN_BACK);
  assert.deepEqual(back.map(({ statusText }) => statusText), ["2"], "the window is told");
  const before = model.requests.length;
  send({ type: "extension_ui_response", id: questions()[1].id, confirmed: true });
  await new Promise((next) => setTimeout(next, 1_500));
  assert.equal(model.requests.length, before, "an answer that comes too late wakes nobody");
  assert.equal(git("status", "--porcelain").trim(), "M a.txt");
});

test("real pi: an answer arriving together with an abort reaches the model and is not stranded", async (t) => {
  const r = rig();
  const { folder, git } = repository(r.dir);
  for (const word of ["name", "email"]) git("config", `user.${word}`, "made-up@example.invalid");
  const commit = { tool: "git_commit", args: { files: ["a.txt"], message: "feat: change a file", why: "made up" } };
  const model = await fakeModel([commit, commit, { text: "Done." }, commit, { text: "Understood." }]);
  const piDir = join(r.dir, "pi");
  mkdirSync(piDir);
  const provider = { baseUrl: model.url, api: "openai-completions", apiKey: "made-up", models: [{ id: "fake", contextWindow: 100_000, maxTokens: 1_000 }] };
  writeFileSync(join(piDir, "models.json"), JSON.stringify({ providers: { local: provider } }));
  const settings = join(r.dir, "settings.json");
  writeFileSync(settings, "{}");
  const scope = await openScope(r.env);
  await claimSpace(scope.claimDoc(), { terminal: "t1", pid: process.pid, token: "made-up", since: 1 }, async () => false);
  const sessions = join(tasksPlace(r.env, scope.key), "conversations");
  mkdirSync(sessions, { recursive: true });
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const env: NodeJS.ProcessEnv = { ...process.env, ...r.env, ...handOver(scope.home, "made-up"), DOGR_COMMANDER_CONFIG: settings, DOGR_COMMANDER_BACKEND: "herdr", PI_CODING_AGENT_DIR: piDir, PI_OFFLINE: "1" };
  delete env.XDG_STATE_HOME;
  const words = ["-ne", "-ns", "-nbt", "--no-mcp", "--no-approve", "--session-dir", sessions, "-e", at("../extensions/commander.ts"), "--model", "local/fake", "--mode", "rpc"];
  const child = spawn(at("../node_modules/.bin/pi"), words, { cwd: folder, env, stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => {
    child.kill("SIGKILL");
    model.close();
    r.remove();
  });
  let out = "";
  child.stdout.on("data", (piece) => (out += piece));
  const records = (): any[] => out.split("\n").slice(0, -1).map((line) => JSON.parse(line));
  const send = (...batch: object[]) => child.stdin.write(`${batch.map((record) => JSON.stringify(record)).join("\n")}\n`);
  const questions = () => records().filter(({ method }) => method === "confirm");
  const settled = () => records().filter(({ type }) => type === "agent_settled").length;

  writeFileSync(join(folder, "a.txt"), "two\n");
  send({ type: "prompt", message: "Begin." });
  await until(() => questions().length === 1);
  send({ type: "extension_ui_response", id: questions()[0].id, confirmed: true }, { type: "abort" });
  await until(() => git("log", "-1", "--format=%s") === "feat: change a file", 5_000);
  assert.equal(questions().length, 1, "it is not asked again");
  await until(() => settled() === (/was answered with yes/.test(out) ? 2 : 1), 5_000);

  writeFileSync(join(folder, "a.txt"), "three\n");
  send({ type: "prompt", message: "Once more." });
  await until(() => questions().length === 2);
  send({ type: "extension_ui_response", id: questions()[1].id, confirmed: false }, { type: "abort" });
  await until(() => /The user said no to this|Not committed: the user does not want this commit/.test(out), 5_000);
});

/** Lets a real pi ask about a commit, stops that run, and answers with yes while the next run is at something else. */
async function busy(t: TestContext) {
  const r = rig();
  const { folder, git } = repository(r.dir);
  for (const word of ["name", "email"]) git("config", `user.${word}`, "made-up@example.invalid");
  const commit = { tool: "git_commit", args: { files: ["a.txt"], message: "feat: change a file", why: "made up" } };
  const model = await fakeModel([commit, "hang", commit, { text: "Done." }]);
  const piDir = join(r.dir, "pi");
  mkdirSync(piDir);
  const provider = { baseUrl: model.url, api: "openai-completions", apiKey: "made-up", models: [{ id: "fake", contextWindow: 100_000, maxTokens: 1_000 }] };
  writeFileSync(join(piDir, "models.json"), JSON.stringify({ providers: { local: provider } }));
  const settings = join(r.dir, "settings.json");
  writeFileSync(settings, "{}");
  const scope = await openScope(r.env);
  await claimSpace(scope.claimDoc(), { terminal: "t1", pid: process.pid, token: "made-up", since: 1 }, async () => false);
  const sessions = join(tasksPlace(r.env, scope.key), "conversations");
  mkdirSync(sessions, { recursive: true });
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const env: NodeJS.ProcessEnv = { ...process.env, ...r.env, ...handOver(scope.home, "made-up"), DOGR_COMMANDER_CONFIG: settings, DOGR_COMMANDER_BACKEND: "herdr", PI_CODING_AGENT_DIR: piDir, PI_OFFLINE: "1" };
  delete env.XDG_STATE_HOME;
  const words = ["-ne", "-ns", "-nbt", "--no-mcp", "--no-approve", "--session-dir", sessions, "-e", at("../extensions/commander.ts"), "--model", "local/fake", "--mode", "rpc"];
  const child = spawn(at("../node_modules/.bin/pi"), words, { cwd: folder, env, stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => {
    child.kill("SIGKILL");
    model.close();
    r.remove();
  });
  let out = "";
  child.stdout.on("data", (piece) => (out += piece));
  const records = (): any[] => out.split("\n").slice(0, -1).map((line) => JSON.parse(line));
  const send = (record: object) => child.stdin.write(`${JSON.stringify(record)}\n`);
  const questions = () => records().filter(({ method }) => method === "confirm");
  const settled = () => records().filter(({ type }) => type === "agent_settled").length;
  /** What the next commander would be told. */
  const notes = () => new Undelivered(r.env, scope.key).notes;

  writeFileSync(join(folder, "a.txt"), "two\n");
  send({ type: "prompt", message: "Begin." });
  await until(() => questions().length === 1);
  send({ type: "abort" });
  await until(() => settled() === 1);
  send({ type: "prompt", message: "Something else." });
  await until(() => model.requests.length === 2);
  send({ type: "extension_ui_response", id: questions()[0].id, confirmed: true });
  // Long enough for the look of every second, which must not tell it now.
  await new Promise((next) => setTimeout(next, 1_500));
  assert.deepEqual([model.requests.length, notes().length], [2, 1], "the model works, and the note stands until it is told");
  return { model, git, send, questions, settled, notes, out: () => out };
}

test("real pi, busy: a yes during a run that the user then interrupts is told at once, and not after their next words", async (t) => {
  const { model, git, send, questions, settled, notes, out } = await busy(t);
  send({ type: "abort" });
  await until(() => settled() === 3);
  assert.match(out(), /was answered with yes/);
  assert.equal(git("log", "-1", "--format=%s"), "feat: change a file");
  assert.deepEqual([questions().length, model.requests.length, notes()], [1, 4, []]);
});

for (const [what, command] of [["/stop", STOP_ALL], ["/stop for the commander alone", `${STOP_ALL} ${STOP_RUN}`]] as const) {
  test(`real pi, busy: after a yes ${what} starts nothing again and leaves no permission`, async (t) => {
    const { model, git, send, questions, settled, notes, out } = await busy(t);
    send({ type: "prompt", message: `/${command}` });
    await until(() => settled() === 2);
    await new Promise((next) => setTimeout(next, 1_500));
    assert.deepEqual([model.requests.length, settled(), notes()], [2, 2, []]);
    // The call comes without a word about the yes, and the user is asked anew.
    send({ type: "prompt", message: "Go on." });
    await until(() => questions().length === 2);
    assert.doesNotMatch(out(), /was answered with yes/);
    assert.equal(git("log", "-1", "--format=%s"), "first");
  });
}
