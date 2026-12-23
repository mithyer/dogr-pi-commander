import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isModelName, orderFor, readSettings, settingsFile, writeRole } from "../src/roles.ts";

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

test("read: what is missing is filled in, and a mistake is named", (t) => {
  const file = place(t);
  assert.deepEqual(readSettings(file), { roles: { commander: [], planner: [], coder: [], debugger: [] }, limits: { agents: 3, rounds: 3, minutes: 30 } });
  writeRole(file, "coder", [{ model: "a/b" }]);
  const read = (value: unknown) => {
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
    return readSettings(file);
  };
  assert.deepEqual(read({ limits: { minutes: 5 } }).limits, { agents: 3, rounds: 3, minutes: 5 });
  assert.throws(() => read("{"), /settings\.json/);
  assert.throws(() => read({ roles: { tester: [] } }), /no role "tester"/);
  assert.throws(() => read({ roles: { coder: "a/b" } }), /have to be a list/);
  assert.throws(() => read({ roles: { coder: [{ model: "--evil" }] } }), /provider\/id/);
  assert.throws(() => read({ roles: { coder: [{ model: "a/b", thinking: "much" }] } }), /"thinking" of a\/b/);
  assert.throws(() => read({ limits: { agents: 0 } }), /whole number/);
  assert.throws(() => read({ limits: { money: 1 } }), /no limit "money"/);
});

test("read: content that is not an object is named, not spread into the file", (t) => {
  const file = place(t);
  writeRole(file, "coder", [{ model: "a/b" }]);
  const read = (text: string) => {
    writeFileSync(file, text);
    return readSettings(file);
  };
  for (const text of ['"hello"', "[]", "null", "3"]) assert.throws(() => read(text), /settings\.json: the settings have to be an object/, text);
  assert.throws(() => read('{"roles":[]}'), /"roles" has to be an object/);
  assert.throws(() => read('{"limits":3}'), /"limits" has to be an object/);
  assert.throws(() => read('{"roles":{"coder":[null]}}'), /a model of "coder"/);
});

test("write: the rest of the file stays, and a broken file is not overwritten", (t) => {
  const file = place(t);
  writeRole(file, "planner", [{ model: "a/b", thinking: "high" }]);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), limits: { rounds: 2 } }));
  writeRole(file, "debugger", [{ model: "c/d" }, { model: "e/f" }]);
  const settings = readSettings(file);
  assert.deepEqual(settings.roles, { commander: [], planner: [{ model: "a/b", thinking: "high" }], coder: [], debugger: [{ model: "c/d" }, { model: "e/f" }] });
  assert.equal(settings.limits.rounds, 2);
  writeFileSync(file, "{");
  assert.throws(() => writeRole(file, "coder", []));
  assert.equal(readFileSync(file, "utf8"), "{");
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

test("names: provider/id only", () => {
  for (const name of ["anthropic/claude-x", "open/a/b:c", "my.p/x@1", "openrouter/~anthropic/claude-sonnet-latest"]) assert.ok(isModelName(name), name);
  for (const name of ["x", "-a/b", "a/", "a/b c", "a/$(x)", 3, undefined]) assert.ok(!isModelName(name), String(name));
});
