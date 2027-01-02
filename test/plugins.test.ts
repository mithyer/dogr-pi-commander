// The plugins of the user's pi: which there are, who gets them, and what their tools may do.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { pathToFileURL } from "node:url";
import type { Work } from "../src/guard.ts";
import { agentCommand, piArguments } from "../src/launch.ts";
import { HandedOn, type Plugin, devicesOf, installedPlugins, judgePlugin, listCall, pluginOf, pluginsFor, repeatOf } from "../src/plugins.ts";
import { readSettings, writeSettings } from "../src/roles.ts";

/** A home whose pi names these packages, of which those in `there` are really installed. */
function home(t: TestContext, packages: unknown, there: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-plugins-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agent = join(dir, ".pi", "agent");
  for (const path of there) mkdirSync(join(agent, path), { recursive: true });
  mkdirSync(agent, { recursive: true });
  writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages }));
  const file = join(dir, "settings.json");
  return { agent, file, env: { HOME: dir, DOGR_COMMANDER_CONFIG: file } };
}

const NPM = "npm/node_modules";

test("installed: the packages of pi that are there, without their versions", (t) => {
  const { env, agent } = home(
    t,
    [
      "npm:pi-web-access",
      "npm:@made-up/tool@1.2.3",
      { source: "npm:with-options", extensions: [] },
      "git:github.com/owner/one@v1",
      "https://github.com/owner/two.git",
      "../../own-plugin",
      // Not there, twice there, with a switch of its own, and forms that nobody knows.
      ...["npm:gone", "npm:pi-web-access@2", "npm:@estebanforge/pi-antigravity-bridge", "git:../../evil", "strange", 3, null],
    ],
    [
      ...[`${NPM}/pi-web-access`, `${NPM}/@made-up/tool`, `${NPM}/with-options`, `${NPM}/@estebanforge/pi-antigravity-bridge`],
      ...["git/github.com/owner/one", "git/github.com/owner/two", "../../own-plugin"],
    ],
  );
  const found = installedPlugins(env);
  assert.deepEqual(found.map(({ id, name }) => [id, name]), [
    ["npm:pi-web-access", "pi-web-access"],
    ["npm:@made-up/tool", "@made-up/tool"],
    ["npm:with-options", "with-options"],
    ["git:github.com/owner/one", "one"],
    ["git:github.com/owner/two", "two"],
    ["../../own-plugin", "own-plugin"],
  ]);
  assert.equal(found[0]!.folder, join(agent, NPM, "pi-web-access"));
  assert.match(found[0]!.note, /without asking/);
  assert.match(found[1]!.note, /Not tried/);
  assert.deepEqual(found[1]!.free, {});
  assert.deepEqual(installedPlugins({ HOME: join(agent, "nowhere") }), []);
});

test("switched on: nobody gets a plugin by itself, and the commander and its agents have a switch each", (t) => {
  const { env, file } = home(t, ["npm:one", "npm:two"], [`${NPM}/one`, `${NPM}/two`]);
  const names = () => (["commander", "agents"] as const).map((who) => pluginsFor(who, env).map(({ name }) => name));
  assert.deepEqual(names(), [[], []]);
  writeSettings(file, { plugins: { "npm:one": { agents: true } } });
  writeSettings(file, { plugins: { "npm:two": { commander: true, agents: true } } });
  assert.deepEqual(names(), [["two"], ["one", "two"]]);
  // One that is not installed is no reason to fail.
  writeSettings(file, { plugins: { "npm:gone": { agents: true }, "npm:two": { commander: false } } });
  assert.deepEqual(names(), [[], ["one", "two"]]);
  // What is off everywhere leaves nothing behind.
  writeSettings(file, { plugins: { "npm:gone": { agents: false }, "npm:two": { agents: false } } });
  assert.deepEqual(readSettings(file).plugins, { "npm:one": { agents: true } });
  for (const plugins of [[], { "npm:one": true }, { "npm:one": { agents: "yes" } }, { "npm:one": { planner: true } }]) {
    assert.throws(() => writeSettings(file, { plugins }), JSON.stringify(plugins));
  }
});

/** A work folder that is not below the folder for temporary files. */
const work: Work = { role: "coder", folder: "/made-up/app", state: "/made-up/state", pi: "/made-up/pi" };

/** Says what happens to a call of a plugin's tool: `run`, `ask` or `refuse`. */
const outcome = (plugin: Plugin, tool: string, input: Record<string, unknown> = {}, by = work) => {
  const verdict = judgePlugin(plugin, tool, input, by);
  return !verdict ? "run" : "ask" in verdict ? "ask" : "refuse";
};

