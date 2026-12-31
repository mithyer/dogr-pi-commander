// The cards that Dogr Desktop keeps for worktrees, in a made-up document of a stand-in backend.

import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { DgrsError } from "../src/backend.ts";
import { LAYOUT, textsIn, withoutCards } from "../src/cards.ts";
import { SpaceScope, openScope } from "../src/scope.ts";
import { Worktrees } from "../src/worktrees.ts";
import { crewRig, repository } from "./fixture.ts";

/** A document of Dogr Desktop with these cards. */
const layout = (cards: object, schema = 2) => ({ schema, layout: { order: ["sp-home", "sp-x"], cards, alias: "Mine", panes: { t1: { alias: "one", at: 5 } } } });

/** Opens the space of a rig with a repository and a document of the desktop. */
async function rig(t: TestContext) {
  const r = crewRig(t);
  const scope = await openScope(r.env);
  const file = join(r.dir, `doc-${LAYOUT}.json`);
  let version = 1;
  return {
    ...repository(r.dir),
    dir: r.dir,
    scope,
    trees: new Worktrees(scope, r.env),
    again: () => new Worktrees(scope, r.env),
    /** Writes the cards as a window of the desktop does. */
    put: (cards: object) => writeFileSync(file, JSON.stringify({ version: (version += 10), value: layout(cards) })),
    /** The document as it is now. */
    doc: () => JSON.parse(readFileSync(file, "utf8")),
    exists: () => existsSync(file),
    /** The ids of the cards that are there now. */
    cards: () => Object.keys(JSON.parse(readFileSync(file, "utf8")).value.layout.cards),
  };
}

test("withoutCards: only a kept card of that very folder, and nothing in a form that is not known", () => {
  const gone = [{ space: "sp.w1", folder: "/w/a" }];
  const other = { "sp.w2": { hollow: "/w/a" }, "sp": { tabs: ["sp.w1"] } };
  const found = withoutCards(layout({ ...other, "sp.w1": { alias: "A", hollow: "/w/a/deep" } }), gone);
  assert.deepEqual(found, { value: layout(other), spaces: ["sp.w1"] });
  assert.ok(withoutCards(layout({ "sp.w1": { hollow: "/w/a" } }, 1), gone));
  // Another folder, one that only begins alike, a card with a terminal, none at all, and what cannot be read.
  for (const card of [{ hollow: "/w/b" }, { hollow: "/w/ab" }, { alias: "A" }, null]) assert.equal(withoutCards(layout({ "sp.w1": card }), gone), undefined);
  assert.equal(withoutCards(layout({}), [{ space: "constructor", folder: "/w/a" }]), undefined);
  for (const value of [null, undefined, "x", {}, layout({ "sp.w1": { hollow: "/w/a" } }, 3)]) assert.equal(withoutCards(value, gone), undefined);
});

test("removed: the card goes with the worktree, and nothing else in the document changes", async (t) => {
  const { folder, git, trees, put, doc, exists } = await rig(t);
  const one = await trees.add(folder, "one");
  const two = await trees.add(folder, "two");
  const others = { "sp-home": { alias: "Home" }, [two.space]: { hollow: two.folder }, "sp-x.w1": { hollow: one.folder } };
  put({ ...others, [one.space]: { hollow: one.folder, alias: "First" } });
  assert.equal((await trees.remove("one")).outside, false);
  assert.deepEqual(doc().value, layout(others));
  assert.match(git("branch"), /one/);
  assert.ok(exists());
});

test("removed: without a document of the desktop nothing is written", async (t) => {
  const { folder, trees, exists } = await rig(t);
  await trees.add(folder, "one");
  await trees.remove("one");
  assert.equal(exists(), false);
});

test("outside: the card of a worktree that somebody else removed stays, also after worktree_remove", async (t) => {
  const { folder, git, trees, put, cards } = await rig(t);
  const { folder: place, space } = await trees.add(folder, "one");
  put({ [space]: { hollow: place } });
  git("worktree", "remove", place);
  assert.equal((await trees.remove("one")).outside, true);
  await trees.clearCards(Date.now() + 3_600_000);
  assert.deepEqual(cards(), [space]);
});

test("late: a card that the desktop makes only afterwards goes too, also for the next commander", async (t) => {
  const { folder, trees, again, put, cards } = await rig(t);
  const { folder: place, space } = await trees.add(folder, "one");
  await trees.remove("one");
  put({ [space]: { hollow: place } });
  // Not looked at again at once.
  await trees.clearCards();
  assert.deepEqual(cards(), [space]);
  await trees.clearCards(Date.now() + 6_000);
  assert.deepEqual(cards(), []);
  // Another window of the desktop writes it once more.
  put({ [space]: { hollow: place } });
  await again().clearCards();
  assert.deepEqual(cards(), []);
  // A minute later it is over.
  assert.notEqual((await trees.add(folder, "two")).space, space);
  await again().clearCards(Date.now() + 61_000);
  put({ [space]: { hollow: place } });
  await again().clearCards();
  assert.deepEqual(cards(), [space]);
});

