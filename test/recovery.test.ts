// Runs the recovery in the real pi of node_modules, with a stand-in for the model.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { keepGoing } from "../src/recovery.ts";
import { type Answer, fakeModel } from "./fake-model.ts";
import { until } from "./fixture.ts";

/** Starts pi with two models and the given pauses, at first and later on, and closes everything after the test. */
async function session(t: TestContext, answers: Answer[], pauses: number[], slow = { every: 60_000, lasts: 60_000 }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-recovery-")));
  mkdirSync(join(dir, "pi"));
  const model = await fakeModel(answers);
  const provider = { baseUrl: model.url, api: "openai-completions", apiKey: "made-up", models: [{ id: "fake" }, { id: "second" }] };
  writeFileSync(join(dir, "pi", "models.json"), JSON.stringify({ providers: { local: provider } }));
  writeFileSync(join(dir, "pi", "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const extension = join(dir, "extension.ts");
  const list = JSON.stringify([{ model: "local/fake" }, { model: "local/second" }]);
  writeFileSync(extension, `import { keepGoing } from ${JSON.stringify(at("../src/recovery.ts"))};\nexport default (pi) => keepGoing(pi, () => ${list}, ${JSON.stringify(pauses)}, ${JSON.stringify(slow)});\n`);
  const child = spawn(at("../node_modules/.bin/pi"), ["-ne", "-ns", "-nbt", "--no-mcp", "--no-approve", "-e", extension, "--model", "local/fake", "--mode", "rpc"], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: join(dir, "pi"), PI_OFFLINE: "1" },
    stdio: ["pipe", "ignore", "pipe"],
  });
  /** What pi wrote about its own errors; shown with a failed test. */
  let errors = "";
  child.stderr!.on("data", (part) => (errors += part));
  t.after(() => {
    child.kill("SIGKILL");
    if (errors) t.diagnostic(errors.slice(0, 600));
    model.close();
    rmSync(dir, { recursive: true, force: true });
  });
  /** The models that were asked, in their order. */
  const asked = () => model.requests.map((request) => JSON.parse(request).model);
  return { model, asked, type: (message: string) => child.stdin.write(`${JSON.stringify({ type: "prompt", message })}\n`) };
}

test("next model: it sees the request and goes on", async (t) => {
  const { model, asked, type } = await session(t, [{ status: 400 }, { text: "Here I am." }], [50]);
  type("Build it.");
  await until(() => model.requests.length === 2);
  assert.deepEqual(asked(), ["fake", "second"]);
  assert.match(model.requests[1]!, /Build it\.[^]*note of dgrm, not a message of the user/);
  await sleep(300);
  assert.equal(model.requests.length, 2, "an answer ends the matter");
});

test("pause: all models are tried again, but not without end", async (t) => {
  const { model, asked, type } = await session(t, Array(99).fill({ status: 400 }), [50], { every: 200, lasts: 500 });
  type("Build it.");
  // The first round, the one after the pause, and at least one of the slow ones.
  await until(() => model.requests.length >= 6);
  await sleep(1_500);
  const count = model.requests.length;
  // Three slow rounds fit into the time, the last of them at its end; a fourth only when a timer comes a moment early.
  assert.ok(count <= 12, `${count} requests`);
  assert.deepEqual(asked().slice(0, 6), ["fake", "second", "fake", "second", "fake", "second"]);
  await sleep(600);
  assert.equal(model.requests.length, count);
});

/** A stand-in for pi with one model and the real pauses. The clock is the one of the test. */
function patient(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const handlers = new Map<string, (event: any, ctx?: any) => Promise<unknown>>();
  const notices: string[] = [];
  /** How often the model was asked to go on. */
  let tries = 0;
  const ctx = {
    model: { provider: "a", id: "one" },
    modelRegistry: { find: (provider: string, id: string) => ({ provider, id }) },
    ui: { notify: (text: string) => notices.push(text) },
  };
  keepGoing(
    {
      on: (name: string, handler: any) => handlers.set(name, handler),
      setModel: async (model: typeof ctx.model) => ((ctx.model = model), true),
      getThinkingLevel: () => "off",
      setThinkingLevel: () => {},
      sendMessage: () => (tries += 1),
    } as any,
    () => [{ model: "a/one" }, { model: "a/two" }],
  );
  const fire = async (name: string, event: object = {}) => handlers.get(name)!(event, ctx);
  /** One run, which fails or gets an answer. */
  const run = async (stopReason: "error" | "stop") => {
    await fire("agent_start");
    await fire("agent_end", { messages: [{ role: "assistant", stopReason, errorMessage: "away" }] });
    await fire("agent_settled", { aborted: false });
  };
  /** Both models fail, one after the other. */
  const round = async () => {
    await run("error");
    await run("error");
  };
  /** Lets minutes pass and tells how many tries they brought. */
  const pass = async (minutes: number) => {
    const before = tries;
    t.mock.timers.tick(minutes * 60_000);
    await new Promise((done) => setImmediate(done));
    return tries - before;
  };
  return { notices, fire, run, round, pass };
}

