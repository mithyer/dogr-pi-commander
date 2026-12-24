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

/** Starts pi with two models and the given pauses, and closes everything after the test. */
async function session(t: TestContext, answers: Answer[], pauses: number[]) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-recovery-")));
  mkdirSync(join(dir, "pi"));
  const model = await fakeModel(answers);
  const provider = { baseUrl: model.url, api: "openai-completions", apiKey: "made-up", models: [{ id: "fake" }, { id: "second" }] };
  writeFileSync(join(dir, "pi", "models.json"), JSON.stringify({ providers: { local: provider } }));
  writeFileSync(join(dir, "pi", "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const extension = join(dir, "extension.ts");
  const list = JSON.stringify([{ model: "local/fake" }, { model: "local/second" }]);
  writeFileSync(extension, `import { keepGoing } from ${JSON.stringify(at("../src/recovery.ts"))};\nexport default (pi) => keepGoing(pi, () => ${list}, ${JSON.stringify(pauses)});\n`);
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
  const { model, asked, type } = await session(t, Array(9).fill({ status: 400 }), [50]);
  type("Build it.");
  await until(() => model.requests.length === 4);
  await sleep(400);
  assert.deepEqual(asked(), ["fake", "second", "fake", "second"]);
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