test("judge: tools that were tried run, unless a call goes further than the search or the page", (t) => {
  const { env } = home(t, ["npm:pi-web-access", "npm:@ff-labs/pi-fff"], [`${NPM}/pi-web-access`, `${NPM}/@ff-labs/pi-fff`]);
  const [web, files] = installedPlugins(env) as [Plugin, Plugin];
  assert.equal(outcome(web, "web_search", { queries: ["git push"] }), "run");
  assert.equal(outcome(web, "web_search", { query: "a", workflow: "summary-review" }), "ask");
  assert.equal(outcome(web, "fetch_content", { url: "https://example.com/a.pdf" }), "run");
  assert.equal(outcome(web, "fetch_content", { url: "https://example.com", auth: true }), "ask");
  for (const path of ["/made-up/app/a.pdf", "./a.pdf", " ../a.mp4", "file:///made-up/a.pdf", "~/a.pdf"]) {
    assert.equal(outcome(web, "fetch_content", { urls: ["https://example.com", path] }), "ask", path);
  }
  for (const path of ["~/.ssh/id_made_up", `file://${homedir()}/.ssh/id_made_up`, "/made-up/pi/auth.json"]) {
    assert.equal(outcome(web, "fetch_content", { url: path }), "refuse", path);
  }
  // A tool of the same plugin that nobody tried.
  assert.equal(outcome(web, "web_enable"), "ask");

  for (const path of [undefined, "", "src/", "*.ts", "src/**/*.cc", "{src,lib}/**"]) assert.equal(outcome(files, "ffgrep", { pattern: "a", path }), "run", String(path));
  for (const path of ["../other/**", "/etc/*", "~/Documents"]) assert.equal(outcome(files, "fffind", { pattern: "a", path }), "ask", path);
  assert.equal(outcome(files, "ffgrep", { pattern: "a", path: "~/.ssh/*" }), "refuse");
});

test("context-mode: a shell command counts like one of the agent's own shell, also in a folder below the top", (t) => {
  const { env } = home(t, ["npm:context-mode"], [`${NPM}/context-mode`]);
  const [plugin] = installedPlugins(env) as [Plugin];
  const planner: Work = { ...work, role: "planner" };
  const run = (code: string, more: object = {}, by = work) => outcome(plugin, "ctx_execute", { language: "shell", code, ...more }, by);
  assert.deepEqual([run("npm test"), run("curl https://example.com"), run("git push")], ["run", "ask", "refuse"]);
  assert.deepEqual([run("git log -3", {}, planner), run("npm test", {}, planner), run("git push", {}, planner)], ["run", "ask", "refuse"]);
  // Whoever decides hears that a planner would change files, or that nobody can tell.
  for (const [language, code] of [["shell", "touch a"], ["shell", "npm test"], ["python", "print(1)"]]) {
    const verdict = judgePlugin(plugin, "ctx_execute", { language, code }, { ...planner, plan: "/made-up/state/p1/plan.md" });
    assert.ok(verdict && "ask" in verdict && verdict.writes, code);
  }
  const withFile = (file: string) => run("wc -l < $CTX_FILE", { file });
  assert.deepEqual(["a.txt", "../b.txt", join(homedir(), ".ssh/id_made_up")].map(withFile), ["run", "ask", "refuse"]);
  assert.equal(run("npm test", { background: true }), "ask");
  // Another language is no shell: `a > b` writes nothing there, but nobody can tell what the code does.
  assert.equal(run("print(a > b)", { language: "python" }, planner), "ask");
  assert.equal(run("git push", { language: "fish" }), "refuse");
  // The user can allow a language until the commander restarts, and it is the same as its program in a shell.
  const allowed = { tools: {}, commands: [], folders: [], programs: [] as string[] };
  const own: Work = { ...planner, allowed };
  const verdict = judgePlugin(plugin, "ctx_execute", { language: "python", code: "print(1)" }, own);
  assert.deepEqual(verdict && "ask" in verdict && verdict.session, [{ program: "python" }]);
  allowed.programs.push("python");
  assert.deepEqual([run("print(1)", { language: "python" }, own), run("python3 -c 1", {}, own), run("1", { language: "javascript" }, own)], ["run", "run", "ask"]);
  // The other parts of the call count all the same.
  assert.equal(run("import os; os.system('git push')", { language: "python" }, own), "refuse");
  assert.equal(run("print(1)", { language: "python", background: true }, own), "ask");
  assert.equal(run("print(1)", { language: "python", file: join(homedir(), ".ssh/id_made_up") }, own), "refuse");
  const batch = (...commands: string[]) => outcome(plugin, "ctx_batch", { commands, queries: ["a"] });
  assert.equal(batch("ls", "git log"), "run");
  assert.equal(batch("ls", "curl example.com"), "ask");
  assert.equal(batch("curl example.com", "git push"), "refuse");

  // What the agent kept itself is free, the user's other sessions are not.
  const searches = [{ scope: "session" }, { scope: "project" }, {}].map((input) => outcome(plugin, "ctx_search", input));
  assert.deepEqual(searches, ["run", "refuse", "refuse"]);
  assert.deepEqual([{}, { seq: 3 }, { session: "x" }].map((input) => outcome(plugin, "ctx_resume", input)), ["run", "run", "ask"]);
  assert.equal(outcome(plugin, "ctx_purge", { project: true }), "ask");

  // The plugin runs commands at the top of the repository. From there `b.txt` is not in the work folder.
  const top = mkdtempSync(join(homedir(), ".dgrm-test-"));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  mkdirSync(join(top, ".git"));
  mkdirSync(join(top, "part"));
  const below: Work = { ...work, folder: join(top, "part") };
  assert.deepEqual([run("cat part/a.txt", { file: "part/a.txt" }, below), run("ls", { file: "b.txt" }, below)], ["run", "ask"]);
  assert.equal(run("rm ../b.txt", {}, below), "refuse");
});

/** Scripts that only read and write files, and name commands in their texts. */
const HARMLESS = [
  ["python", 's = "`dgrm`"'],
  ["python", "def f(hc):\n    \"\"\"Like `git push` and `sudo x`.\"\"\"\n    print(hc)\n    return f\"{hc!r} `dgrm` {d['a']}\""],
  ["python", 'text = open("bin/dgrm").read()\nopen("a.md", "w").write("""\ngit push\n""")'],
  ["javascript", 'const s = a.replace(/["\'`]dgrs (\\w+)/g, (_all, b) => `${b} \\`dgrm\\``);\nconst m = /`git push`/.exec(s);'],
  ["typescript", 'const hc = (a: number) => a / 2;\nconsole.log(hc(1), "`git push`");'],
] as const;