/** Uses up the first three pauses. */
async function wearOut(pi: ReturnType<typeof patient>) {
  await pi.round();
  for (const minutes of [1, 3, 10]) {
    assert.equal(await pi.pass(minutes), 1, `after ${minutes} minutes`);
    await pi.round();
  }
}

test("long pause: a model that comes back hours later is still asked, and the next failure begins with the short pauses", async (t) => {
  const pi = patient(t);
  await wearOut(pi);
  for (let at = 0; at < 6; at++) {
    assert.equal(await pi.pass(29), 0);
    assert.equal(await pi.pass(1), 1, `slow try ${at + 1}`);
    if (at < 5) await pi.round();
  }
  await pi.run("stop");
  assert.equal(await pi.pass(24 * 60), 0, "an answer ends the matter");
  await wearOut(pi);
});

test("long pause: it ends after 24 hours, and only its begin and its end are told", async (t) => {
  const pi = patient(t);
  await wearOut(pi);
  const slow = pi.notices.length;
  assert.match(pi.notices.at(-1)!, /every 30 minutes for up to 24 hours/);
  for (let at = 0; at < 48; at++) {
    assert.equal(pi.notices.length, slow, "nothing is told in between");
    assert.equal(await pi.pass(30), 1, `slow try ${at + 1}`);
    await pi.round();
  }
  assert.equal(pi.notices.length, slow + 1);
  assert.match(pi.notices.at(-1)!, /24 hours.*Write a message/);
  assert.equal(await pi.pass(48 * 60), 0);
});

test("long pause: news of agents that fail in between neither use it up nor make it longer", async (t) => {
  const pi = patient(t);
  await wearOut(pi);
  for (let at = 1; at < 24 * 6; at++) {
    assert.equal(await pi.pass(10), 0);
    // The run of the news takes the place of the try that waits.
    await pi.round();
  }
  assert.doesNotMatch(pi.notices.at(-1)!, /Write a message to go on/);
  assert.equal(await pi.pass(10), 1, "the last try is at the end of the 24 hours");
  await pi.round();
  assert.match(pi.notices.at(-1)!, /Write a message to go on/);
  assert.equal(await pi.pass(48 * 60), 0);
});

test("long pause: a message of the user ends it at once", async (t) => {
  const pi = patient(t);
  await wearOut(pi);
  await pi.fire("input", { source: "interactive" });
  assert.equal(await pi.pass(24 * 60), 0);
  await wearOut(pi);
});

test("pause: a message of the user comes first", async (t) => {
  const { model, type } = await session(t, [{ status: 400 }, { status: 400 }, { text: "Yes." }], [1_500]);
  type("Build it.");
  await until(() => model.requests.length === 2);
  await sleep(300);
  type("Are you there?");
  await until(() => model.requests.length === 3);
  assert.match(model.requests[2]!, /Are you there/);
  await sleep(1_800);
  assert.equal(model.requests.length, 3);
});

test("back: a message of the user goes to the preferred model again", async (t) => {
  const { model, asked, type } = await session(t, [{ status: 400 }, { text: "Done." }, { text: "Yes." }], [50]);
  type("Build it.");
  await until(() => model.requests.length === 2);
  await sleep(300);
  type("And now?");
  await until(() => model.requests.length === 3);
  assert.deepEqual(asked(), ["fake", "second", "fake"]);
});

