import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { debuggerIncomplete, isModelName, labelOf, letsThrough, orderFor, readSettings, settingsFile, settingsText, writeSettings } from "../src/roles.ts";

/** Makes the path of a settings file that is removed after the test. */
function place(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-roles-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "sub", "settings.json");
}

test("place: in the configuration folder of the user", () => {
  assert.equal(settingsFile({ HOME: "/home/x" }), "/home/x/.config/dogr-pi-commander/settings.json");
  assert.equal(settingsFile({ HOME: "/home/x", XDG_CONFIG_HOME: "/config" }), "/config/dogr-pi-commander/settings.json");
  assert.equal(settingsFile({ DOGR_COMMANDER_CONFIG: "/x.json" }), "/x.json");
});

const NONE = { commander: [], planner: [], coder: [], debugger: [] };
const EMPTY = { commander: {}, planner: {}, coder: {}, debugger: {} };

test("read: what is missing is filled in, and a mistake is named", (t) => {
  const file = place(t);
  assert.deepEqual(readSettings(file), {
    ...{ templates: [], slots: EMPTY, roles: NONE, second: [] },
    ...{ presets: [{ id: "p1", name: "Default", slots: EMPTY, trouble: {} }], preset: "p1" },
    limits: { agents: 3, rounds: 3, minutes: 30 },
    unattended: { confirmations: { on: false, seconds: 60 }, form: { on: false, seconds: 300 } },
    allowAgentCalls: false,
    antigravity: false,
    plugins: {}, allowed: { tools: {}, commands: [], folders: [] },
  });
  writeSettings(file, { template: { model: "a/b" } });
  const templates = [{ id: "m1", model: "a/b" }];
  const read = (value: unknown) => {
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
    return readSettings(file);
  };
  assert.deepEqual(read({ limits: { minutes: 5 } }).limits, { agents: 3, rounds: 3, minutes: 5 });
  assert.throws(() => read("{"), /settings\.json/);
  assert.throws(() => read({ roles: { tester: {} } }), /no role "tester"/);
  assert.throws(() => read({ roles: { coder: [{ model: "a/b" }] } }), /has to name templates as \{main, backup\}/);
  assert.throws(() => read({ templates, roles: { coder: { main2: "m1" } } }), /"coder" has no place "main2"/);
  assert.throws(() => read({ templates, roles: { coder: { main: "m2" } } }), /a template that is not there/);
  assert.throws(() => read({ templates: {} }), /"templates" has to be a list/);
  assert.throws(() => read({ templates: [{ model: "a/b" }] }), /no usable id/);
  assert.throws(() => read({ templates: [...templates, ...templates] }), /two templates have the id "m1"/);
  assert.throws(() => read({ templates: [{ id: "m1", model: "--evil" }] }), /provider\/id/);
  assert.throws(() => read({ templates: [{ id: "m1", model: "a/b", thinking: "much" }] }), /"thinking" of a\/b/);
  for (const name of ["", "  ", "a\nb", "x".repeat(61), 3]) assert.throws(() => read({ templates: [{ id: "m1", model: "a/b", name }] }), /one line/, String(name));
  assert.throws(() => read({ limits: { agents: 0 } }), /whole number/);
  assert.throws(() => read({ limits: { money: 1 } }), /no limit "money"/);
  assert.throws(() => read({ unattended: { push: {} } }), /has no "push"/);
  assert.throws(() => read({ unattended: { form: true } }), /"form" in "unattended" has to be an object/);
  assert.throws(() => read({ unattended: { form: { on: "yes" } } }), /true or false/);
  for (const seconds of [0, 1.5, "60", 86_401]) assert.throws(() => read({ unattended: { form: { seconds } } }), /whole number from 1/, String(seconds));
});