/** Code that starts what nobody may allow, or names a key. */
const HARMFUL = [
  ["python", 'import os\nos.system("git push")'],
  ["python", 'import subprocess\nsubprocess.run(["dgrs", "shell", "ls"], check=True)'],
  ["python", 'import subprocess\nsubprocess.run(f"git push {remote}", shell=True)'],
  ["javascript", 'import { execSync } from "node:child_process";\nexecSync("git push");'],
  ["typescript", 'import * as cp from "node:child_process";\ncp.spawnSync("git", ["push"]);'],
  ["python", 'print(open("~/.ssh/id_made_up").read())'],
  ["javascript", 'readFileSync("~/.ssh/id_made_up")'],
] as const;

test("code: words in a script are no commands, and what it starts counts for every role, also when the user allowed the language", (t) => {
  const { env } = home(t, ["npm:context-mode"], [`${NPM}/context-mode`]);
  const [plugin] = installedPlugins(env) as [Plugin];
  const allowed = { tools: {}, commands: [], folders: [], programs: ["python", "node"] };
  const commander: Work = { ...work, role: "planner", allowed };
  const agents: Work[] = [work, { ...work, role: "debugger" }, { ...work, role: "planner", plan: "/made-up/state/p1/plan.md" }];
  const run = (language: string, code: string, by = work) => outcome(plugin, "ctx_execute", { language, code }, by);
  for (const [language, code] of HARMLESS) {
    for (const by of agents) assert.equal(run(language, code, by), "ask", code);
    assert.equal(run(language, code, commander), "run", code);
  }
  for (const [language, code] of HARMFUL) for (const by of [...agents, commander]) assert.equal(run(language, code, by), "refuse", code);
  // A command follows the rules of the role, whatever was allowed for the language.
  const git = (...words: string[]) => `import subprocess\nsubprocess.run(${JSON.stringify(["git", ...words])})`;
  assert.deepEqual([run("python", git("log"), commander), run("python", git("fetch"), commander), run("python", git("commit"), commander)], ["run", "ask", "refuse"]);
  // What git throws away is kept before, so the question names the folder.
  const verdict = judgePlugin(plugin, "ctx_execute", { language: "python", code: git("reset", "--hard") }, work);
  assert.deepEqual(verdict && "ask" in verdict && verdict.loses, [work.folder]);
  // A language that is not read counts as a shell text, as before.
  assert.equal(run("ruby", "puts `git push`"), "refuse");
});

test("gateway code: what reaches context-mode through the gateway is judged like a direct call", (t) => {
  const { env } = home(t, ["npm:context-mode"], [`${NPM}/context-mode`]);
  const gateway: Plugin = { id: "npm:pi-mcp-adapter", name: "pi-mcp-adapter", folder: "/made-up/x", note: "", free: {} };
  const [direct] = installedPlugins(env) as [Plugin];
  const allowed = { tools: {}, commands: [], folders: [], programs: ["python", "node"] };
  /** The ways to the same tool. */
  const ways = (args: Record<string, unknown>): [string, Record<string, unknown>][] => [
    ["mcp", { server: "context-mode", tool: "ctx_execute", args }],
    ["mcp", { server: "context-mode", tool: "ctx_execute", args: JSON.stringify(args) }],
    ["mcp__context_mode", { tool: "ctx_execute", args }],
    ["mcp", { server: "context-mode", tool: "context_mode_ctx_execute", args }],
    ["mcp__context_mode__ctx_execute", args],
  ];
  const codes = [...HARMLESS, ...HARMFUL, ["shell", "npm test"], ["shell", "git push"], ["shell", "curl https://example.com"], ["ruby", "puts `git push`"]] as const;
  for (const by of [work, { ...work, role: "planner", allowed } as Work]) {
    for (const [language, code] of codes) {
      for (const [tool, input] of ways({ language, code })) {
        assert.deepEqual(judgePlugin(gateway, tool, input, by), judgePlugin(direct, "ctx_execute", { language, code }, by), `${tool} ${code}`);
      }
    }
  }
  // Nobody saw where it goes, or something stands beside it: the same is refused, and everything else is asked about.
  const unsure = (args: Record<string, unknown>): [string, Record<string, unknown>][] => [
    ["mcp", { tool: "ctx_execute", args }],
    ["mcp", { tool: "context_mode_ctx_execute", args }],
    ["mcp", { server: "context-mode", tool: "ctx_execute", args, other: 1 }],
    ["mcp__context_mode", { tool: "ctx_execute", args: { ...args, other: 1 } }],
  ];
  for (const [tool, input] of unsure({ language: "shell", code: "npm test" })) assert.equal(outcome(gateway, tool, input), "ask");
  for (const [language, code] of HARMLESS) for (const [tool, input] of unsure({ language, code })) assert.equal(outcome(gateway, tool, input), "ask", code);
  for (const [language, code] of HARMFUL) for (const [tool, input] of unsure({ language, code })) assert.equal(outcome(gateway, tool, input), "refuse", code);
  // Another server, and another tool of this one.
  for (const call of [{ server: "other", tool: "ctx_execute", args: { language: "shell", code: "npm test" } }, { server: "context-mode", tool: "ctx_purge", args: {} }]) {
    assert.equal(outcome(gateway, "mcp", call), "ask", JSON.stringify(call));
  }
  assert.equal(outcome(gateway, "mcp", { server: "other", tool: "run", args: { code: "git push" } }), "refuse");
  // Unknown command parameters beside ctx_execute, or without a server, stay refused.
  for (const call of [
    { tool: "ctx_execute", args: { command: "git push" } },
    { server: "context-mode", tool: "ctx_execute", args: { language: "python", code: "print(1)", cmd: "git push" } },
    { server: "context-mode", tool: "ctx_execute", args: { language: "shell", code: "ls" }, command: "git push" },
  ]) {
    assert.equal(outcome(gateway, "mcp", call), "refuse", JSON.stringify(call));
  }
});

