// When something that the commander was told counts as told.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { claimSpace } from "../src/claim.ts";
import { Delivery, Undelivered } from "../src/delivery.ts";
import { STOP_ALL, handOver } from "../src/launch.ts";
import { openScope } from "../src/scope.ts";
import { TaskFolder, tasksPlace } from "../src/tasks.ts";
import { fakeModel } from "./fake-model.ts";
import { rig, until } from "./fixture.ts";

test("delivery: a message counts once pi went on after it, and one of another conversation never does", () => {
  const delivery = new Delivery();
  const done: string[] = [];
  const send = (content: string, name = content) => delivery.sent(content, () => done.push(name));
  send("one");
  send("same", "first");
  send("same", "second");
  delivery.written();
  delivery.arrived("made-up");
  assert.deepEqual([done, delivery.pending], [[], false]);
  delivery.arrived("same");
  assert.deepEqual([done, delivery.pending], [[], true], "pi has not written it yet");
  delivery.written();
  delivery.written();
  assert.deepEqual([done, delivery.pending], [["first"], false]);
  delivery.arrived("one");
  delivery.forget();
  delivery.written();
  delivery.arrived("same");
  delivery.written();
  assert.deepEqual(done, ["first"]);
});

test("shown: a message that wakes nobody counts once it stands in the conversation, and an older one with its text does not", () => {
  const delivery = new Delivery();
  const done: string[] = [];
  const entry = (id: string, content: string, wake = false) => ({ type: "custom_message", customType: "agent-news", id, content, details: { wake } });
  const branch: object[] = [entry("1", "same")];
  delivery.shown("same", branch, () => done.push("first"));
  delivery.shown("same", branch, () => done.push("second"));
  delivery.sent("same", () => done.push("woke"));
  delivery.appeared(branch);
  branch.push({ type: "message", id: "2", message: {} }, entry("3", "other"), entry("4", "same", true));
  delivery.appeared(branch);
  assert.deepEqual([done, delivery.waiting], [[], true]);
  branch.push(entry("5", "same"));
  delivery.appeared(branch);
  delivery.appeared(branch);
  assert.deepEqual([done, delivery.waiting], [["first"], true]);
  branch.push(entry("6", "same"));
  // What was written meanwhile counts for the one it is, and not as older than the next one.
  delivery.shown("same", branch, () => done.push("third"));
  assert.deepEqual(done, ["first", "second"]);
  delivery.forget();
  delivery.appeared([...branch, entry("7", "same")]);
  assert.deepEqual([done, delivery.waiting], [["first", "second"], false]);
});

test("dropped: what pi threw away is given back once", () => {
  const delivery = new Delivery();
  const done = () => assert.fail("it never arrived");
  delivery.sent("one", done, { wake: true });
  delivery.sent("two", done);
  assert.deepEqual(delivery.dropped(), [{ content: "one", done, details: { wake: true } }, { content: "two", done }]);
  delivery.arrived("one");
  assert.deepEqual([delivery.dropped(), delivery.pending], [[], false]);
});

test("notes: they stay in the file until they were told", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-delivery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir };
  const notes = new Undelivered(env, "key");
  assert.deepEqual(notes.take(), []);
  notes.keep({ text: "a" });
  notes.keep({ text: "b", wake: true });
  notes.keep({ text: "a" });
  notes.drop("a");
  notes.drop("made-up");
  const later = new Undelivered(env, "key");
  assert.deepEqual(later.notes, [{ text: "b", wake: true }, { text: "a" }]);
  assert.deepEqual(later.take(), [{ text: "b", wake: true }, { text: "a" }]);
  assert.deepEqual(notes.notes, []);
  writeFileSync(join(tasksPlace(env, "key"), "undelivered.json"), "{");
  assert.deepEqual(notes.notes, []);
});