/** A stand-in for pi whose model the test can change, as the user does with `/model`, and whose preferred model can be away. */
function switchable() {
  const handlers = new Map<string, (event: any, ctx?: any) => Promise<unknown>>();
  const ctx = { model: { provider: "a", id: "main" }, modelRegistry: { find: (provider: string, id: string) => ({ provider, id }) }, ui: { notify: () => {} } };
  const state = { thinking: "high", away: false };
  /** The models of the settings, which a test can change as the user does. */
  const list = [{ model: "a/main" }, { model: "a/spare" }];
  keepGoing(
    {
      on: (name: string, handler: any) => handlers.set(name, handler),
      setModel: async (model: typeof ctx.model) => {
        if (state.away && model.id === "main") return false;
        ctx.model = model;
        state.thinking = "off";
        return true;
      },
      getThinkingLevel: () => state.thinking,
      setThinkingLevel: (level: string) => (state.thinking = level),
      sendMessage: () => {},
    } as any,
    () => list,
    [10],
  );
  const fire = async (name: string, event: object) => handlers.get(name)!(event, ctx);
  /** One run whose model fails. */
  const fail = async () => {
    await fire("agent_end", { messages: [{ role: "assistant", stopReason: "error", errorMessage: "away" }] });
    await fire("agent_settled", { aborted: false });
  };
  /** A message of the user; with `streamingBehavior` one that is put into a running run. */
  const say = (more: object = {}) => fire("input", { source: "interactive", ...more });
  return { ctx, state, list, fail, say };
}

test("back: a model the user set in the window since is the one to go back to, also when it is the fallback in use", async () => {
  for (const [set, expected] of [["a/new", "new"], ["a/spare", "spare"]] as const) {
    const pi = switchable();
    await pi.fail();
    pi.list.unshift({ model: set });
    await pi.say();
    assert.equal(pi.ctx.model.id, expected, set);
  }
});

test("back: not in the middle of a run, and with the thinking level of before", async () => {
  const pi = switchable();
  await pi.fail();
  assert.equal(pi.ctx.model.id, "spare");
  await pi.say({ streamingBehavior: "steer" });
  assert.equal(pi.ctx.model.id, "spare");
  await pi.say();
  assert.deepEqual([pi.ctx.model.id, pi.state.thinking], ["main", "high"]);
});

test("back: a model the user chose since stays, and one that cannot be used now is tried with the next message", async () => {
  const pi = switchable();
  await pi.fail();
  pi.ctx.model = { provider: "a", id: "chosen" };
  await pi.say();
  assert.equal(pi.ctx.model.id, "chosen");
  // The chosen model fails too, so that is the one to come back to from now on.
  await pi.fail();
  assert.equal(pi.ctx.model.id, "main");
  await pi.say();
  assert.equal(pi.ctx.model.id, "chosen");
  pi.ctx.model = { provider: "a", id: "main" };
  await pi.fail();
  pi.state.away = true;
  await pi.say();
  assert.equal(pi.ctx.model.id, "spare");
  pi.state.away = false;
  await pi.say();
  assert.equal(pi.ctx.model.id, "main");
});

/** A stand-in for pi whose switch to another model takes until the test lets it end. */
function slow() {
  const handlers = new Map<string, (event: any, ctx?: any) => Promise<unknown>>();
  const sent: unknown[] = [];
  /** Ends the switch that is under way. */
  let done: (() => void) | undefined;
  let switching = 0;
  keepGoing(
    {
      on: (name: string, handler: any) => handlers.set(name, handler),
      setModel: () => new Promise<boolean>((resolve) => ((switching += 1), (done = () => resolve(true)))),
      getThinkingLevel: () => "off",
      setThinkingLevel: () => {},
      sendMessage: (message: unknown) => sent.push(message),
    } as any,
    () => [{ model: "a/one" }],
    [10],
  );
  const ctx = { model: { provider: "a", id: "one" }, modelRegistry: { find: () => ({}) }, ui: { notify: () => {} } };
  const fire = async (name: string, event: object = {}) => handlers.get(name)!(event, ctx);
  return { fire, sent, switching: () => switching, done: () => done!() };
}

test("pause: what happens while the retry switches the model makes it needless", async () => {
  for (const [name, event] of [["input", { source: "interactive" }], ["agent_start", {}], ["session_shutdown", {}]] as const) {
    const pi = slow();
    await pi.fire("agent_end", { messages: [{ role: "assistant", stopReason: "error", errorMessage: "away" }] });
    await pi.fire("agent_settled", { aborted: false });
    await until(() => pi.switching() === 1);
    await pi.fire(name, event);
    pi.done();
    await sleep(20);
    assert.deepEqual(pi.sent, [], name);
  }
});
