import assert from "node:assert/strict";
import { test } from "node:test";
import { SpaceScope, openScope } from "../src/scope.ts";
import { rig, world } from "./fixture.ts";

test("openScope: finds the space of this terminal, and keeps to a known one", async () => {
  const { env, remove } = rig();
  try {
    assert.deepEqual((await openScope(env)).home, { machine: "local", space: "sp-home" });
    const other = { machine: "local", space: "sp-other" };
    assert.deepEqual((await openScope(env, other)).home, other);
  } finally {
    remove();
  }
});

test("status: nothing of another space comes out", async () => {
  const scope = new SpaceScope(async () => world(), { machine: "local", space: "sp-home" }, "t1");
  const text = JSON.stringify(await scope.status());
  assert.match(text, /"t3"/);
  assert.doesNotMatch(text, /"t4"|secret|remote/);
});

test("claimDoc: writes the document of this space and no other", async () => {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    return { result: { version: 3, value: null } };
  };
  const doc = new SpaceScope(run, { machine: "local", space: "sp-home" }, "t1").claimDoc();
  assert.deepEqual(await doc.get(), { version: 3, value: null });
  await doc.set(3, { a: 1 });
  assert.deepEqual(calls, [
    ["doc", "get", "dogr-pi-commander.sp-home"],
    ["doc", "set", "dogr-pi-commander.sp-home", "--version", "3", "--value", '{"a":1}'],
  ]);
  assert.throws(() => new SpaceScope(run, { machine: "local", space: "--force x" }, "t1"), /not supported/);
});