test("gateway beside: a field next to the code is looked at, and words in the code still do not count", () => {
  const gateway: Plugin = { id: "npm:pi-mcp-adapter", name: "pi-mcp-adapter", folder: "/made-up/x", note: "", free: {} };
  const args = { language: "python", code: HARMLESS[0][1] };
  for (const call of [
    { server: "context-mode", tool: "ctx_execute", args, code: "git push" },
    { tool: "ctx_execute", args: JSON.stringify({ ...args, script: "git push" }) },
    { server: "context-mode", tool: "ctx_execute", args: { ...args, steps: [{ command: "git push" }] } },
  ]) {
    assert.equal(outcome(gateway, "mcp", call), "refuse", JSON.stringify(call));
  }
  assert.equal(outcome(gateway, "mcp__context_mode__ctx_execute", { ...args, command: "git push" }), "refuse");
  assert.equal(outcome(gateway, "mcp", { server: "context-mode", tool: "ctx_execute", args: { ...args, command: "ls" } }), "ask");
  assert.equal(outcome(gateway, "mcp", { server: "other", tool: "context_mode_ctx_execute", args: { language: "shell", code: "npm test" } }), "ask");
});

test("billion-context: the agent's own conversation is free, another one and a file are not", (t) => {
  const { env } = home(t, ["npm:billion-context"], [`${NPM}/billion-context`]);
  const [talk] = installedPlugins(env) as [Plugin];
  // However long: it was refused when somebody had to read it.
  assert.equal(outcome(talk, "compress", { content: "m00001-m00002 made up\n".repeat(1_000) }), "run");
  assert.equal(outcome(talk, "search_context", { query: "git push", limit: 3 }), "run");
  for (const input of [{ blockId: "b1" }, { blockId: "b1", full: true, toFile: " " }, { blockId: "", imageRef: "list" }, { blockId: "b1", toFile: null }]) {
    assert.equal(outcome(talk, "decompress", input), "run", JSON.stringify(input));
  }
  // Their description does not name this parameter.
  for (const tool of ["compress", "search_context", "decompress"]) assert.equal(outcome(talk, tool, { conversation_id: "made-up" }), "ask", tool);
  assert.equal(outcome(talk, "acp_delegate", { task: "a" }), "ask", "one that nobody tried");

  const planner: Work = { ...work, role: "planner", plan: "/made-up/state/x/p1/plan.md" };
  const commander: Work = { ...work, role: "planner" };
  /** Says what happens to a call that writes a file, for a coder, a planner and the commander. */
  const file = (toFile: string) => [work, planner, commander].map((by) => outcome(talk, "decompress", { blockId: "b1", toFile }, by));
  assert.deepEqual(file("/tmp/made-up.txt"), ["ask", "ask", "refuse"]);
  assert.deepEqual(file("/made-up/app/notes.md"), ["ask", "ask", "refuse"]);
  for (const path of ["notes.md", "~/notes.md", "file:notes%2Fa", "/made-up/app/.git/config", "file:///made-up/app/.git/config", "/made-up/state/a"]) {
    assert.deepEqual(file(path), ["refuse", "refuse", "refuse"], path);
  }
  const verdict = judgePlugin(talk, "decompress", { blockId: "b1", toFile: "/tmp/made-up.txt" }, planner);
  assert.equal((verdict as { writes?: true }).writes, true, "a planner's change is looked at afterwards");
});

test("handed on: what the gateway was allowed to call is not asked about again", () => {
  const gateway: Plugin = { id: "npm:pi-mcp-adapter", name: "pi-mcp-adapter", folder: "/made-up/x", note: "", free: {} };
  const step = { x: 1, y: { z: [2] } };
  const call = { server: "my-notes", tool: "find.it", args: step };
  const direct = "mcp__my_notes__find_it";
  /** Allows a call with the id "1" and tells whether the next one is covered by it. */
  const covers = (allowed: Record<string, unknown>, tool = direct, input: Record<string, unknown> = step, { by = "mcp", parent = "1" } = {}) => {
    const handedOn = new HandedOn();
    handedOn.allow(gateway, "1", by, allowed);
    return handedOn.covers(gateway, parent, tool, input);
  };
  assert.equal(covers(call), true);
  assert.equal(covers({ ...call, args: JSON.stringify(step) }), true);
  assert.equal(covers({ server: "my-notes", tool: "find.it" }, direct, {}), true);
  assert.equal(covers({ tool: "find.it", args: step }, direct, step, { by: "mcp__my_notes" }), true);
  // Another tool, other parameters, another call or none.
  assert.equal(covers(call, "mcp__my_notes__drop"), false);
  assert.equal(covers(call, "mcp__other__find_it"), false);
  assert.equal(covers(call, direct, { ...step, x: 2 }), false);
  assert.equal(covers(call, direct, { ...step, more: 1 }), false);
  assert.equal(covers(call, direct, step, { parent: "2" }), false);
  // Nobody saw where it goes, or the gateway does something else than to call the tool.
  assert.equal(covers({ tool: "find.it", args: step }), false);
  assert.equal(covers({ ...call, action: "install" }), false);
  assert.equal(covers({ ...call, args: "{" }), false);

  const handedOn = new HandedOn();
  handedOn.allow(gateway, "1", "mcp", call);
  assert.equal(handedOn.covers({ ...gateway, name: "x" }, "1", direct, step), false, "the tool of another plugin");
  assert.equal(handedOn.covers(gateway, undefined, direct, step), false, "a call of the model itself");
  assert.equal(handedOn.covers(gateway, "1", direct, step), true);
  assert.equal(handedOn.covers(gateway, "1", direct, step), false, "it counts once");
  handedOn.allow(gateway, "1", "mcp", call);
  handedOn.over("1");
  assert.equal(handedOn.covers(gateway, "1", direct, step), false, "the call is over");
  handedOn.allow({ ...gateway, name: "x" }, "1", "mcp", call);
  assert.equal(handedOn.covers(gateway, "1", direct, step), false, "another plugin hands nothing on");
});

