// The cards that Dogr Desktop keeps for worktrees, in a made-up document of a stand-in backend.

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { DgrsError } from "../src/backend.ts";
import { LAYOUT, withoutCards } from "../src/cards.ts";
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
  // A minute later it is over, and its number is free again.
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
  assert.deepEqual(await scope.removeCards(gone), ["sp.w2"]);
  assert.deepEqual(doc.value, layout({ ...kept, new: { alias: "New" } }));
  assert.deepEqual([...new Set(names)], [LAYOUT]);
});
