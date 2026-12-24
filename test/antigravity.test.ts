// When the extension with the models of Antigravity comes along, and with which switches.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { bridgeFor, findBridge } from "../src/antigravity.ts";
import { judge } from "../src/guard.ts";
import { agentCommand, piArguments } from "../src/launch.ts";
import { writeSettings } from "../src/roles.ts";

/** An empty home, a way to put the extension into it and one to switch it on. */
function home(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-bridge-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const extension = join(dir, ".pi/agent/npm/node_modules/@estebanforge/pi-antigravity-bridge");
  const install = () => {
    mkdirSync(extension, { recursive: true });
    writeFileSync(join(extension, "package.json"), "{}");
  };
  const file = join(dir, "settings.json");
  return { env: { HOME: dir, DOGR_COMMANDER_CONFIG: file }, extension, install, turn: (antigravity: boolean) => writeSettings(file, { antigravity }) };
}

test("find: only when it is installed, always behind the lock", (t) => {
  const { env, extension, install } = home(t);
  assert.equal(findBridge(env), undefined);
  install();
  const bridge = findBridge(env)!;
  assert.equal(bridge.extension, extension);
  assert.ok(statSync(bridge.env.AGY_BIN!).mode & 0o100, "the lock has to be a program");
  assert.equal(bridge.env.DOGR_COMMANDER_AGY, "agy");
  assert.equal(findBridge({ ...env, AGY_BIN: "/own/agy" })!.env.DOGR_COMMANDER_AGY, "/own/agy");
  // The commander's environment names the lock as agy already; the lock must not start itself.
  assert.equal(findBridge({ ...env, ...bridge.env })!.env.DOGR_COMMANDER_AGY, "agy");
});

test("agents: it comes along for a model that needs it, and only when it is switched on", (t) => {
  const { env, install, turn } = home(t);
  const [agy, other] = [{ model: "antigravity/gemini-made-up" }, { model: "a/b" }];
  assert.equal(bridgeFor([other], env), undefined);
  assert.throws(() => bridgeFor([agy], env), /not switched them on/);
  // As a backup it is skipped, the work can begin with the first model.
  assert.equal(bridgeFor([other, agy], env), undefined);
  turn(true);
  assert.throws(() => bridgeFor([agy], env), /not installed/);
  install();
  assert.ok(bridgeFor([agy], env));
  assert.ok(bridgeFor([other, agy], env));
  assert.equal(bridgeFor([other], env), undefined);
  turn(false);
  assert.throws(() => bridgeFor([agy], env), /not switched them on/);
});

test("start: the extension is loaded before ours, with its text, and an agent gets the switches and the tools of its gate", (t) => {
  const { env, extension, install } = home(t);
  install();
  const bridge = findBridge(env)!;
  const args = piArguments("/x.ts", "/p.md", "/s", [], bridge);
  assert.deepEqual(args.slice(args.indexOf("-e"), args.indexOf("-e") + 4), ["-e", extension, "-e", "/x.ts"]);
  assert.ok(statSync(bridge.prompt).isFile());
  assert.equal(args[args.indexOf("--append-system-prompt") + 1], bridge.prompt);
  const command = agentCommand({ pi: "pi", extension: "/w.ts", prompts: ["/a.md"], role: "coder", task: "/t", choice: { model: "antigravity/x" }, bridge }, env);
  const program = command.indexOf("pi");
  for (const [name, value] of Object.entries(bridge.env)) assert.ok(command.slice(0, program).includes(`${name}=${value}`), name);
  assert.deepEqual(command.slice(command.indexOf("-e"), command.indexOf("-e") + 4), ["-e", extension, "-e", "/w.ts"]);
  assert.deepEqual(command.filter((_, at) => command[at - 1] === "--append-system-prompt"), ["/a.md", bridge.prompt]);
  const tools = command[command.indexOf("--tools") + 1]!.split(",");
  for (const tool of bridge.tools) {
    assert.ok(tools.includes(tool), tool);
    // Named for pi only: the guard of the agent still refuses them.
    assert.ok("refuse" in judge(tool, {}, { role: "coder", folder: "/f" })!, tool);
  }
});