test("writing: the number of threads that write is read when it is there, and stays when something else is written", (t) => {
  const file = place(t);
  writeSettings(file, { limits: { agents: 4 } });
  assert.equal(readSettings(file).writing, undefined);
  // What a newer version may have put there is no mistake.
  writeFileSync(file, JSON.stringify({ limits: { agents: 4 }, threads: { writing: 4, later: true } }));
  assert.equal(readSettings(file).writing, 4);
  assert.equal(writeSettings(file, { limits: { minutes: 5 } }).writing, 4);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).threads, { writing: 4, later: true });
  for (const writing of [0, 1.5, "3", null]) {
    writeFileSync(file, JSON.stringify({ threads: { writing } }));
    assert.throws(() => readSettings(file), /"writing" in "threads" has to be a whole number from 1/, String(writing));
  }
});

test("unattended: each kind of question has its own switch and time, and the time stays while it is off", (t) => {
  const file = place(t);
  assert.deepEqual(writeSettings(file, { unattended: { form: { on: true } } }).unattended, {
    confirmations: { on: false, seconds: 60 },
    form: { on: true, seconds: 300 },
  });
  writeSettings(file, { unattended: { form: { seconds: 600 } } });
  writeSettings(file, { unattended: { form: { on: false }, confirmations: { on: true } } });
  assert.deepEqual(readSettings(file).unattended, { confirmations: { on: true, seconds: 60 }, form: { on: false, seconds: 600 } });
  assert.throws(() => writeSettings(file, { unattended: { form: { seconds: 0 } } }), /whole number/);
  assert.throws(() => writeSettings(file, { unattended: { form: 1 } }), /has to be an object/);
  assert.equal(readSettings(file).unattended.form.seconds, 600);

  // Only a confirmation can do without any time. The file says it so that an older version still reads it.
  const confirmations = () => readSettings(file).unattended.confirmations;
  const saved = () => JSON.parse(readFileSync(file, "utf8")).unattended.confirmations;
  writeSettings(file, { unattended: { confirmations: { seconds: 0 } } });
  assert.deepEqual([confirmations(), saved()], [{ on: true, seconds: 0 }, { on: true, seconds: 1, atOnce: true }]);
  writeSettings(file, { unattended: { confirmations: { on: false } } });
  assert.deepEqual(confirmations(), { on: false, seconds: 0 });
  writeSettings(file, { unattended: { confirmations: { on: true, seconds: 10 } } });
  assert.deepEqual([confirmations(), saved()], [{ on: true, seconds: 10 }, { on: true, seconds: 10 }]);
  writeFileSync(file, JSON.stringify({ unattended: { confirmations: { on: true, seconds: 30, atOnce: true } } }));
  assert.equal(confirmations().seconds, 30, "an older version changed the time");
  writeFileSync(file, JSON.stringify({ unattended: { confirmations: { on: true, seconds: 0 } } }));
  assert.equal(confirmations().seconds, 0, "written by hand");
});

test("read: content that is not an object is named, not spread into the file", (t) => {
  const file = place(t);
  writeSettings(file, { limits: { agents: 2 } });
  const read = (text: string) => {
    writeFileSync(file, text);
    return readSettings(file);
  };
  for (const text of ['"hello"', "[]", "null", "3"]) assert.throws(() => read(text), /settings\.json: the settings have to be an object/, text);
  assert.throws(() => read('{"roles":[]}'), /"roles" has to be an object/);
  assert.throws(() => read('{"limits":3}'), /"limits" has to be an object/);
  assert.throws(() => read('{"templates":[null]}'), /no usable id/);
});

test("read: the places of a role become its models, a repeated model counts once", (t) => {
  const file = place(t);
  const templates = [{ id: "m1", model: "a/b", thinking: "high" }, { id: "m2", model: "c/d" }, { id: "m3", model: "a/b" }];
  writeSettings(file, {});
  writeFileSync(file, JSON.stringify({ templates, roles: { coder: { backup: "m2", main: "m1" }, planner: { main: "m1", backup: "m3" } } }));
  const { roles } = readSettings(file);
  assert.deepEqual(roles.coder, [{ model: "a/b", thinking: "high" }, { model: "c/d" }]);
  assert.deepEqual(roles.planner, [{ model: "a/b", thinking: "high" }]);
});

