import assert from "node:assert/strict";
import { test } from "node:test";
import { factsOf, findHome, hasTerminal, oneLine } from "../src/world.ts";
import { pane, world } from "./fixture.ts";

const home = { machine: "local", space: "sp-home" };

test("oneLine: a program cannot write a second line or a control sequence", () => {
  assert.equal(oneLine("a\r\nb\u001b[31m\u2028c"), "a b [31m c");
  assert.equal(oneLine(undefined), "");
  assert.equal(oneLine("x".repeat(500)).length, 160);
});

test("findHome: searches the computer of the backend only", () => {
  // The connected computer comes first in the picture and has a t1 of its own.
  assert.deepEqual(findHome(world(), "t1"), home);
  assert.throws(() => findHome(world(), "t9"), /does not show/);
  assert.throws(() => findHome(world(), "t5"), /no space/);
});

test("hasTerminal: any space of the computer of the backend", () => {
  assert.equal(hasTerminal(world(), "t4"), true);
  assert.equal(hasTerminal(world(), "t9"), false);
});

test("factsOf: shows this space only and whose pane is whose", () => {
  const { name, panes } = factsOf(world(), home, "t1");
  assert.equal(name, "app");
  assert.deepEqual(
    panes.map((p) => [p.terminal, p.tab, p.state, p.owner]),
    [
      ["t1", "1", "unknown", "commander"],
      ["t2", "1", "working", "user"],
      ["t3", "2", "unknown", "directed"],
    ],
  );
  assert.throws(() => factsOf(world(), { ...home, space: "sp-gone" }, "t1"), /gone/);
});

test("factsOf: a label of another commander does not make a pane ours, and arguments are left out", () => {
  const picture = world();
  const foreground = { name: "tool", argv: ["tool", "--token", "made-up-value"] };
  picture.machines[1]!.workspaces[0]!.tabs[0]!.panes = [pane("t1", { labels: { "dogr.commander": "sp-other" }, foreground })];
  const { panes } = factsOf(picture, home, "t2");
  assert.equal(panes[0]!.owner, "user");
  assert.doesNotMatch(JSON.stringify(panes), /made-up-value/);
});