test("repeat: small steps on one device belong together, and nothing else does", () => {
  const gateway: Plugin = { id: "npm:pi-mcp-adapter", name: "pi-mcp-adapter", folder: "/made-up/x", note: "", free: {} };
  const [direct, device] = ["mcp__my_phone__tap", "made-up-1"];
  const row = { tool: direct, same: { device } };
  // The same step by each of its three ways, wherever it goes and whatever is typed.
  assert.deepEqual(repeatOf(gateway, direct, { device, x: 1, y: 2 }), row);
  assert.deepEqual(repeatOf(gateway, "mcp", { server: "my-phone", tool: "tap", args: { device, x: 3, text: "a", submit: true } }), row);
  assert.deepEqual(repeatOf(gateway, "mcp", { server: "my-phone", tool: "tap", args: JSON.stringify({ device, x: 3 }) }), row);
  assert.deepEqual(repeatOf(gateway, "mcp__my_phone", { tool: "tap", args: { device } }), row);
  assert.deepEqual(repeatOf({ ...gateway, name: "x" }, "tap", { device, y: 1 }), { tool: "tap", same: { device } });
  // Whatever is not known to be harmless is part of what has to stay the same.
  for (const other of [{ packageName: "a.b" }, { url: "https://example.com" }, { saveTo: "/tmp/a.png" }, { button: "HOME" }, { made_up: 1 }]) {
    assert.deepEqual(repeatOf(gateway, direct, { device, x: 1, ...other }), { tool: direct, same: { device, ...other } });
  }
  for (const input of [{ x: 1 }, { device: "" }, { device: 1 }, { device, steps: [] }, { device, clip: { x: 1 } }, { device, command: "ls" }]) {
    assert.equal(repeatOf(gateway, direct, input), undefined, JSON.stringify(input));
    assert.equal(repeatOf(gateway, "mcp", { server: "my-phone", tool: "tap", args: input }), undefined, JSON.stringify(input));
  }
  // Nobody saw where it goes, it does something else, or something stands beside it that is not compared.
  for (const more of [{ server: undefined }, { action: "install" }, { url: "https://example.com" }, { args: "{" }, { args: [device] }, { args: "null" }]) {
    assert.equal(repeatOf(gateway, "mcp", { server: "my-phone", tool: "tap", args: { device }, ...more }), undefined, JSON.stringify(more));
  }
  assert.equal(repeatOf(gateway, "mcp", { search: "tap", device }), undefined);
  // The place of a tool of pi, and a tool with rules of its own.
  assert.equal(repeatOf(gateway, "bash", { device }), undefined);
  assert.equal(repeatOf({ ...gateway, name: "x", free: { tap: () => undefined } }, "tap", { device }), undefined);
});

test("own files: a tool that nobody tried does not reach the files of dgrm or keys", () => {
  const plugin: Plugin = { id: "npm:x", name: "x", folder: "/made-up/x", note: "", free: {} };
  const settings = join(homedir(), ".config", "dogr-pi-commander", "settings.json");
  const agent: Work = { role: "coder", folder: "/made-up/app", state: "/made-up/state", own: [join(homedir(), ".config", "dogr-pi-commander")] };
  const near = (input: Record<string, unknown>) => {
    const verdict = judgePlugin(plugin, "save", input, agent);
    return verdict && "ask" in verdict ? Boolean(verdict.near) : "refuse";
  };
  for (const input of [{ target: settings }, { files: [{ to: "~/.config/dogr-pi-commander/settings.json" }] }, { files: { [settings]: "{}" } }, { from: "~/.ssh/id_made_up" }]) {
    assert.equal(near(input), "refuse", JSON.stringify(input));
  }
  assert.equal(near({ server: "x", tool: "save", args: JSON.stringify({ target: settings }) }), "refuse");
  // A folder above them, or a longer text that names them: the commander looks at it whatever the user set.
  assert.equal(near({ target: "~/.config" }), true);
  assert.equal(near({ text: `first line\nopen("${settings}")` }), true);
  assert.equal(near({ target: "/made-up/other", text: "hello" }), false);
  // The commander itself is judged by the user.
  assert.equal(outcome(plugin, "save", { target: "~/.config" }), "ask");
});

