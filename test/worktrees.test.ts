import assert from "node:assert/strict";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { openScope } from "../src/scope.ts";
import { Worktrees, slug } from "../src/worktrees.ts";
import { crewRig, repository, submodule } from "./fixture.ts";

/** Opens the space of a rig that has a repository. */
async function trees(t: TestContext) {
  const r = crewRig(t);
  const scope = await openScope(r.env);
  return { ...repository(r.dir), dir: realpathSync(r.dir), env: r.env, scope, trees: new Worktrees(scope, r.env) };
}

test("slug: the names Dogr Desktop makes", () => {
  assert.deepEqual(["Feat/Login Page", "--a__b--", "1.2", "\u529f\u80fd"].map(slug), ["feat-login-page", "a-b", "1-2", ""]);
});

test("add: a folder outside of the repository with a new branch, remembered for the next commander", async (t) => {
  const { folder, git, dir, env, scope, trees: all } = await trees(t);
  const first = git("rev-parse", "HEAD");
  writeFileSync(join(folder, "a.txt"), "two\n");
  git("commit", "--quiet", "-am", "second");
  const one = await all.add(folder, "feat/one");
  assert.deepEqual([one.folder, one.space], [join(dir, ".dogr/worktrees/repo/feat-one"), "sp-home.w1"]);
  // A folder inside of the repository will do, also one of a worktree.
  mkdirSync(join(one.folder, "deep"));
  const two = await all.add(join(one.folder, "deep"), "two", first);
  assert.deepEqual([two.folder, two.space], [join(dir, ".dogr/worktrees/repo/two"), "sp-home.w2"]);
  assert.equal((await scope.folderFacts(two.folder))?.commit, first);
  assert.deepEqual(new Worktrees(scope, env).list(), [one, two]);
});

test("refused: no repository, a name that is taken or makes no folder, and a place inside of the repository", async (t) => {
  const { folder, git, dir, trees: all, scope } = await trees(t);
  await assert.rejects(all.add(dir, "x"), /no git repository/);
  await assert.rejects(all.add(folder, "main"), /Git refused: .*already exists/);
  await assert.rejects(all.add(folder, "\u529f\u80fd"), /Latin letter/);
  await assert.rejects(all.add(folder, "x", "gone"), /Git refused/);
  await assert.rejects(new Worktrees(scope, { HOME: folder }).add(folder, "x"), /inside the repository/);
  assert.deepEqual(all.list(), []);
  assert.equal(git("branch"), "* main");
});

test("remove: never what would be lost, and the branch stays", async (t) => {
  const { folder, git, trees: all } = await trees(t);
  const { folder: place } = await all.add(folder, "x");
  await assert.rejects(all.remove("main"), /made no worktree/);
  writeFileSync(join(place, "new.txt"), "new");
  await assert.rejects(all.remove("x"), /Git refused: .*untracked/);
  rmSync(join(place, "new.txt"));
  git("-C", place, "switch", "--quiet", "--detach");
  await assert.rejects(all.remove("x"), /no branch is checked out/);
  git("-C", place, "switch", "--quiet", "x");
  await all.remove("x");
  assert.deepEqual([existsSync(place), all.list()], [false, []]);
  assert.match(git("branch"), /x/);
  // One that the user removed is only forgotten.
  const { folder: other } = await all.add(folder, "y");
  git("worktree", "remove", other);
  await all.remove("y");
  assert.deepEqual(all.list(), []);
  // One whose folder the user deleted by hand is taken out of git too, so that the branch and the place are free again.
  const { folder: deleted } = await all.add(folder, "z");
  rmSync(deleted, { recursive: true });
  await all.remove("z");
  assert.doesNotMatch(git("worktree", "list"), /feat|\/z\b/);
  git("branch", "--quiet", "-d", "z");
});

test("submodule: a worktree of one has the place of its repository, and a branch names one worktree only", async (t) => {
  const { folder, git, dir, trees: all } = await trees(t);
  const sub = submodule({ folder, git }, "libs/one");
  assert.equal((await all.add(sub.folder, "x")).folder, join(dir, ".dogr/worktrees/one/x"));
  assert.match(sub.git("branch"), /x/);
  await assert.rejects(all.add(folder, "x"), /"x" of another repository already/);
  await all.remove("x");
  await all.add(folder, "x");
});
