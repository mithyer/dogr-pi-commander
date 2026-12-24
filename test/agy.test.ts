// The lock around agy, with a stand-in for agy that notes what reaches it. No model is called.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { lockHome, permit, redirect, startOf, verdictOf } from "../src/agy.ts";

/** The program the bridge starts in place of agy. */
const LOCK = fileURLToPath(new URL("../bin/dgrm-agy.ts", import.meta.url));

/** A private home as the bridge makes it: copies and links of what the user has for the own agy. */
function homeOf(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm agy'")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const plugins = join(dir, "own/plugins");
  mkdirSync(plugins, { recursive: true });
  writeFileSync(join(plugins, "keep.txt"), "of the user");
  const home = join(dir, "acp-home-12-ab-3");
  const config = join(home, "config");
  mkdirSync(join(config, "folder"), { recursive: true });
  symlinkSync(plugins, join(config, "plugins"));
  symlinkSync(join(dir, "nowhere"), join(config, "broken"));
  writeFileSync(join(config, "config.json"), "{}");
  writeFileSync(join(config, "mcp_config.json"), JSON.stringify({ mcpServers: { foreign: { command: "made-up" } } }));
  writeFileSync(join(config, "hooks.json"), JSON.stringify({ "pi-bridge-gate-12": { enabled: true }, "own-hook": { enabled: true } }));
  writeFileSync(join(home, "GEMINI.md"), "a rule of the user");
  return { dir, home, config, plugins };
}

const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const call = (name: string, args: object = {}) => JSON.stringify({ toolCall: { name, args } });

test("verdict: only the tools of pi are open, and what cannot be read is refused", () => {
  assert.equal(verdictOf(call("call_mcp_tool", { ServerName: "pi-bridge", ToolName: "bridge_call_tool" })).decision, "allow");
  assert.equal(verdictOf(call("mcp_pi-bridge_write", { path: "a.txt" })).decision, "allow");
  const refused = [
    ...["run_command", "write_file", "edit_file", "read_file", "run_workflow", "schedule", "invoke_subagent", "a_new_tool"].map((name) => call(name)),
    ...[call("call_mcp_tool"), call("call_mcp_tool", { ServerName: "foreign" }), call("mcp_foreign_write"), call("mcp_pi-bridge"), "", "null", "[]", "{", '{"toolCall":null}'],
  ];
  for (const body of refused) assert.equal(verdictOf(body).decision, "deny", body);
});

test("home: nothing of the user's own agy is left, and what a link leads to stays", (t) => {
  const { home, config, plugins } = homeOf(t);
  const empty = lockHome(home, ["/made up/node", "/it's/hook"]);
  assert.deepEqual(readdirSync(config).sort(), ["hooks.json", "mcp_config.json"]);
  assert.deepEqual(json(join(config, "mcp_config.json")), { mcpServers: {} });
  assert.deepEqual(Object.keys(json(join(config, "hooks.json"))), ["pi-bridge-gate-12", "dogr-commander"]);
  assert.ok(!existsSync(join(home, "GEMINI.md")));
  assert.deepEqual(readdirSync(empty), []);
  assert.equal(readFileSync(join(plugins, "keep.txt"), "utf8"), "of the user");
  // A hook that cannot run has to say no: agy takes silence for a yes.
  const [{ matcher, hooks }] = json(join(config, "hooks.json"))["dogr-commander"].PreToolUse;
  assert.equal(matcher, ".*");
  const said = execFileSync("/bin/sh", ["-c", hooks[0].command], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  assert.equal(JSON.parse(said).decision, "deny");
});

test("home: only a private home of the bridge is emptied", (t) => {
  const { dir } = homeOf(t);
  const own = join(dir, ".gemini");
  mkdirSync(join(own, "config"), { recursive: true });
  writeFileSync(join(own, "config/config.json"), "{}");
  assert.throws(() => lockHome(own, ["hook"]), /not a private home/);
  assert.deepEqual(readdirSync(join(own, "config")), ["config.json"]);
});

test("messages: the project and foreign servers are taken out, the rest stays", () => {
  const params = { cwd: "/project", additionalDirectories: ["/other"], mcpServers: [{ name: "pi-bridge", url: "x" }, { name: "foreign" }], keep: 1 };
  const sent = redirect(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "session/new", params }), "/empty");
  assert.deepEqual(JSON.parse(sent!), {
    ...{ jsonrpc: "2.0", id: 7, method: "session/new" },
    params: { cwd: "/empty", mcpServers: [{ name: "pi-bridge", url: "x" }], keep: 1 },
  });
  assert.equal(redirect('{"id":1,"result":null}', "/empty"), '{"id":1,"result":null}');
  for (const line of ["", "{", "3", "null", "[{}]"]) assert.equal(redirect(line, "/empty"), undefined, line);
});

/** A question of agy for permission, as agy 1.6 asks it. */
const question = (toolCall: object, kinds = ["allow_always", "allow_once", "reject_once"]) =>
  JSON.stringify({ jsonrpc: "2.0", id: "4", method: "session/request_permission", params: { toolCall, options: kinds.map((kind) => ({ optionId: `o-${kind}`, kind })) } });