/** Notes for each event of pi which of the two messages stand in the file of the conversation. One waits for the model, one is only shown. */
const WATCHER = `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
export default (pi) => {
  let sent = false, shown = false;
  const look = (name, ctx) => {
    const file = ctx.sessionManager.getSessionFile();
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    appendFileSync(process.env.SEEN, JSON.stringify([name, text.includes("made-up news"), text.includes("made-up note")]) + "\\n");
  };
  const say = (content, options) => pi.sendMessage({ customType: "agent-news", content, display: true }, options);
  for (const name of ["message_start", "turn_end", "agent_end"]) pi.on(name, async (_event, ctx) => look(name, ctx));
  pi.on("message_end", async ({ message }, ctx) => {
    look(message.content === "made-up news" ? "arrived" : "message_end", ctx);
    if (message.role !== "user" || sent) return;
    sent = true;
    say("made-up news", { triggerTurn: true, deliverAs: "followUp" });
  });
  pi.on("agent_settled", async (_event, ctx) => {
    if (shown) return;
    shown = true;
    setTimeout(() => (look("idle", ctx), say("made-up note", {}), look("told", ctx)), 100);
  });
};
`;

test("real pi: a message is written after the event of its arrival and before the next one, and one that starts nothing at once", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-delivery-")));
  mkdirSync(join(dir, "pi"));
  const model = await fakeModel([{ text: "One." }, { text: "Two." }]);
  const provider = { baseUrl: model.url, api: "openai-completions", apiKey: "made-up", models: [{ id: "fake" }] };
  writeFileSync(join(dir, "pi", "models.json"), JSON.stringify({ providers: { local: provider } }));
  writeFileSync(join(dir, "watcher.ts"), WATCHER);
  const seen = join(dir, "seen.jsonl");
  const pi = fileURLToPath(new URL("../node_modules/.bin/pi", import.meta.url));
  const child = spawn(pi, ["-ne", "-ns", "-nbt", "--no-mcp", "--no-approve", "-e", join(dir, "watcher.ts"), "--model", "local/fake", "--mode", "rpc"], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: join(dir, "pi"), PI_OFFLINE: "1", SEEN: seen },
    stdio: ["pipe", "ignore", "ignore"],
  });
  t.after(() => {
    child.kill("SIGKILL");
    model.close();
    rmSync(dir, { recursive: true, force: true });
  });
  child.stdin.write(`${JSON.stringify({ type: "prompt", message: "Begin." })}\n`);
  const looks = (): [string, boolean, boolean][] => (existsSync(seen) ? readFileSync(seen, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  await until(() => looks().some(([name]) => name === "told"));
  const all = looks();
  const at = all.findIndex(([name]) => name === "arrived");
  assert.equal(all[at]![1], false, "not when it arrives");
  assert.equal(all[at + 1]![1], true, `at the next event, ${all[at + 1]![0]}`);
  assert.deepEqual(all.slice(-2), [["idle", true, false], ["told", true, true]]);
});

