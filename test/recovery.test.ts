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
