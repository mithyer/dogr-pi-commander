// Runs `dgrm settings` as Dogr Desktop does, with a stand-in for pi.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { listedModels } from "../src/roles.ts";

/** What pi prints, with made-up models. */
const TABLE = "provider  model    context  max-out  thinking  images\nb         two      1M       64K      yes       yes   \na         one:x    1M       64K      no        no    \n";

/** Gives a function that runs `dgrm settings` with a file of its own, and the path of that file. */
function rig(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-settings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "deep", "settings.json");
  const pi = join(dir, "pi");
  writeFileSync(pi, `#!/bin/sh\n[ "$1 $2" = "-ne --list-models" ] && cat <<'END'\n${TABLE}END\n`, { mode: 0o755 });
  const run = (words: string[], input = "") => {
    const env = { PATH: process.env.PATH, HOME: dir, DOGR_COMMANDER_CONFIG: file, DOGR_PI: pi };
    const { status, stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL("../bin/dgrm.js", import.meta.url)), "settings", ...words], { env, input, encoding: "utf8" });
    return { status, stderr, answer: stdout ? JSON.parse(stdout) : undefined };
  };
  return { file, pi, run };
}

test("models: the table is read, a message is not", () => {
  assert.deepEqual(listedModels(TABLE), ["a/one:x", "b/two"]);
  assert.deepEqual(listedModels("No models match\nyour login."), []);
});

test("print: works without a file and outside of a space", (t) => {
  const { file, run } = rig(t);
  const { status, answer } = run([]);
  assert.equal(status, 0);
  // Dogr Desktop reads this form (`commander_settings` in dogr-app).
  assert.deepEqual(answer, {
    schema: "dogr-pi-commander.settings/2",
    templates: [],
    roles: { commander: {}, planner: {}, coder: {}, debugger: {} },
    limits: { agents: 3, rounds: 3, minutes: 30 },
    levels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    models: ["a/one:x", "b/two"],
  });
  assert.ok(!existsSync(file));
});

test("print: says why there is no list of models", (t) => {
  const { pi, run } = rig(t);
  writeFileSync(pi, "#!/bin/sh\necho 'a notice' >&2\necho 'Error: nobody is logged in' >&2\nexit 1\n", { mode: 0o755 });
  const failed = run([]);
  assert.equal(failed.status, 0);
  assert.deepEqual([failed.answer.models, failed.answer.modelsProblem], [[], "Error: nobody is logged in"]);
  // A pi that ends well and lists nothing.
  writeFileSync(pi, "#!/bin/sh\necho 'No models available'\n", { mode: 0o755 });
  assert.equal(run([]).answer.modelsProblem, "No models available");
  rmSync(pi);
  assert.match(run([]).answer.modelsProblem, /ENOENT/);
});

test("set: only what is named changes, and unknown parts of the file stay", (t) => {
  const { file, run } = rig(t);
  assert.equal(run(["set"], JSON.stringify({ template: { model: "a/one:x", thinking: "high" } })).status, 0);
  assert.equal(run(["set"], JSON.stringify({ roles: { coder: { main: "m1" } } })).status, 0);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), later: 1 }));
  const { answer } = run(["set"], JSON.stringify({ template: { model: "b/two", name: "Two" }, limits: { agents: 2 } }));
  assert.deepEqual(answer.templates, [
    { id: "m1", model: "a/one:x", thinking: "high", label: "one:x · high" },
    { id: "m2", model: "b/two", name: "Two", label: "Two" },
  ]);
  assert.deepEqual(answer.roles, { commander: {}, planner: {}, coder: { main: "m1" }, debugger: {} });
  assert.deepEqual(answer.limits, { agents: 2, rounds: 3, minutes: 30 });
  const kept = JSON.parse(readFileSync(file, "utf8"));
  // The shown names are not written down: they follow the model.
  assert.deepEqual([kept.later, "label" in kept.templates[0]], [1, false]);
});

test("refused: a misspelled part of a change, and a change that is not an object", (t) => {
  const { file, run } = rig(t);
  for (const change of [{ role: {} }, { limit: { agents: 1 } }, "hello", [], null, 3]) {
    const { status, stderr } = run(["set"], JSON.stringify(change));
    assert.equal(status, 1, JSON.stringify(change));
    assert.match(stderr, /^dgrm: the change: /, JSON.stringify(change));
  }
  assert.ok(!existsSync(file));
});

test("set: another writer's temporary file does not get in the way", (t) => {
  const { file, run } = rig(t);
  // A folder in the place of a shared temporary name: only a writer that uses that name fails on it.
  mkdirSync(`${file}.new`, { recursive: true });
  assert.equal(run(["set"], JSON.stringify({ limits: { agents: 2 } })).status, 0);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).limits.agents, 2);
});

test("refused: a mistake in the change or in the file writes nothing", (t) => {
  const { file, run } = rig(t);
  const wrong = [{ roles: { boss: {} } }, { template: { model: "--force" } }, { template: { model: "a/b", thinking: "much" } }, { roles: { coder: { main: "m1" } } }, { limits: { agents: 0 } }];
  for (const change of wrong) {
    const { status, stderr } = run(["set"], JSON.stringify(change));
    assert.equal(status, 1);
    assert.match(stderr, /^dgrm: the change: /);
  }
  for (const text of ["", "{"]) assert.equal(run(["set"], text).status, 1);
  assert.equal(run(["get"]).status, 1);
  assert.ok(!existsSync(file));
  assert.equal(run(["set"], "{}").status, 0);
  writeFileSync(file, "{ broken");
  assert.equal(run(["set"], "{}").status, 1);
  assert.equal(readFileSync(file, "utf8"), "{ broken");
});