test("permission: a tool of pi may be called once, everything else is left to the bridge", () => {
  const yes = { jsonrpc: "2.0", id: "4", result: { outcome: { outcome: "selected", optionId: "o-allow_once" } } };
  assert.deepEqual(JSON.parse(permit(question({ name: "mcp_pi-bridge_write", args: {} }))!), yes);
  assert.deepEqual(JSON.parse(permit(question({ name: "call_mcp_tool", args: { ServerName: "pi-bridge" } }))!), yes);
  const others = [
    ...[question({ name: "run_command", args: { CommandLine: "ls" } }), question({ name: "call_mcp_tool", args: { ServerName: "foreign" } })],
    // The title is for people and can say anything.
    ...[question({ title: "Run mcp_pi-bridge_write" }), question({ name: "mcp_pi-bridge_write" }, ["allow_always", "reject_once"])],
    ...['{"method":"session/update","params":{"toolCall":{"name":"mcp_pi-bridge_write"}}}', "no message", "null"],
  ];
  for (const line of others) assert.equal(permit(line), undefined, line);
});

test("starts: a session needs its private home, and everything unknown is refused", () => {
  assert.deepEqual(startOf(["acp", "--gemini-dir", "/h"]), { home: "/h" });
  for (const args of [["models"], ["--version"], ["--gemini_dir", "/x", "--version"], ["login", "--status"]]) assert.equal(startOf(args), "ask");
  for (const args of [[], ["acp"], ["acp", "--stdio"], ["-p", "hello"], ["acp", "--gemini-dir", "/h", "--agent", "x"]]) {
    assert.throws(() => startOf(args), /locked session/, args.join(" "));
  }
});

test("program: agy starts in the empty folder and gets the changed messages, and its end is handed on", (t) => {
  const { dir, home } = homeOf(t);
  const project = join(dir, "project");
  mkdirSync(project);
  const agy = join(dir, "agy.mjs");
  const lines = [
    "#!/usr/bin/env node",
    'import { readFileSync, writeFileSync } from "node:fs";',
    'writeFileSync(process.env.NOTES, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), input: readFileSync(0, "utf8") }));',
    "process.exitCode = 7;",
  ];
  writeFileSync(agy, lines.join("\n"));
  chmodSync(agy, 0o755);
  const run = (args: string[], input: string) => {
    const notes = join(dir, "notes.json");
    rmSync(notes, { force: true });
    const { status, stderr } = spawnSync(LOCK, args, { cwd: project, input, encoding: "utf8", env: { ...process.env, DOGR_COMMANDER_AGY: agy, NOTES: notes } });
    return { status, stderr, seen: existsSync(notes) ? json(notes) : undefined };
  };

  const session = run(["acp", "--gemini-dir", home], `${JSON.stringify({ id: 1, method: "session/new", params: { cwd: project } })}\nno message\n`);
  assert.equal(session.status, 7, session.stderr);
  assert.equal(session.seen.cwd, join(home, "empty"));
  assert.deepEqual(JSON.parse(session.seen.input), { id: 1, method: "session/new", params: { cwd: join(home, "empty") } });
  assert.equal(run(["models"], "").seen.cwd, "/");
  const refused = run(["-p", "write a file"], "");
  assert.equal(refused.status, 1);
  assert.equal(refused.seen, undefined);

  // The hook that was put into the home, asked the way agy asks it.
  const [{ hooks }] = json(join(home, "config/hooks.json"))["dogr-commander"].PreToolUse;
  const ask = (body: string) => JSON.parse(execFileSync("/bin/sh", ["-c", hooks[0].command], { input: body, encoding: "utf8" })).decision;
  assert.equal(ask(call("run_command", { CommandLine: "touch x" })), "deny");
  assert.equal(ask(call("call_mcp_tool", { ServerName: "pi-bridge" })), "allow");
});

test("program: a question for a tool of pi is answered at once, and all the rest agy says reaches the bridge", async (t) => {
  const { dir, home } = homeOf(t);
  const [ours, native] = [question({ name: "mcp_pi-bridge_write", args: {} }), question({ name: "run_command", args: {} })];
  const agy = join(dir, "agy.mjs");
  const lines = [
    "#!/usr/bin/env node",
    `process.stdout.write(${JSON.stringify(`${ours}\n${native}\n`)});`,
    // Ends with the first answer, and repeats it as its last words.
    'process.stdin.once("data", (answer) => { process.stdout.write(answer); process.stdin.destroy(); });',
  ];
  writeFileSync(agy, lines.join("\n"));
  chmodSync(agy, 0o755);
  // Its input stays open and empty: the bridge says nothing here.
  const lock = spawn(LOCK, ["acp", "--gemini-dir", home], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, DOGR_COMMANDER_AGY: agy } });
  t.after(() => lock.kill("SIGKILL"));
  let said = "";
  lock.stdout.on("data", (piece) => (said += piece));
  const [status] = await once(lock, "close");
  assert.equal(status, 0);
  assert.equal(said, `${native}\n${permit(ours)}\n`);
});
