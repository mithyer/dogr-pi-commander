import assert from "node:assert/strict";
import { test } from "node:test";
import { busyElsewhere, factsOf, findHome, hasTerminal, homeOf, numberOf, oneLine, worktreeSpace } from "../src/world.ts";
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

test("worktree spaces: the id tells whose they are, and none of them gets a commander", () => {
  assert.equal(homeOf(worktreeSpace("sp-home", 2)), "sp-home");
  assert.deepEqual(["sp-home.w12", "sp-home", "sp-5", `sp-home.w${"9".repeat(30)}`].map(numberOf), [12, undefined, undefined, undefined]);
  for (const id of ["sp-home", "sp-19a-0", "sp-home.w", ".w1"]) assert.equal(homeOf(id), undefined, id);
  const picture = world();
  const labels = { "dogr.commander": "sp-home", "dogr.task": "c2" };
  for (const [native, panes] of [["sp-home.w1", [pane("t6", { labels }), pane("t7")]], ["sp-homes.w1", [pane("t8")]]] as const) {
    picture.machines[1]!.workspaces.push({ id: { native }, tabs: [{ label: "1", panes: [...panes] }] });
  }
  const { panes } = factsOf(picture, home, "t1");
  assert.deepEqual(
    panes.slice(3).map((p) => [p.terminal, p.space, p.owner, p.task]),
    [["t6", "sp-home.w1", "directed", "c2"], ["t7", "sp-home.w1", "user", undefined]],
  );
  assert.ok(!("space" in panes[0]!));
  assert.throws(() => findHome(picture, "t7"), /worktree of another commander/);
});

test("factsOf: a folder is not cut short, so that it can be compared with others", () => {
  const deep = `/work/${"deep/".repeat(60)}app`;
  const picture = world();
  picture.machines[1]!.workspaces[0]!.tabs[0]!.panes[1] = pane("t2", { foreground: { name: "pi", cwd: `${deep}\n` } });
  assert.equal(factsOf(picture, home, "t1").panes[1]!.folder, deep);
});

test("pi: named although the backend sees node, and no command line comes out", () => {
  const picture = world();
  const [t1, t2] = picture.machines[1]!.workspaces[0]!.tabs[0]!.panes;
  t1!.foreground = { name: "node", argv: ["pi", "", ""] };
  t2!.foreground = { name: "node", argv: ["node", "server.js", "--token", "made-up"] };
  const { panes } = factsOf(picture, home, "t3");
  assert.deepEqual(panes.slice(0, 2).map(({ program }) => program), ["pi", "node"]);
  assert.doesNotMatch(JSON.stringify(panes), /server\.js|made-up/);
});

test("busyElsewhere: the folders of the user's working agents in other spaces of this computer, and nothing else", () => {
  const picture = world();
  const busy = (native: string, cwd: string, more = {}) => pane(native, { activity: { state: "working" }, foreground: { name: "pi", cwd }, ...more });
  const [remote, host] = picture.machines;
  remote!.workspaces[0]!.tabs[0]!.panes.push(busy("t10", "/remote"));
  host!.workspaces[1]!.tabs[0]!.panes.push(busy("t6", "/work/other\n"), busy("t7", "/directed", { labels: { "dogr.commander": "sp-other" } }));
  host!.workspaces[2]!.tabs[0]!.panes.push(busy("t8", "/work/loose"));
  host!.workspaces.push({ id: { native: "sp-home.w1" }, tabs: [{ label: "1", panes: [busy("t9", "/worktree")] }] });
  // t2 of the own space works as well; `factsOf` tells of it.
  assert.deepEqual(busyElsewhere(picture, home), ["/work/other", "/work/loose"]);
});