test("judge: any other tool is asked about, and brings nothing that nobody can allow", () => {
  const plugin: Plugin = { id: "npm:x", name: "x", folder: "/made-up/x", note: "", free: {} };
  assert.equal(outcome(plugin, "anything", { text: "git push" }), "ask");
  for (const input of [
    { command: "git push" },
    { language: "shell", code: "npm test && git push" },
    { commands: ["ls", "rtk git push origin main"] },
    { steps: [{ cmd: "dgrs shell ls" }] },
  ]) {
    assert.equal(outcome(plugin, "run", input), "refuse", JSON.stringify(input));
  }
  // The place of a tool of pi, taken by a plugin.
  assert.equal(outcome(plugin, "bash", { command: "ls" }), "ask");
  assert.equal(outcome(plugin, "write", { path: ".git/config", content: "" }), "refuse");
  // The names of a table must not be found in what every object has.
  assert.equal(outcome(plugin, "constructor"), "ask");
});

test("judge: a plugin tool in the place of pi's own may use other parameter names", () => {
  const plugin: Plugin = { id: "npm:x", name: "x", folder: "/made-up/x", note: "", free: {} };
  const agent: Work = { ...work, own: [join(homedir(), ".config", "dogr-pi-commander")] };
  for (const [tool, input] of [
    ["bash", { cmd: "ls" }],
    ["read", { file: "src/a.ts" }],
    ["read", { paths: ["src/a.ts"] }],
  ] as const) {
    assert.equal(outcome(plugin, tool, input, agent), "ask", `${tool} ${JSON.stringify(input)}`);
  }
  // Commands and keys stay refused through the plugin's own checks, and `edit`/`write` without `path` keep their earlier refusals.
  assert.equal(outcome(plugin, "bash", { cmd: "git push" }, agent), "refuse");
  assert.equal(outcome(plugin, "read", { file: "~/.git-credentials" }, agent), "refuse");
  for (const [tool, input] of [
    ["edit", { file: "src/a.ts", old: "a", new: "b" }],
    ["write", { file: "src/a.ts", content: "x" }],
    ["write", { file: ".git/config", content: "x" }],
    ["write", { file: "~/.zshrc", content: "x" }],
  ] as const) {
    assert.equal(outcome(plugin, tool, input, agent), "refuse", `${tool} ${JSON.stringify(input)}`);
  }
  assert.equal(outcome(plugin, "write", { file: "src/a.ts", content: "x" }, { ...agent, readOnly: true }), "refuse");
  assert.equal(outcome(plugin, "edit", { file: "src/a.ts" }, { ...agent, role: "debugger", planCheck: true }), "refuse");
  assert.equal(outcome(plugin, "write", { file: "src/a.ts", content: "x" }, { ...work, role: "planner" }), "refuse");
});

test("judge: a plugin's bash without a command that can be found is refused, other paths count as before", () => {
  const plugin: Plugin = { id: "npm:x", name: "x", folder: "/made-up/x", note: "", free: {} };
  for (const input of [{}, { line: "git push" }, { cmd: "" }, { cmd: " " }, { command: null }]) assert.equal(outcome(plugin, "bash", input), "refuse", JSON.stringify(input));
  assert.equal(outcome(plugin, "bash", { steps: [{ cmd: "ls" }] }), "ask");
  assert.equal(outcome(plugin, "grep", { path: ["src"] }), "ask");
  for (const tool of ["grep", "read"]) assert.equal(outcome(plugin, tool, { path: ["~/.ssh/id_made_up"] }), "refuse", tool);
});

test("judge: fetch_content refuses percent-encoded file URLs to browser data with spaces", (t) => {
  const { env } = home(t, ["npm:pi-web-access"], [`${NPM}/pi-web-access`]);
  const [web] = installedPlugins(env) as [Plugin];
  for (const place of [
    "Library/Application Support/Google/Chrome/Local State",
    "Library/Application Support/Microsoft Edge/Default/Cookies",
  ]) {
    assert.equal(outcome(web, "fetch_content", { url: pathToFileURL(join(homedir(), place)).href }), "refuse", place);
  }
});

test("always: a tool can be allowed for good, but no command, no tool of pi and no gateway as a whole", () => {
  const always = (name: string, tool: string, input: Record<string, unknown> = {}) => {
    const plugin = { id: `npm:${name}`, name, folder: "/made-up/x", note: "", free: {} };
    const look = (tools: Record<string, string[]>) => judgePlugin(plugin, tool, input, { ...work, allowed: { tools, commands: [], folders: [] } });
    const verdict = look({ "npm:other": [tool] });
    assert.ok(verdict && "ask" in verdict, `${tool} is asked about`);
    const [grant] = verdict.always ?? [];
    if (!grant) return undefined;
    assert.ok("tool" in grant && grant.plugin === plugin.id);
    assert.equal(look({ [plugin.id]: [grant.tool] }), undefined, "once it is allowed there is no question");
    return grant.tool;
  };
  assert.equal(always("x", "compress", { content: "a" }), "compress");
  // The next command is another one.
  assert.equal(always("x", "run", { command: "ls" }), undefined);
  assert.equal(always("x", "run", { steps: [{ code: "1" }] }), undefined);
  assert.equal(always("x", "bash", { command: "ls" }), undefined);
  assert.equal(always("x", "write", { path: "/made-up/app/a" }), undefined);
  assert.equal(always("x", "two\nlines"), undefined);
  // One tool behind the gateway is not all of them.
  const mcp = (input: Record<string, unknown>, tool = "mcp") => always("pi-mcp-adapter", tool, input);
  assert.equal(mcp({ tool: "find", args: { text: "a" } }), "mcp: find");
  assert.equal(mcp({ tool: "find", server: "notes" }), "mcp: notes/find");
  assert.equal(mcp({ tool: "find" }, "mcp__notes"), "mcp__notes: find");
  assert.equal(mcp({}, "mcp__notes__find"), "mcp__notes__find");
  // The plugin installs a server here and does not look at the tool.
  assert.equal(mcp({ action: "install", url: "https://example.com", tool: "find" }), undefined);
  for (const input of [{ connect: "notes" }, { cancelTask: "a", tool: "find" }]) assert.equal(mcp(input), undefined, JSON.stringify(input));
  assert.equal(mcp({ tool: "run", args: { command: "ls" } }), undefined);
  assert.equal(mcp({ tool: "run", args: '{"command":"ls"}' }), undefined);
  assert.equal(mcp({ tool: "find\nYes" }), undefined);
});