test("real pi: news that only shows while shortening still counts as told and leaves later news in line", async (t) => {
  const r = rig();
  const model = await fakeModel([{ text: "A".repeat(200) }, { text: "B".repeat(200) }, { text: "Summary.", after: 2_500 }, { text: "Go." }, { text: "Handled." }]);
  const piDir = join(r.dir, "pi");
  mkdirSync(piDir);
  writeFileSync(join(piDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 10 } }));
  const provider = { baseUrl: model.url, api: "openai-completions", apiKey: "made-up", models: [{ id: "fake", contextWindow: 100_000, maxTokens: 1_000 }] };
  writeFileSync(join(piDir, "models.json"), JSON.stringify({ providers: { local: provider } }));
  const settings = join(r.dir, "settings.json");
  writeFileSync(settings, "{}");
  const scope = await openScope(r.env);
  await claimSpace(scope.claimDoc(), { terminal: "t1", pid: process.pid, token: "made-up", since: 1 }, async () => false);
  const place = tasksPlace(r.env, scope.key);
  const sessions = join(place, "conversations");
  mkdirSync(sessions, { recursive: true });
  const task = TaskFolder.create(place, { role: "coder", title: "work", folder: r.dir, models: [{ model: "local/fake" }], since: Date.now(), terminal: "t9" });
  task.order({ kind: "instruction", text: "first", at: Date.now() });
  task.note({ kind: "started", pid: process.pid, at: Date.now() });
  task.note({ kind: "took", order: 0, at: Date.now() });
  task.markSeen({ notes: 2, gone: false });
  const pi = fileURLToPath(new URL("../node_modules/.bin/pi", import.meta.url));
  const extension = fileURLToPath(new URL("../extensions/commander.ts", import.meta.url));
  const env: NodeJS.ProcessEnv = { ...process.env, ...r.env, ...handOver(scope.home, "made-up"), DOGR_COMMANDER_CONFIG: settings, DOGR_COMMANDER_BACKEND: "herdr", PI_CODING_AGENT_DIR: piDir, PI_OFFLINE: "1" };
  delete env.XDG_STATE_HOME;
  const child = spawn(pi, ["-ne", "-ns", "-nbt", "--no-mcp", "--no-approve", "--session-dir", sessions, "-e", extension, "--model", "local/fake", "--mode", "rpc"], {
    cwd: r.dir,
    env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  let out = "";
  child.stdout.on("data", (piece) => (out += piece));
  t.after(() => {
    child.kill("SIGKILL");
    model.close();
    r.remove();
  });
  for (const text of ["One", "Two"]) {
    child.stdin.write(`${JSON.stringify({ type: "prompt", message: `${text} ${"x".repeat(200)}` })}\n`);
    await until(() => out.includes("agent_settled"));
    out = "";
  }
  child.stdin.write(`${JSON.stringify({ id: "stop", type: "prompt", message: `/${STOP_ALL}` })}\n`);
  await until(() => out.includes("commander-stopped"));
  out = "";
  child.stdin.write(`${JSON.stringify({ id: "compact", type: "compact" })}\n`);
  await until(() => model.requests.length === 3);
  // While compaction runs `ctx.isIdle()` is false, although no turn is active and pi writes non-waking messages at once without emitting `message_end` to extensions.
  task.note({ kind: "report", report: { outcome: "done", summary: "first" }, at: Date.now() });
  task.note({ kind: "rest", why: "report", at: Date.now() });
  await until(() => out.includes('"command":"compact"') && task.seen().notes === 4);
  out = "";
  child.stdin.write(`${JSON.stringify({ type: "prompt", message: "Go on." })}\n`);
  await until(() => out.includes("agent_settled"));
  out = "";
  task.order({ kind: "instruction", text: "second", at: Date.now() });
  task.note({ kind: "took", order: task.orders().length - 1, at: Date.now() });
  task.note({ kind: "report", report: { outcome: "done", summary: "second" }, at: Date.now() });
  task.note({ kind: "rest", why: "report", at: Date.now() });
  await until(() => task.seen().notes === 7 && out.includes("agent_settled"));
  assert.equal(task.seen().untold, undefined, "both reports reached the conversation, so none may stay untold");
});

/** Keeps a run of the model going at the end of its tool call, also when it was interrupted, until the test lets it go on. */
const HOLDER = `
import { existsSync, writeFileSync } from "node:fs";
export default (pi) => pi.on("tool_result", async (_event, ctx) => {
  writeFileSync(process.env.HOLD + ".held", "");
  while (!existsSync(process.env.HOLD + ".go")) {
    if (ctx.signal?.aborted) writeFileSync(process.env.HOLD + ".stopped", "");
    await new Promise((next) => setTimeout(next, 20));
  }
});
`;

/** Runs its arguments in a terminal of their own, for the window of pi. */
const TERMINAL = "import pty, sys; pty.spawn(sys.argv[1:])";

/**
 * Starts a real pi with the commander and a scripted model whose first run holds at a tool call. Then an agent hands in a report, which
 * waits in the memory of pi, and the user stops everything.
 *
 * @param own - whether pi draws its own window, which throws the queue away when it is interrupted
 */