test("restored: a worktree that the user made again from its card is theirs", async (t) => {
  const { folder, git, trees, again, put, cards } = await rig(t);
  const { folder: place, space } = await trees.add(folder, "one");
  await trees.remove("one");
  git("worktree", "add", "--quiet", place, "one");
  put({ [space]: { hollow: place } });
  await again().clearCards();
  git("worktree", "remove", place);
  await again().clearCards();
  assert.deepEqual(cards(), [space]);
});

test("others: a card with a pane open and one of another space stay, and a write in between is not lost", async () => {
  /** A space of the picture, with a terminal in it if one is named. */
  const space = (native: string, terminal?: string) => ({ id: { native }, tabs: terminal ? [{ panes: [{ id: { native: terminal } }] }] : [] });
  const world = { machines: [{ id: { machine: "m" }, origin: "host", workspaces: [space("sp", "t1"), space("sp.w1", "t2"), space("sp.w2")] }] };
  const kept = { "sp.w1": { hollow: "/w/a" }, "sp-x.w1": { hollow: "/w/a" } };
  let doc: { version: number; value: any } = { version: 3, value: layout({ ...kept, "sp.w2": { hollow: "/w/a" } }) };
  const names: string[] = [];
  let between = true;
  const run = async (args: string[]) => {
    if (args[0] === "world") return world;
    names.push(args[2]!);
    if (args[1] === "get") return { result: doc };
    if (between) {
      between = false;
      doc = { version: 4, value: layout({ ...doc.value.layout.cards, new: { alias: "New" } }) };
      throw new DgrsError("conflict", "made-up");
    }
    assert.equal(args[args.indexOf("--version") + 1], "4");
    doc = { version: 5, value: JSON.parse(args[args.indexOf("--value") + 1]!) };
    return {};
  };
  const scope = new SpaceScope(run as never, { machine: "m", space: "sp" }, "t1", "made-up");
  const gone = ["sp.w1", "sp-x.w1", "sp.w2"].map((id) => ({ space: id, folder: "/w/a" }));
  const taken = new Set<string>();
  assert.deepEqual(await scope.removeCards(gone, (each) => taken.add(each.space)), ["sp.w2"]);
  assert.deepEqual([...taken], ["sp.w1"]);
  assert.deepEqual(doc.value, layout({ ...kept, new: { alias: "New" } }));
  assert.deepEqual([...new Set(names)], [LAYOUT]);
});

/** Adds a pane of the user in a space of the made-up backend, and returns what closes it again. */
function openPane(dir: string, space: string, cwd: string): () => void {
  const file = join(dir, "world.json");
  const before = readFileSync(file, "utf8");
  const world = JSON.parse(before);
  const { workspaces } = world.machines.find((machine: any) => machine.origin === "host");
  workspaces.push({ id: { native: space }, tabs: [{ label: "1", panes: [{ id: { native: "t98" }, cwd, labels: {} }] }] });
  writeFileSync(file, JSON.stringify(world));
  return () => writeFileSync(file, before);
}

test("textsIn: every name and text, however deep and in whatever form", () => {
  assert.deepEqual(textsIn({ a: ["b", { c: null }], d: 1 }), ["a", "0", "b", "1", "c", "d"]);
  assert.deepEqual(textsIn(null), []);
});

test("closed: a commander that is started days after the removal touches no card, also with its first look", async (t) => {
  const { folder, trees, again, put, cards } = await rig(t);
  const { folder: place, space } = await trees.add(folder, "one");
  await trees.remove("one");
  const removed = Date.now();
  // Meanwhile the user restored the worktree, removed it and kept its card. Nobody looked.
  put({ [space]: { hollow: place } });
  const later = again();
  await later.clearCards(removed + 3 * 24 * 3_600_000);
  assert.deepEqual(cards(), [space]);
  // It is forgotten for good, and not only passed over.
  await again().clearCards(removed);
  assert.deepEqual(cards(), [space]);
});

test("reused: the space of an open pane is not given out, also when the document of the desktop does not name it", async (t) => {
  const { dir, folder, trees, put } = await rig(t);
  put({ "sp-home.w1": { hollow: "/made-up/earlier" } });
  openPane(dir, "sp-home.w4", "/made-up/restored");
  assert.equal((await trees.add(folder, "one")).space, "sp-home.w5");
});