test("write: the rest of the file stays, and a broken file is not overwritten", (t) => {
  const file = place(t);
  writeSettings(file, { template: { model: "a/b", thinking: "high" } });
  writeSettings(file, { template: { model: "c/d" } });
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), limits: { rounds: 2 }, later: 1 }));
  writeSettings(file, { roles: { debugger: { main: "m1", main2: "m2" } } });
  writeSettings(file, { roles: { debugger: { backup: "m2" }, planner: { main: "m1" } } });
  const settings = readSettings(file);
  assert.deepEqual(settings.slots.debugger, { main: "m1", main2: "m2", backup: "m2" });
  assert.deepEqual(settings.second, [{ model: "c/d" }]);
  assert.equal(settings.limits.rounds, 2);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).later, 1);
  writeSettings(file, { roles: { debugger: { backup: null } } });
  assert.deepEqual(readSettings(file).slots.debugger, { main: "m1", main2: "m2" });
  writeFileSync(file, "{");
  assert.throws(() => writeSettings(file, { limits: { agents: 1 } }));
  assert.equal(readFileSync(file, "utf8"), "{");
});

test("write: a misspelled part, a change that is not an object and a mistake write nothing", (t) => {
  const file = place(t);
  const wrong = [
    ...[{ role: {} }, { limit: { agents: 1 } }, "hello", [], null, 3],
    ...[{ roles: { boss: {} } }, { template: { model: "--force" } }, { template: { model: "a/b", thinking: "much" } }],
    ...[{ roles: { coder: { main: "m1" } } }, { limits: { agents: 0 } }, { antigravity: "yes" }],
  ];
  for (const change of wrong) assert.throws(() => writeSettings(file, change), /^Error: the change: /, JSON.stringify(change));
  assert.ok(!existsSync(file));
});

test("allow: a tool is allowed for good and taken back, and only a plain name can be one", (t) => {
  const file = place(t);
  const change = (grants: unknown, on: unknown = true) => writeSettings(file, { allow: { grants, on } }).allowed;
  const allow = (plugin: unknown, tool: unknown, on: unknown = true) => change([{ plugin, tool }], on).tools;
  assert.deepEqual(readSettings(file).allowed, { tools: {}, commands: [], folders: [] });
  allow("npm:one", "compress");
  allow("npm:one", "compress");
  assert.deepEqual(allow("npm:two", "mcp: notes/find"), { "npm:one": ["compress"], "npm:two": ["mcp: notes/find"] });
  assert.deepEqual(allow("npm:one", "compress", false), { "npm:two": ["mcp: notes/find"] });
  assert.deepEqual(allow("npm:one", "never there", false), { "npm:two": ["mcp: notes/find"] });
  for (const [plugin, tool, on] of [["", "x", true], ["npm:one", "two\nlines", true], ["npm:one", "", true], ["npm:one", "x", "yes"]]) {
    assert.throws(() => allow(plugin, tool, on), /"allow" has to list/);
  }
  assert.throws(() => writeSettings(file, { allow: "compress" }), /"allow" has to list/);
  assert.throws(() => change([]), /"allow" has to list/);
  // One click can allow several things, and each is taken back by itself.
  const all = change([{ command: "simctl list" }, { folder: "/made-up/b" }, { plugin: "npm:one", tool: "find" }, { command: "otool -L <any>" }]);
  assert.deepEqual(all.commands, ["simctl list", "otool -L <any>"]);
  assert.deepEqual(all.folders, ["/made-up/b"]);
  const less = change([{ command: "simctl list" }, { folder: "/made-up/b" }], false);
  assert.deepEqual(less, { tools: { "npm:two": ["mcp: notes/find"], "npm:one": ["find"] }, commands: ["otool -L <any>"], folders: [] });
  // One mistake, and nothing of it is written.
  assert.throws(() => change([{ command: "simctl list" }, { command: "a; b" }]), /"allow" has to list/);
  assert.deepEqual(readSettings(file).allowed, less);
  for (const wrong of [
    ...[{ allowed: [] }, { allowed: { "npm:one": "compress" } }, { allowed: { "npm:one": [1] } }],
    ...[{ allowedCommands: "ls" }, { allowedCommands: ["a; b"] }, { allowedFolders: ["made-up"] }],
  ]) {
    writeFileSync(file, JSON.stringify(wrong));
    assert.throws(() => readSettings(file), /allowed/, JSON.stringify(wrong));
  }
});

