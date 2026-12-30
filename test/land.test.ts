// Bringing the branch of a thread into its base, against real repositories in a scratch folder with stand-ins for the agents and the user.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { snapshot } from "../src/snapshot.ts";
import type { Report } from "../src/tasks.ts";
import { TaskFolder, tasksPlace } from "../src/tasks.ts";
import { repository, submodule, until } from "./fixture.ts";
import { inSpace } from "./space.ts";

/** The reason that goes with each call. */
const why = "it is finished";

/** Runs git in a folder, as a made-up person. */
const gitIn = (folder: string) => (...words: string[]) =>
  execFileSync("git", ["-c", "user.name=made-up", "-c", "user.email=made-up@example.invalid", "-C", folder, ...words], { encoding: "utf8" }).trim();

/** Writes a file in a folder and commits it. */
function commit(folder: string, file: string, text = `${file}\n`): string {
  writeFileSync(join(folder, file), text);
  gitIn(folder)("add", "--", file);
  gitIn(folder)("commit", "--quiet", "-m", `change ${file}`);
  return gitIn(folder)("rev-parse", "HEAD");
}

/** Opens a space whose folder is a repository, with what the tests here need. */
async function landing(t: TestContext) {
  const space = await inSpace(t, { limits: { agents: 5 } });
  const project = repository(space.ctx.cwd);
  space.ctx.cwd = project.folder;
  const { call, start, r, scope } = space;
  const task = (id: string) => new TaskFolder(join(tasksPlace(r.env, scope.key), id));
  /** Waits until an agent took this many instructions and rests. */
  const rests = (id: string, count = 1) => until(() => task(id).notes().filter((note) => note.kind === "took").length === count && task(id).notes().at(-1)?.kind === "rest");
  /** Opens a thread, and makes a worktree with a branch for it in which a coder worked. */
  const inTree = async (thread: string, branch: string, coder: string, more: object = {}) => {
    const made = await call("worktree_add", { branch, ...more });
    await start("coder", "report", { worktree: branch, thread });
    await rests(coder);
    return /^Made the worktree (\S+) with/.exec(made)![1]!;
  };
  /** Opens a thread, and makes a branch for it in the folder of the commander in which a coder worked. */
  const atHome = async (thread: string, branch: string, coder: string) => {
    await call("branch_add", { branch, why });
    await start("coder", "report", { thread });
    await rests(coder);
  };
  const goal = (summary: string, thread?: string, more: object = {}) => call("goal_status", { state: "active", summary, ...(thread ? { thread } : {}), ...more });
  const land = (thread?: string, more: object = {}) => call("branch_land", { why, ...(thread ? { thread } : {}), ...more });
  /** Notes a run of an agent in a folder, with the files it changed and what it reported. */
  const ran = (id: string, folder: string, files: string[] = [], outcome?: Report["outcome"]) => {
    const tree = snapshot(folder)!.tree!;
    const head = gitIn(folder)("rev-parse", "HEAD");
    task(id).note({ kind: "before", tree: files.length ? "0".repeat(40) : tree, commit: head, at: Date.now() });
    if (outcome) task(id).note({ kind: "report", report: { outcome, summary: "made up" }, at: Date.now() });
    task(id).note({ kind: "after", tree, files, commit: head, at: Date.now() });
    task(id).note({ kind: "rest", why: "report", at: Date.now() });
  };
  return { ...space, ...project, project, task, rests, inTree, atHome, goal, land, ran };
}

/** Where a branch is. */
const at = (folder: string, branch: string) => gitIn(folder)("rev-parse", `refs/heads/${branch}`);

test("git: the fixed commands behind a landing", async (t) => {
  const { scope, folder, git } = await landing(t);
  const first = at(folder, "main");
  git("switch", "-q", "-c", "side");
  const side = commit(folder, "a.txt", "side\n");
  git("switch", "-q", "main");
  const main = commit(folder, "a.txt", "main\n");
  assert.equal(await scope.tipOf(folder, "side"), side);
  assert.equal(await scope.tipOf(folder, "none"), undefined);
  assert.match((await scope.commitsBetween(folder, main, side)).join("|"), /^[0-9a-f]+ change a\.txt$/);
  assert.deepEqual(await scope.changedSince(folder, main, side), ["a.txt"]);
  assert.deepEqual(await scope.conflicts(folder, main, side), ["a.txt"]);
  assert.deepEqual(await scope.conflicts(folder, first, side), []);
  assert.equal(await scope.conflicts(folder, "1".repeat(40), side), undefined, "git ends with 1 here as well");
  assert.deepEqual([await scope.checkedOut(folder, "main"), await scope.checkedOut(folder, "side")], [true, false]);
  await assert.rejects(scope.commitsBetween(folder, "main", side), /not the id of a commit/);
  await assert.rejects(scope.moveBranch(folder, "side", main, first));
  assert.equal(at(folder, "side"), side, "it was not where it was seen");
  await scope.moveBranch(folder, "side", main, side);
  assert.equal(at(folder, "side"), main);
});

