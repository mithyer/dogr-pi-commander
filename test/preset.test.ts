// The presets of models: in the settings file, and which one a space uses.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { choosePreset, chosenPreset, presetFile } from "../src/preset.ts";
import { modelsSet, readSettings, settingsText, troubleOf, writeSettings } from "../src/roles.ts";

/** A folder that is removed after the test. */
function place(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-preset-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Three models as templates. */
const templates = [{ id: "m1", model: "a/one" }, { id: "m2", model: "a/two", thinking: "low" }, { id: "m3", model: "a/three" }];

test("choice: each space has its own, and a file that cannot be read chooses nothing", (t) => {
  const file = presetFile(join(place(t), "space"));
  assert.equal(chosenPreset(undefined), undefined);
  assert.equal(chosenPreset(file), undefined);
  choosePreset(file, "p1");
  choosePreset(file, "p2");
  assert.equal(chosenPreset(file), "p2");
  assert.deepEqual(readdirSync(join(file, "..")), ["preset.json"], "no draft is left");
  for (const text of ["{", "null", '{"preset":3}']) {
    writeFileSync(file, text);
    assert.equal(chosenPreset(file), undefined, text);
  }
});

test("presets: the models from before are the first one, and the choice of a space decides which counts", (t) => {
  const file = join(place(t), "settings.json");
  writeFileSync(file, JSON.stringify({ templates, roles: { coder: { main: "m1" } } }));
  const old = readSettings(file);
  assert.deepEqual([old.presets, old.preset, old.lost], [[{ id: "p1", name: "Default", slots: old.slots, trouble: {} }], "p1", undefined]);

  const made = writeSettings(file, { preset: { name: " Cheap ", from: "p1" } }).presets[1]!;
  assert.equal(made.name, "Cheap");
  writeSettings(file, { roles: { coder: { main: "m2", backup: "m3" } } }, made.id);
  assert.deepEqual(readSettings(file).roles.coder, [{ model: "a/one" }]);
  const cheap = readSettings(file, made.id);
  assert.deepEqual([cheap.preset, cheap.slots.coder], [made.id, { main: "m2", backup: "m3" }]);
  assert.deepEqual(cheap.roles.coder, [{ model: "a/two", thinking: "low" }, { model: "a/three" }]);
  // An older version that runs beside this one reads and writes the first one where it always was.
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).roles, { coder: { main: "m1" } });

  assert.match(settingsText(cheap, "own/model"), /The user chose the preset "Cheap" for this space\.[^]*coder: a\/two/);
  assert.doesNotMatch(settingsText(old, "own/model"), /preset/);
  // A space whose preset another one deleted goes on with the first, and is told.
  writeSettings(file, { removePreset: made.id });
  const lost = readSettings(file, made.id);
  assert.deepEqual([lost.lost, lost.preset], [true, "p1"]);
});

test("write: names, copies and the last preset", (t) => {
  const file = join(place(t), "settings.json");
  writeFileSync(file, JSON.stringify({ templates, roles: { coder: { main: "m1" } }, later: 1 }));
  writeSettings(file, { limits: { agents: 2 } });
  assert.equal("presets" in JSON.parse(readFileSync(file, "utf8")), false, "nobody made one");
  writeSettings(file, { preset: { id: "p1", name: "Daily" } });
  const empty = writeSettings(file, { preset: { name: "Best" } }).presets[1]!;
  assert.deepEqual(empty.slots.coder, {});
  assert.deepEqual(readSettings(file).presets.map(({ name }) => name), ["Daily", "Best"]);
  for (const [change, why] of [
    [{ preset: { name: "daily" } }, /there is a preset "daily" already/],
    [{ preset: { name: "  " } }, /needs a name/],
    [{ preset: { name: "a\nb" } }, /needs a name/],
    [{ preset: { name: "x", from: "p9" } }, /no such preset/],
    [{ preset: { id: "p9", name: "x" } }, /no such preset/],
    [{ preset: { name: "x", places: {} } }, /has no "places"/],
    [{ removePreset: "p9" }, /no such preset/],
  ] as const) {
    assert.throws(() => writeSettings(file, change), why, JSON.stringify(change));
  }
  // The first one goes, and the next one takes its place in the file.
  writeSettings(file, { roles: { planner: { main: "m3" } } }, empty.id);
  writeSettings(file, { removePreset: "p1" });
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual([saved.roles, saved.presets, saved.later], [{ planner: { main: "m3" } }, [{ id: empty.id, name: "Best" }], 1]);
  assert.throws(() => writeSettings(file, { removePreset: empty.id }), /the last preset has to stay/);
});