test("write: another writer's temporary file does not get in the way", (t) => {
  const file = place(t);
  // A folder in the place of a shared temporary name: only a writer that uses that name fails on it.
  mkdirSync(`${file}.new`, { recursive: true });
  writeSettings(file, { limits: { agents: 2 } });
  assert.equal(readSettings(file).limits.agents, 2);
});

/** Starts processes that each switch on a hundred plugins of their own, all at the same time, and waits for their end. */
async function writers(file: string, names: string[]): Promise<void> {
  const from = JSON.stringify(new URL("../src/roles.ts", import.meta.url).href);
  const begin = Date.now() + 1_000;
  await Promise.all(
    names.map(async (name) => {
      const code = `import { writeSettings } from ${from};
        while (Date.now() < ${begin});
        for (let at = 0; at < 100; at++) writeSettings(${JSON.stringify(file)}, { plugins: { ["npm:${name}-" + at]: { agents: true } } });`;
      const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe"] });
      let errors = "";
      child.stderr.on("data", (part) => (errors += part));
      const status = await new Promise((done) => child.on("close", done));
      assert.equal(status, 0, errors);
    }),
  );
}

test("lock: two processes that write at the same time lose nothing", async (t) => {
  const file = place(t);
  await writers(file, ["one", "two"]);
  assert.equal(Object.keys(readSettings(file).plugins).length, 200);
  assert.deepEqual(readdirSync(dirname(file)), ["settings.json"]);
});

test("lock: one that a dead process left is taken over, also by two at the same time", async (t) => {
  const file = place(t);
  const lock = `${file}.lock`;
  mkdirSync(dirname(file));
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  writeFileSync(lock, JSON.stringify({ pid, at: Date.now() }));
  await writers(file, ["one", "two"]);
  assert.equal(Object.keys(readSettings(file).plugins).length, 200);
  // The process died before it wrote its name into the lock.
  writeFileSync(lock, "");
  utimesSync(lock, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  writeSettings(file, { limits: { agents: 2 } });
  // The id belongs to a later process by now.
  writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() - 7 * 86_400_000 }));
  writeSettings(file, { limits: { rounds: 2 } });
  assert.deepEqual(readSettings(file).limits, { agents: 2, rounds: 2, minutes: 30 });
  assert.deepEqual(readdirSync(dirname(file)), ["settings.json"]);
});

test("lock: while another process holds it nothing is written, and a refused change leaves none behind", (t) => {
  const file = place(t);
  writeSettings(file, { limits: { agents: 2 } });
  const held = JSON.stringify({ pid: process.ppid, at: Date.now() });
  writeFileSync(`${file}.lock`, held);
  const begin = Date.now();
  assert.throws(() => writeSettings(file, { limits: { agents: 1 } }), /another dgrm is changing the settings/i);
  const waited = Date.now() - begin;
  assert.ok(waited >= 900 && waited < 5_000, `${waited} ms`);
  assert.equal(readSettings(file).limits.agents, 2);
  assert.equal(readFileSync(`${file}.lock`, "utf8"), held, "the lock of the other one stays");
  rmSync(`${file}.lock`);
  assert.throws(() => writeSettings(file, { limits: { agents: -1 } }));
  assert.deepEqual(readdirSync(dirname(file)), ["settings.json"]);
});

test("template: changed, renamed, refused twice and removed only when unused", (t) => {
  const file = place(t);
  writeSettings(file, { template: { model: "a/b", thinking: "high" } });
  writeSettings(file, { roles: { coder: { main: "m1" } } });
  assert.throws(() => writeSettings(file, { template: { model: "a/b", thinking: "high" } }), /already/);
  // With a name of its own the same model and level can be kept twice.
  writeSettings(file, { template: { model: "a/b", thinking: "high", name: " Careful " } });
  assert.equal(readSettings(file).templates[1]!.name, "Careful");
  // A change counts for the roles at once; leaving a part out removes it.
  writeSettings(file, { template: { id: "m1", model: "c/d" } });
  assert.deepEqual(readSettings(file).roles.coder, [{ model: "c/d" }]);
  assert.throws(() => writeSettings(file, { removeTemplate: "m1" }), /"d" is used by coder \(main\)/);
  assert.throws(() => writeSettings(file, { removeTemplate: "m9" }), /no such template/);
  assert.throws(() => writeSettings(file, { template: { id: "m9", model: "a/b" } }), /no such template/);
  assert.throws(() => writeSettings(file, { template: { model: "a/b", thinkng: "high" } }), /no "thinkng"/);
  writeSettings(file, { roles: { coder: { main: null } } });
  assert.deepEqual(writeSettings(file, { removeTemplate: "m1" }).templates.map(({ id }) => id), ["m2"]);
});