test("two threads: the first lands while the base is checked out nowhere, the second brings that in before it lands", async (t) => {
  const { call, folder, goal, land, atHome, inTree, ran, start, rests, asked, texts, user } = await landing(t);
  const first = at(folder, "main");
  await goal("one");
  await atHome("t1", "feat/one", "c1");
  await goal("two", "new");
  const tree = await inTree("t2", "feat/two", "c2", { base: "main" });
  await goal("three", "new", { after: ["t2"] });
  commit(folder, "one.txt");
  ran("c1", folder, ["one.txt", "both.txt"]);
  commit(tree, "both.txt");
  const two = commit(tree, "two.txt");
  ran("c2", tree, ["both.txt", "two.txt"]);
  await assert.rejects(land(), /3 threads are open/);

  user.confirm = false;
  asked.length = texts.length = 0;
  assert.match(await land("t2"), /^Not landed: the user/);
  assert.deepEqual([asked, at(folder, "main")], [["Landing"], first]);
  assert.match(texts[0]!, /^Next step: bring feat\/two into main\nWhy, says the commander: it is finished\n/);
  assert.match(texts[0]!, /2 commit\(s\) of t2 \("two"\) go from feat\/two into main, 2 file\(s\):\n- [0-9a-f]+ change two\.txt\n- [0-9a-f]+ change both\.txt\n/);
  assert.match(texts[0]!, /No debugger looked at it\.\nOthers changed the same files[^]*- t1 \("one"\): both\.txt\nmain is checked out nowhere, so no file changes\./);

  user.confirm = true;
  const landed = await land("t2");
  assert.match(landed, new RegExp(`^Landed: main is at ${two} now, before it was at ${first}\\. No folder changed\\. It is not pushed\\.`));
  assert.match(landed, /Behind main now[^\n]*t1 \("one"\)\./);
  assert.match(landed, /t2 is landed\. Waited for it and can go on now: t3 \("three"\)/);
  assert.equal(at(folder, "main"), two);
  assert.equal(gitIn(folder)("branch", "--show-current"), "feat/one");
  await assert.rejects(land("t2"), /t2 is landed already/);

  // The first one was checked before the other work was in the base.
  await start("debugger", "report", { checks: "c1" });
  await rests("d1");
  ran("d1", folder, [], "done");
  await assert.rejects(land("t1"), /main has 2 commit\(s\) that feat\/one lacks\. Let the coder of t1 merge main into feat\/one[^]*No file was changed on both sides/);
  gitIn(folder)("merge", "--quiet", "--no-edit", "main");
  user.confirm = false;
  await land("t1");
  assert.match(texts.at(-1)!, /The debugger d1 passed an earlier state, 3 commit\(s\) ago, before 2 commit\(s\) of main were brought in\./);
  ran("d1", folder, [], "done");
  user.confirm = true;
  assert.match(await land("t1"), /^Landed: main/);
  assert.match(texts.at(-1)!, /The debugger d1 passed exactly this\./);
  assert.equal(at(folder, "main"), at(folder, "feat/one"));
  assert.match(await call("space_status"), /Active goal: three \(thread t3\)/);
});

test("refused: each reason is told before the user is asked, and nothing moves", async (t) => {
  const { call, folder, goal, land, inTree, start, rests, ran, asked, task } = await landing(t);
  await assert.rejects(land(), /No thread is open/);
  await goal("one");
  await assert.rejects(land(), /t1 has no folder of its own by now/);
  const tree = await inTree("t1", "feat/one", "c1");
  const first = at(folder, "main");
  asked.length = 0;
  await assert.rejects(land(), /feat\/one has no commit that main lacks/);
  assert.match(await call("space_status"), /Active goal: one \(thread t1\)/, "it is not over by that");
  commit(tree, "a.txt", "tree\n");
  await assert.rejects(land(undefined, { base: "feat/one" }), /was made from main and goes back there/);

  await goal("before", "new");
  await goal("one", "t1", { after: ["t2"] });
  await assert.rejects(land("t1"), /t1 comes after t2 \("before"\)/);
  await call("goal_status", { state: "done", thread: "t2" });

  writeFileSync(join(folder, "a.txt"), "not committed\n");
  await assert.rejects(land("t1"), /main is checked out in .*written over although they are not committed:\n- a\.txt/);
  gitIn(folder)("checkout", "--quiet", "--", "a.txt");
  writeFileSync(join(tree, "rest.txt"), "rest\n");
  await assert.rejects(land("t1"), /1 file\(s\) in .* are not committed and would stay behind/);
  commit(tree, "rest.txt");

  await start("debugger", "report", { checks: "c1" });
  await rests("d1");
  ran("d1", tree, ["check.txt"], "done");
  await assert.rejects(land("t1"), /No debugger has checked what d1 changed there/);
  assert.match(await call("review_skip", { task: "d1", reason: "made up" }), /^Noted/);

  await call("agent_send", { task: "c1", instruction: "work on" });
  await until(() => task("c1").notes().at(-1)?.kind === "busy");
  await assert.rejects(land("t1"), /c1 .* is working in/);
  await call("agent_stop", { task: "c1", how: "interrupt", why });
  await until(() => task("c1").notes().at(-1)?.kind === "rest");

  commit(folder, "a.txt", "main\n");
  const moved = at(folder, "main");
  await assert.rejects(land("t1"), /main has 1 commit\(s\) that feat\/one lacks[^]*Git foresees conflicts in:\n- a\.txt\nBoth sides changed:\n- a\.txt/);
  await call("goal_status", { state: "parked", thread: "t1" });
  await assert.rejects(land("t1"), /t1 is parked\. Open it first/);
  assert.notEqual(moved, first);
  assert.equal(at(folder, "main"), moved);
  assert.equal(asked.filter((title) => title === "Landing").length, 0);
});