async function stoppedWhileHeld(t: TestContext, own: boolean) {
  const r = rig();
  const model = await fakeModel([{ tool: "space_status", args: {} }, { text: "Going on." }, { text: "Handled." }]);
  const piDir = join(r.dir, "pi");
  mkdirSync(piDir);
  const provider = { baseUrl: model.url, api: "openai-completions", apiKey: "made-up", models: [{ id: "fake", contextWindow: 100_000, maxTokens: 1_000 }] };
  writeFileSync(join(piDir, "models.json"), JSON.stringify({ providers: { local: provider } }));
  const settings = join(r.dir, "settings.json");
  writeFileSync(settings, "{}");
  const holder = join(r.dir, "holder.ts");
  writeFileSync(holder, HOLDER);
  const hold = join(r.dir, "hold");
  const scope = await openScope(r.env);
  await claimSpace(scope.claimDoc(), { terminal: "t1", pid: process.pid, token: "made-up", since: 1 }, async () => false);
  const place = tasksPlace(r.env, scope.key);
  const sessions = join(place, "conversations");
  mkdirSync(sessions, { recursive: true });
  const task = TaskFolder.create(place, { role: "coder", title: "work", folder: r.dir, models: [{ model: "local/fake" }], since: Date.now(), terminal: "t9" });
  /** The agent takes an instruction and hands in a report; waits until the commander has read of it. */
  const report = async () => {
    task.order({ kind: "instruction", text: "made-up", at: Date.now() });
    task.note({ kind: "took", order: task.orders().length - 1, at: Date.now() });
    task.note({ kind: "report", report: { outcome: "done", summary: "made-up" }, at: Date.now() });
    task.note({ kind: "rest", why: "report", at: Date.now() });
    const { length } = task.notes();
    await until(() => task.seen().notes === length);
  };
  task.note({ kind: "started", pid: process.pid, at: Date.now() });
  const env: NodeJS.ProcessEnv = { ...process.env, ...r.env, ...handOver(scope.home, "made-up"), DOGR_COMMANDER_CONFIG: settings, DOGR_COMMANDER_BACKEND: "herdr", PI_CODING_AGENT_DIR: piDir, PI_OFFLINE: "1", HOLD: hold, TERM: "xterm-256color" };
  delete env.XDG_STATE_HOME;
  const pi = fileURLToPath(new URL("../node_modules/.bin/pi", import.meta.url));
  const extension = fileURLToPath(new URL("../extensions/commander.ts", import.meta.url));
  const args = ["-ne", "-ns", "-nbt", "--no-mcp", "--no-approve", "--session-dir", sessions, "-e", extension, "-e", holder, "--model", "local/fake"];
  const child = own
    ? spawn("python3", ["-c", TERMINAL, pi, ...args], { cwd: r.dir, env, stdio: ["pipe", "pipe", "ignore"] })
    : spawn(pi, [...args, "--mode", "rpc"], { cwd: r.dir, env, stdio: ["pipe", "pipe", "ignore"] });
  let out = "";
  child.stdout.on("data", (piece) => (out += piece));
  t.after(() => {
    child.kill("SIGKILL");
    model.close();
    r.remove();
  });
  /** The user writes. */
  const write = async (message: string) => {
    if (!own) return void child.stdin.write(`${JSON.stringify({ type: "prompt", message })}\n`);
    child.stdin.write(message);
    // What comes in one piece with the key counts as pasted.
    await new Promise((next) => setTimeout(next, 300));
    child.stdin.write("\r");
  };
  /** The entries of the conversation. */
  const said = (): any[] => readdirSync(sessions).flatMap((name) => readFileSync(join(sessions, name), "utf8").trim().split("\n").map((line) => JSON.parse(line)));
  /** The news in it: whether each woke the model. */
  const news = () => said().filter(({ customType }) => customType === "agent-news").map(({ details }) => details.wake);
  await until(() => (own ? out.includes("commander of") : existsSync(sessions)));
  await write("Begin.");
  await until(() => existsSync(`${hold}.held`));
  await report();
  assert.deepEqual([news(), task.seen().untold !== undefined], [[], true], "it waits in the memory of pi");
  await write(`/${STOP_ALL}`);
  await until(() => existsSync(`${hold}.stopped`));
  /** The run ends. */
  const release = async () => {
    writeFileSync(`${hold}.go`, "");
    await until(() => said().some(({ customType }) => customType === "commander-stopped"));
  };
  return { task, model, report, write, news, release };
}

test("real pi: news that only shows while a turn runs stays out of it, and counts neither too early nor for older news", async (t) => {
  const { task, model, report, write, news, release } = await stoppedWhileHeld(t, false);
  const { untold } = task.seen();
  await report();
  assert.deepEqual([news(), task.seen().untold], [[], untold], "both wait in the memory of pi");
  await release();
  await until(() => news().length === 1);
  assert.deepEqual([news(), model.requests.length], [[false], 1], "the turn ended with it and cost no request");
  assert.deepEqual(task.seen().untold, untold, "the first one still waits");
  await write("Go on.");
  await until(() => task.seen().untold === undefined);
  assert.deepEqual(news(), [false, true]);
});

test("real pi: its own window throws the queue away when everything is stopped, and the news in it is shown again", async (t) => {
  const { task, model, news, release } = await stoppedWhileHeld(t, true);
  await release();
  await until(() => news().length === 1);
  assert.deepEqual([news(), task.seen().untold, model.requests.length], [[false], undefined, 1]);
});