test("incomplete: the debugger needs two different models or none", (t) => {
  const file = place(t);
  for (const model of ["a/b", "c/d"]) writeSettings(file, { template: { model } });
  writeSettings(file, { template: { model: "a/b", thinking: "low" } });
  assert.equal(debuggerIncomplete(readSettings(file)), false);
  writeSettings(file, { roles: { debugger: { main: "m1" } } });
  assert.equal(debuggerIncomplete(readSettings(file)), true);
  assert.match(settingsText(readSettings(file), "own/model"), /debugger: none can be started/);
  assert.throws(() => writeSettings(file, { roles: { debugger: { main2: "m1" } } }), /two different models/);
  // Another level of the same model is no second opinion.
  assert.throws(() => writeSettings(file, { roles: { debugger: { main2: "m3" } } }), /two different models/);
  writeSettings(file, { roles: { debugger: { main2: "m2" } } });
  assert.equal(debuggerIncomplete(readSettings(file)), false);
  assert.match(settingsText(readSettings(file), "own/model"), /debugger: A: a\/b; B, which judges what a debugger changed: c\/d/);
  writeSettings(file, { plugins: { "npm:one": { agents: true }, "npm:two": { commander: true } } });
  assert.match(settingsText(readSettings(file), "own/model"), /gave your agents: npm:one\.$/);
  // Nor may a change of a template make them equal.
  assert.throws(() => writeSettings(file, { template: { id: "m2", model: "a/b", name: "x" } }), /two different models/);
});

test("label: the given name, else model and level, with the provider only to tell two apart", () => {
  const all = [
    ...[{ id: "m1", model: "a/x", thinking: "high" }, { id: "m2", model: "b/x", thinking: "high" }],
    ...[{ id: "m3", model: "c/y/z" }, { id: "m4", model: "a/x", name: "Mine" }],
  ];
  assert.deepEqual(all.map((template) => labelOf(template, all)), ["x · high (a)", "x · high (b)", "y/z", "Mine"]);
});

test("order: the author's own model checks its work last", () => {
  const choices = [{ model: "a/b" }, { model: "c/d" }];
  assert.deepEqual(orderFor(choices), choices);
  assert.deepEqual(orderFor(choices, "a/b").map(({ model }) => model), ["c/d", "a/b"]);
  assert.deepEqual(orderFor([{ model: "a/b" }], "a/b").map(({ model }) => model), ["a/b"]);
  // A reviewer: the model of the debugger it judges comes very last, the one of the coder before it.
  const three = [...choices, { model: "e/f" }];
  assert.deepEqual(orderFor(three, "a/b", "c/d").map(({ model }) => model), ["e/f", "c/d", "a/b"]);
  assert.deepEqual(orderFor(three, "a/b", undefined).map(({ model }) => model), ["c/d", "e/f", "a/b"]);
});