test("reused: a number that was given out before is not given again, when nothing names it any more", async (t) => {
  const { folder, trees, again, put, cards } = await rig(t);
  const { folder: place, space } = await trees.add(folder, "one");
  await trees.remove("one");
  await again().clearCards(Date.now() + 61_000);
  const two = await again().add(folder, "two");
  assert.notEqual(two.space, space);
  // A desktop that was offline writes its card only now. Removing the new worktree leaves it.
  put({ [space]: { hollow: place }, [two.space]: { hollow: two.folder } });
  await again().remove("two");
  assert.deepEqual(cards(), [space]);
});

test("reused: worktrees made at once get numbers of their own, and a document that cannot be read stops none", async (t) => {
  const { dir, folder, trees } = await rig(t);
  writeFileSync(join(dir, `doc-${LAYOUT}.json`), "no document");
  const made = await Promise.all(["one", "two"].map((branch) => trees.add(folder, branch)));
  assert.deepEqual(made.map(({ space }) => space).sort(), ["sp-home.w1", "sp-home.w2"]);
});

test("reused: a worktree removed outside keeps its space id and card when another worktree is made", async (t) => {
  const { folder, git, trees, put, cards } = await rig(t);
  const { folder: place, space } = await trees.add(folder, "feat/one");
  put({ [space]: { hollow: place } });
  git("worktree", "remove", place);
  assert.equal((await trees.remove("feat/one")).outside, true);
  // A new worktree in the same folder must not reuse the kept card's space id or remove that card.
  const same = await trees.add(folder, "feat-one");
  assert.equal(same.folder, place);
  assert.notEqual(same.space, space);
  await trees.remove("feat-one");
  assert.deepEqual(cards(), [space]);
  // Nor may any other new worktree take over the kept card's space id.
  const two = await trees.add(folder, "two");
  assert.notEqual(two.space, space);
});

test("reused: a worktree restored by the user keeps its space id when another worktree is made", async (t) => {
  const { folder, git, trees, again, put } = await rig(t);
  const { folder: place, space } = await trees.add(folder, "one");
  await trees.remove("one");
  git("worktree", "add", "--quiet", place, "one");
  put({ [space]: { hollow: place } });
  await again().clearCards();
  const two = await trees.add(folder, "two");
  assert.notEqual(two.space, space);
});

test("reused: a card left over from before 0.9.46 keeps its space id and stays", async (t) => {
  const { dir, folder, trees, put, cards } = await rig(t);
  const place = join(realpathSync(dir), ".dogr", "worktrees", "repo", "one");
  // Empty worktrees.json and removed-worktrees.json, as after upgrading with a card already in Dogr Desktop.
  put({ "sp-home.w1": { hollow: place }, "sp-home.w2": { hollow: "/made-up/earlier" } });
  const made = await trees.add(folder, "one");
  assert.equal(made.folder, place);
  assert.notEqual(made.space, "sp-home.w1");
  assert.notEqual(made.space, "sp-home.w2");
  await trees.remove("one");
  assert.deepEqual(cards().sort(), ["sp-home.w1", "sp-home.w2"]);
});

test("restored: a worktree restored and removed outside while clearCards waits keeps its card", async (t) => {
  const { folder, git, trees, put, cards } = await rig(t);
  const { folder: place, space } = await trees.add(folder, "one");
  await trees.remove("one");
  const t0 = Date.now();
  // Past the first minute clearCards checks the backend only every ten minutes.
  await trees.clearCards(t0 + 61_000);
  git("worktree", "add", "--quiet", place, "one");
  put({ [space]: { hollow: place } });
  // The running commander looks while the restored folder is there.
  await trees.clearCards(t0 + 70_000);
  git("worktree", "remove", place);
  // Later the ten-minute wait is over: the user's card must stay.
  await trees.clearCards(t0 + 700_000);
  assert.deepEqual(cards(), [space]);
});

test("reopened pane: a restored worktree whose folder is removed while a pane is open keeps its card after the pane closes", async (t) => {
  const { dir, folder, git, trees, put, cards } = await rig(t);
  const { folder: place, space } = await trees.add(folder, "one");
  await trees.remove("one");
  const t0 = Date.now();
  // The user restores the folder, opens a pane there, and removes the folder outside before the next look.
  git("worktree", "add", "--quiet", place, "one");
  const worldFile = join(dir, "world.json");
  const before = readFileSync(worldFile, "utf8");
  const withPane = JSON.parse(before);
  withPane.machines
    .find((machine: any) => machine.origin === "host")
    .workspaces.push({ id: { native: space }, tabs: [{ label: "1", panes: [{ id: { native: "t99" }, cwd: place, labels: {} }] }] });
  writeFileSync(worldFile, JSON.stringify(withPane));
  git("worktree", "remove", place);
  // The commander looks while the user's pane is still open.
  await trees.clearCards(t0 + 6_000);
  // The user closes their pane, and the desktop keeps the card.
  writeFileSync(worldFile, before);
  put({ [space]: { hollow: place } });
  await trees.clearCards(t0 + 12_000);
  assert.deepEqual(cards(), [space]);
});