test("write: a model that another preset uses stays, and a change must not break that one unseen", (t) => {
  const file = join(place(t), "settings.json");
  writeFileSync(file, JSON.stringify({ templates, roles: {} }));
  const other = writeSettings(file, { preset: { name: "Other" } }).presets[1]!;
  writeSettings(file, { roles: { coder: { main: "m3" }, debugger: { main: "m1", main2: "m2" } } }, other.id);
  assert.throws(() => writeSettings(file, { removeTemplate: "m3" }), /is used by coder \(main\) in "Other"/);
  assert.throws(() => writeSettings(file, { template: { id: "m2", model: "a/one", thinking: "low" } }), /in the preset "Other", debugger A and B need two different models/);
});

test("trouble: a preset that an older version broke can be read and put right, and starts no agent of that role", (t) => {
  const file = join(place(t), "settings.json");
  const presets = [{ id: "p1", name: "Default" }, { id: "p2", name: "Other", roles: { coder: { main: "gone" }, planner: { main: "m1" } } }];
  writeFileSync(file, JSON.stringify({ templates, roles: { coder: { main: "m1" } }, presets }));
  assert.equal(troubleOf(readSettings(file), "coder"), undefined);
  const broken = readSettings(file, "p2");
  assert.match(troubleOf(broken, "coder")!, /^The preset "Other" is not usable for a coder: "main" of "coder" names a template that is not there\./);
  assert.equal(troubleOf(broken, "planner"), undefined);
  assert.match(settingsText(broken, "own/model"), /coder: none can be started\./);
  // Something else can be changed meanwhile.
  writeSettings(file, { limits: { agents: 2 } }, "p2");
  const right = writeSettings(file, { roles: { coder: { main: "m2" } } }, "p2");
  assert.equal(troubleOf(right, "coder"), undefined);

  writeSettings(file, { roles: { debugger: { main: "m1" } } }, "p2");
  assert.match(troubleOf(readSettings(file, "p2"), "debugger")!, /needs two models/);
});

test("read: a mistake in the list of presets is named", (t) => {
  const file = join(place(t), "settings.json");
  const read = (presets: unknown) => {
    writeFileSync(file, JSON.stringify({ templates, presets }));
    return readSettings(file);
  };
  assert.throws(() => read({}), /"presets" has to be a list/);
  assert.throws(() => read([null]), /a preset has no usable id/);
  assert.throws(() => read([{ id: "p1", name: "" }]), /the name of preset "p1"/);
  assert.throws(() => read([{ id: "p1", name: "a" }, { id: "p1", name: "b" }]), /two presets have the id "p1"/);
  assert.throws(() => read([{ id: "p1", name: "a", roles: {} }]), /stand in "roles" of the file/);
  assert.throws(() => read([{ id: "p1", name: "a" }, { id: "p2", name: "b", roles: { boss: {} } }]), /preset "b": there is no role "boss"/);
});

test("modelsSet: debugger B judges what a debugger changed, A does the rest, and each has the other one behind it", (t) => {
  const file = join(place(t), "settings.json");
  writeFileSync(file, JSON.stringify({ templates, roles: { debugger: { main: "m1", main2: "m2" }, coder: { main: "m3" } } }));
  const settings = readSettings(file);
  const names = (judges: boolean) => modelsSet(settings, "debugger", judges).map(({ model }) => model);
  assert.deepEqual([names(false), names(true)], [["a/one", "a/two"], ["a/two", "a/one"]]);
  assert.deepEqual(modelsSet(settings, "coder", false), [{ model: "a/three" }]);
  assert.deepEqual(modelsSet(settings, "planner", false), []);
});