test("direct choice: a role place takes {model, thinking?} directly, reuses unnamed templates and prunes unused ones", (t) => {
  const file = place(t);
  // First direct pick creates an unnamed template under the hood.
  const first = writeSettings(file, { roles: { coder: { main: { model: "a/one", thinking: "high" } } } });
  assert.deepEqual(first.templates, [{ id: "m1", model: "a/one", thinking: "high" }]);
  assert.deepEqual(first.roles.coder, [{ model: "a/one", thinking: "high" }]);

  // Same model and level reuses m1 instead of duplicating it.
  const reused = writeSettings(file, { roles: { planner: { main: { model: "a/one", thinking: "high" } } } });
  assert.equal(reused.templates.length, 1);
  assert.equal(reused.slots.planner.main, "m1");

  // Two new choices in one write allocate distinct ids and prune nothing still referenced.
  const both = writeSettings(file, {
    roles: { debugger: { main: { model: "a/one", thinking: "low" }, main2: { model: "b/two" } } },
  });
  assert.deepEqual(both.templates.map(({ id }) => id), ["m1", "m2", "m3"]);

  // Replacing coder and planner removes m1 once nothing references it, while keeping templates used by another preset.
  const other = writeSettings(file, { preset: { name: "Other", from: "p1" } }).presets[1]!;
  const afterReplace = writeSettings(file, { roles: { coder: { main: { model: "c/three" } }, planner: { main: null } } });
  assert.ok(afterReplace.templates.some(({ id }) => id === "m1"), "still used by Other");
  const afterDelete = writeSettings(file, { removePreset: other.id, prune: true });
  assert.ok(!afterDelete.templates.some(({ id }) => id === "m1"), "pruned once Other is gone");

  // Clearing a place with prune: true drops the template when unused.
  const cleared = writeSettings(file, { roles: { coder: { main: null } }, prune: true });
  assert.ok(!cleared.templates.some(({ model }) => model === "c/three"));

  // A custom-named template from an older file is not reused for a direct pick.
  writeSettings(file, { template: { model: "d/four", thinking: "low", name: "Mine" } });
  const named = writeSettings(file, { roles: { coder: { main: { model: "d/four", thinking: "low" } } } });
  assert.equal(named.templates.find(({ id }) => id === named.slots.coder.main)!.name, undefined);

  // Invalid direct choices write nothing.
  for (const bad of [
    { roles: { coder: { main: { model: "--bad" } } } },
    { roles: { coder: { main: { model: "a/one", thinking: "invalid" } } } },
    { roles: { coder: { main: { model: "a/one", extra: 1 } } } },
    { roles: { debugger: { main2: { model: "a/one", thinking: "high" } } } },
    { prune: "yes" },
  ]) {
    assert.throws(() => writeSettings(file, bad), /^Error: the change: /, JSON.stringify(bad));
  }
});

test("agent calls: off until the user switches it on, and whatever cannot be read is off", (t) => {
  const file = place(t);
  assert.equal(letsThrough(undefined), false, "a task of an older version");
  assert.equal(letsThrough(file), false, "no file");
  // A file of an older version, with a key of a newer one.
  writeSettings(file, { limits: { minutes: 5 } });
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), madeUp: { a: 1 } }));
  assert.equal(readSettings(file).allowAgentCalls, false);
  assert.doesNotMatch(settingsText(readSettings(file), "a/b"), /without asking you/);

  writeSettings(file, { allowAgentCalls: true });
  assert.equal(letsThrough(file), true);
  assert.match(settingsText(readSettings(file), "a/b"), /without asking you/);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  // At the top: an older version refuses what it does not know in the limits and in the questions, and leaves alone what stands here.
  assert.deepEqual([saved.allowAgentCalls, saved.madeUp, saved.unattended], [true, { a: 1 }, undefined]);
  // The confirmations are another switch.
  writeSettings(file, { unattended: { confirmations: { on: true } } });
  writeSettings(file, { allowAgentCalls: false });
  assert.deepEqual([letsThrough(file), readSettings(file).unattended.confirmations.on], [false, true]);

  assert.throws(() => writeSettings(file, { allowAgentCalls: "yes" }), /"allowAgentCalls" has to be true or false/);
  for (const content of ["{", JSON.stringify({ allowAgentCalls: true, limits: { made: 1 } }), JSON.stringify({ allowAgentCalls: "true" })]) {
    writeFileSync(file, content);
    assert.equal(letsThrough(file), false, content);
  }
});

test("names: provider/id only", () => {
  for (const name of ["anthropic/claude-x", "open/a/b:c", "my.p/x@1", "openrouter/~anthropic/claude-sonnet-latest"]) assert.ok(isModelName(name), name);
  for (const name of ["x", "-a/b", "a/", "a/b c", "a/$(x)", 3, undefined]) assert.ok(!isModelName(name), String(name));
});