test("while the question stands: a branch that moved or somebody who began to work there means that nothing lands", async (t) => {
  const { call, folder, goal, land, inTree, ctx, r, task } = await landing(t);
  await goal("one");
  const tree = await inTree("t1", "feat/one", "c1");
  const tip = commit(tree, "one.txt");
  const first = at(folder, "main");
  const { confirm } = ctx.ui;
  /** Lands while something happens before the user says yes. */
  const during = async (happens: () => unknown) => {
    ctx.ui.confirm = async (...words) => (await happens(), confirm(...words));
    try {
      return await land();
    } finally {
      ctx.ui.confirm = confirm;
    }
  };
  /** Puts the pane of the user that is working into a folder. */
  const userIn = (where: string) => {
    const file = join(r.dir, "world.json");
    const picture = JSON.parse(readFileSync(file, "utf8"));
    picture.machines[1].workspaces[0].tabs[0].panes[1].foreground.cwd = where;
    writeFileSync(file, JSON.stringify(picture));
  };
  assert.match(await during(() => commit(tree, "late.txt")), /^Not landed: a branch, or who works there, changed/);
  gitIn(tree)("reset", "--quiet", "--hard", tip);
  assert.match(await during(() => userIn(folder)), /^Not landed: a branch, or who works there, changed/);
  userIn("/work/app");
  assert.match(await during(() => call("agent_send", { task: "c1", instruction: "work on" })), /^Not landed, because something changed while the user was asked: .*c1/);
  assert.equal(at(folder, "main"), first);
  await call("agent_stop", { task: "c1", how: "interrupt", why });
  await until(() => task("c1").notes().at(-1)?.kind === "rest");
  assert.match(await during(() => commit(folder, "other.txt")), /^Not landed, because something changed while the user was asked: main has 1 commit/);
  assert.equal(gitIn(folder)("log", "-1", "--format=%s", "main"), "change other.txt");
});

test("base: one that is not known has to be named and has to be a local branch that can be moved from here", async (t) => {
  const { call, folder, git, goal, land, inTree, r, user } = await landing(t);
  await goal("one");
  const tree = await inTree("t1", "feat/one", "c1", { base: git("rev-parse", "HEAD") });
  const tip = commit(tree, "one.txt");
  git("tag", "v1");
  await assert.rejects(land(), /It is not known which local branch feat\/one started from\. Name that with base/);
  for (const base of ["v1", "origin/main", "none"]) await assert.rejects(land(undefined, { base }), /is no local branch here/, base);
  await assert.rejects(land(undefined, { base: "feat/one" }), /cannot go into itself/);
  // Checked out where the commander has no say.
  git("branch", "far");
  git("worktree", "add", "--quiet", join(r.dir, "far"), "far");
  await assert.rejects(land(undefined, { base: "far" }), /far is checked out in a folder that is neither yours/);
  user.confirm = true;
  assert.match(await land(undefined, { base: "main" }), /^Landed: main/);
  assert.equal(at(folder, "main"), tip);
  assert.equal(readFileSync(join(folder, "one.txt"), "utf8"), "one.txt\n", "main is checked out there, so its files came along");

  // Work on the branch where it belongs has nothing to land.
  await goal("two");
  await call("agent_start", { role: "coder", title: "made-up", instruction: "report", thread: "t2" });
  await assert.rejects(land("t2"), /It is not known which local branch main started from[^]*goal_status, state "done", thread "t2"/);
});

test("submodule: a branch from a worktree of it lands in the submodule, and the project around it stays as it is", async (t) => {
  const { folder, git, project, goal, land, inTree } = await landing(t);
  const inner = submodule(project, "libs/one");
  const before = git("rev-parse", "HEAD");
  await goal("one");
  const tree = await inTree("t1", "feat/one", "c1", { submodule: "libs/one" });
  const tip = commit(tree, "one.txt");
  assert.match(await land(), new RegExp(`^Landed: main is at ${tip} now`));
  assert.equal(inner.git("rev-parse", "main"), tip);
  assert.equal(readFileSync(join(inner.folder, "one.txt"), "utf8"), "one.txt\n");
  assert.equal(git("rev-parse", "HEAD"), before);
  assert.equal(gitIn(folder)("status", "--porcelain"), "M libs/one");
});