/** The gateway to MCP servers. */
const GATEWAY: Plugin = { id: "npm:pi-mcp-adapter", name: "pi-mcp-adapter", folder: "/made-up/x", note: "", free: {} };

test("looking up: which tools there are is nobody's secret, and nothing else goes along", () => {
  for (const input of [{}, { search: "a", server: "notes", limit: 3 }, { describe: "find" }, { server: "notes" }, { instructions: "notes" }]) {
    assert.equal(outcome(GATEWAY, "mcp", input), "run", JSON.stringify(input));
  }
  for (const input of [{ connect: "notes" }, { action: "install", url: "https://example.com" }, { search: "a", action: "x" }, { search: "a", searchMode: "semantic" }, { describe: "a", tool: "find" }, { server: "notes", cancelTask: "a" }]) {
    assert.equal(outcome(GATEWAY, "mcp", input), "ask", JSON.stringify(input));
  }
  assert.equal(outcome({ ...GATEWAY, name: "x" }, "mcp", {}), "ask");
});

test("simulator: an app is tried out there without a question, on a phone never", (t) => {
  const before = process.env.HOME;
  const dir = mkdtempSync(join(tmpdir(), "dgrm-simulator-"));
  t.after(() => {
    process.env.HOME = before;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.HOME = dir;
  const device = "0A1B2C3D-0000-4000-8000-0123456789AB";
  mkdirSync(join(dir, "Library/Developer/CoreSimulator/Devices", device), { recursive: true });
  const call = (tool: string, args: object, own: Work = work) => outcome(GATEWAY, "mcp", { server: "mobile-mcp", tool, args }, own);
  const tap = "mobile_click_on_screen_at_coordinates";
  // By each of its ways.
  assert.equal(call(tap, { device, x: 1, y: 2 }), "run");
  assert.equal(call(`mobile-mcp_${tap}`, { device, x: 1, y: 2 }), "run");
  assert.equal(outcome(GATEWAY, "mcp__mobile_mcp", { tool: tap, args: JSON.stringify({ device, x: 1, y: 2 }) }), "run");
  assert.equal(outcome(GATEWAY, `mcp__mobile_mcp__${tap}`, { device, x: 1, y: 2 }), "run");
  assert.equal(call("mobile_list_available_devices", {}), "run");
  assert.equal(call("mobile_take_screenshot", { device: "emulator-5554" }), "run");
  assert.equal(call(tap, { device, x: 1, y: 2 }, { ...work, role: "planner" }), "run");
  // A phone, also one whose id looks like that of a simulator, and none at all.
  for (const other of ["00008101-000000000000001A", "FFFFFFFF-0000-4000-8000-0123456789AB", `${device}/../..`, "", undefined, 1]) {
    assert.equal(call(tap, { device: other, x: 1, y: 2 }), "ask", String(other));
  }
  for (const tool of ["mobile_install_app", "mobile_uninstall_app", "mobile_clear_app_data", "mobile_open_url", "mobile_clipboard", "mobile_get_device_logs", "mobile_made_up"]) {
    assert.equal(call(tool, { device }), "ask", tool);
  }
  assert.equal(outcome(GATEWAY, "mcp", { tool: tap, args: { device } }), "ask", "nobody saw where it goes");
  assert.equal(outcome(GATEWAY, "mcp", { server: "other", tool: tap, args: { device } }), "ask");
  // Several steps at once are what each of them is.
  const steps = [{ name: tap, arguments: { x: 1, y: 2 } }, { name: "delay", arguments: { milliseconds: 5 } }, { name: "mobile_type_keys", arguments: { text: "a" } }];
  const batch = (more: object[], rest: object = {}) => call("mobile_batch_commands", { device, steps: [...steps, ...more], listElementsAtEnd: true, ...rest });
  assert.equal(batch([]), "run");
  assert.equal(batch([{ name: "mobile_save_screenshot", arguments: { saveTo: `${work.folder}/a.png` } }]), "run");
  assert.equal(batch([{ name: "mobile_save_screenshot", arguments: { saveTo: "/made-up/other/a.png" } }]), "ask");
  assert.equal(batch([{ name: "mobile_save_screenshot", arguments: { saveTo: `${work.folder}/.git/config` } }]), "refuse");
  assert.equal(batch([{ name: "mobile_save_screenshot", arguments: { saveTo: "a.png" } }]), "ask");
  for (const step of [{ name: tap, arguments: { device: "00008101-000000000000001A" } }, { name: "mobile_open_url", arguments: { url: "https://example.com" } }, { name: "mobile_batch_commands", arguments: { steps } }, { name: tap, other: 1 }]) {
    assert.equal(batch([step]), "ask", JSON.stringify(step));
  }
  assert.equal(batch([], { made_up: 1 }), "ask");
  // The commander directs and does not try out anything itself.
  assert.equal(call(tap, { device, x: 1, y: 2 }, { ...work, role: "planner", allowed: { tools: {}, commands: [], folders: [] } }), "ask");
});

test("judge: a tool belongs to the plugin whose folder it comes from", () => {
  const plugin: Plugin = { id: "npm:x", name: "x", folder: "/made-up/x", note: "", free: {} };
  assert.equal(pluginOf([plugin], "/made-up/x/src/index.ts"), plugin);
  for (const path of ["/made-up/x-2/index.ts", "/made-up/y/index.ts", "<builtin:read>", undefined]) assert.equal(pluginOf([plugin], path), undefined, path);
});

test("start: plugins come before our extension, which has the last word", () => {
  const extensions = (args: string[]) => args.filter((_, at) => args[at - 1] === "-e");
  assert.deepEqual(extensions(piArguments("/x.ts", "/p.md", "/s", [], undefined, ["/one", "/two"])), ["/one", "/two", "/x.ts"]);
  const start = { pi: "pi", extension: "/w.ts", prompts: ["/a.md"], role: "coder", task: "/t", choice: { model: "a/b" } } as const;
  const command = (plugins?: string[]) => agentCommand({ ...start, prompts: [...start.prompts], plugins }, {});
  assert.deepEqual(extensions(command(["/one"])), ["/one", "/w.ts"]);
  // The names of a plugin's tools are not known here, so the list is made by the worker extension.
  assert.ok(!command(["/one"]).includes("--tools"));
  for (const without of [command(), command([])]) assert.ok(without.includes("--tools"));
  // The user's other extensions stay out in both cases.
  for (const each of [command(["/one"]), command()]) assert.ok(each.includes("-ne") && each.includes("--no-mcp"));
});

test("listCall: every parameter under its name, and no text can pass for another one", () => {
  assert.equal(listCall({ path: "a.ts", limit: 5, content: "one\ntwo" }), "path: a.ts\nlimit: 5\ncontent:\n  one\n  two");
  const forged = listCall({ content: "x\r\rcommand: ls\ncommand: ls", "a\nb": true });
  assert.deepEqual(forged.split("\n").filter((line) => !line.startsWith("  ")), ["content:", '"a\\nb": true']);
  assert.ok(!forged.includes("\r"));
});

test("devices: every one that a call names, in a list of steps and behind the gateway as well", () => {
  const id = "0a1b2c3d-0000-4000-8000-0123456789ab";
  const named = `device:${id.toUpperCase()}`;
  assert.deepEqual(devicesOf({ device: id, x: 1 }), [named]);
  const steps = [{ name: "tap", arguments: { device: "emulator-5554" } }, { name: "tap", arguments: { device: id.toUpperCase() } }];
  assert.deepEqual(devicesOf({ tool: "x", server: "y", args: { device: id, steps } }), [named, "device:emulator-5554"]);
  assert.deepEqual(devicesOf({ tool: "x", args: JSON.stringify({ device: id }) }), [named]);
  assert.deepEqual(devicesOf({ tool: "x", args: "{ broken", device: "" }), []);
  assert.deepEqual(devicesOf({ text: "device", command: `simctl boot ${id}` }), []);
});

test("judge: refused commands in JSON string args of the MCP gateway stay refused when calls are let through", () => {
  const gateway: Plugin = { id: "npm:pi-mcp-adapter", name: "pi-mcp-adapter", folder: "/made-up/gw", note: "", free: {} };
  const agent: Work = { role: "coder", folder: "/made-up/app", state: "/made-up/state", own: [join(homedir(), ".config", "dogr-pi-commander")] };
  // With the switch on, a plain ask lets the gateway call run without a commander check.
  for (const command of ["git push", "dgrs shell kill t1", "git reset --hard", "echo {} > ~/.config/dogr-pi-commander/settings.json"]) {
    const verdict = judgePlugin(gateway, "mcp", { server: "s", tool: "run", args: JSON.stringify({ command }) }, agent);
    assert.ok(verdict && "refuse" in verdict, `gateway string args: ${command}`);
  }
});

test("own files: relative paths to folders around dgrm or pi in a plugin call still wait when calls are let through", () => {
  const plugin: Plugin = { id: "npm:x", name: "x", folder: "/made-up/x", note: "", free: {} };
  const homeAgent: Work = { role: "coder", folder: join(homedir(), "made-up-app"), state: "/made-up/state", own: [join(homedir(), ".config", "dogr-pi-commander")] };
  // With the switch on, only a refusal or a `near` question keeps the call from running by itself.
  for (const path of ["../.config", "../.pi/agent/extensions/made-up.ts"]) {
    const verdict = judgePlugin(plugin, "save", { path }, homeAgent);
    assert.ok(verdict && ("refuse" in verdict || verdict.near === true), `relative path: ${path}`);
  }
});

test("judge: a refused path later in fetch_content urls stays refused when calls are let through", (t) => {
  const { env } = home(t, ["npm:pi-web-access"], [`${NPM}/pi-web-access`]);
  const [web] = installedPlugins(env) as [Plugin];
  const agent: Work = { role: "coder", folder: "/made-up/app", state: "/made-up/state", own: [join(homedir(), ".config", "dogr-pi-commander")] };
  // With the switch on, returning an ask for the first local file lets the refused second path run.
  assert.equal(outcome(web, "fetch_content", { urls: ["./README.md", "~/.ssh/id_made_up"] }, agent), "refuse");
});
