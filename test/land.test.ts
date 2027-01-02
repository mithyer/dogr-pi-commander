// Bringing the branch of a thread into its base, against real repositories in a scratch folder with stand-ins for the agents and the user.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { Undelivered } from "../src/delivery.ts";
import { snapshot } from "../src/snapshot.ts";
import type { Report } from "../src/tasks.ts";
import { TaskFolder, tasksPlace } from "../src/tasks.ts";
import { pane, repository, submodule, until } from "./fixture.ts";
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
async function landing(t: TestContext, agents = 5, askWait?: number) {
  const space = await inSpace(t, { limits: { agents } }, { askWait });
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

/** Puts the pane of the user that is working into a folder, as the one of another terminal when that is named. */
function userWorksIn(dir: string, folder: string, terminal?: string): void {
  const file = join(dir, "world.json");
  const picture = JSON.parse(readFileSync(file, "utf8"));
  const pane = picture.machines[1].workspaces[0].tabs[0].panes[1];
  pane.foreground.cwd = folder;
  if (terminal) pane.id.native = terminal;
  writeFileSync(file, JSON.stringify(picture));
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

test("clean-up: the landing names the finished agents and where they are", async (t) => {
  const { call, goal, land, inTree, start, rests, ran, task, sent, messages, handlers, ctx } = await landing(t);
  await goal("one");
  const tree = await inTree("t1", "feat/one", "c1");
  commit(tree, "one.txt");
  ran("c1", tree, ["one.txt"], "done");
  await start("debugger", "report", { checks: "c1" });
  await rests("d1");
  ran("d1", tree, [], "done");
  await goal("two", "new");
  await start("planner", "report", { thread: "t2" });
  await rests("p1");
  for (const id of ["c1", "d1", "p1"]) await until(() => sent.some((line) => line.includes(` ${id} handed in`)));
  // pi takes the news into the conversation, also what came of the runs noted here.
  await until(async () => {
    for (const message of messages.splice(0)) await handlers.get("message_end")!({ message: { role: "custom", ...message } }, ctx);
    await handlers.get("message_start")!({ message: {} }, ctx);
    return ["c1", "d1", "p1"].every((id) => !task(id).seen().untold && task(id).seen().notes === task(id).notes().length);
  });
  const landed = await land("t1");
  assert.match(landed, /t1 is landed\.[^]* are still there\. Finished and still open: c1 \("made-up", in the worktree feat\/one\), d1 \("made-up", in the worktree feat\/one\)\. Close them now/);
  for (const id of ["c1", "d1"]) assert.match(await call("agent_stop", { task: id, how: "end", why }), /is closed/);
  assert.doesNotMatch(await call("space_status"), /Finished agents/);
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
  const userIn = (where: string) => userWorksIn(r.dir, where);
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

test("several repositories: a second branch whose base is not known or whose commit arrives late is not dropped when the first lands", async (t) => {
  const { project, goal, land, inTree, ctx } = await landing(t);
  const one = submodule(project, "libs/one");
  const two = submodule(project, "libs/two");
  two.git("branch", "dev");

  await goal("both");
  const firstTree = await inTree("t1", "feat/one", "c1", { submodule: "libs/one" });
  const tip1 = commit(firstTree, "one.txt");
  const secondTree = await inTree("t1", "feat/two", "c2", { submodule: "libs/two", base: two.git("rev-parse", "dev") });
  const tip2 = commit(secondTree, "two.txt");
  const first = await land();
  assert.match(first, /^Landed: main/);
  assert.doesNotMatch(first, /t1 is landed\./, "the second repository still has an unlanded branch");
  assert.equal(one.git("rev-parse", "main"), tip1);
  const second = await land(undefined, { base: "dev" });
  assert.match(second, /^Landed: dev/);
  assert.match(second, /t1 is landed\./);
  assert.equal(two.git("rev-parse", "dev"), tip2);

  await goal("late", "new");
  const thirdTree = await inTree("t2", "feat/three", "c3", { submodule: "libs/one" });
  const tip3 = commit(thirdTree, "three.txt");
  const fourthTree = await inTree("t2", "feat/four", "c4", { submodule: "libs/two" });
  let tip4 = "";
  const { confirm } = ctx.ui;
  ctx.ui.confirm = async (...words) => {
    tip4 = commit(fourthTree, "four.txt");
    return confirm(...words);
  };
  let third: string;
  try {
    third = await land();
  } finally {
    ctx.ui.confirm = confirm;
  }
  assert.match(third, /^Landed: main/);
  assert.doesNotMatch(third, /t2 is landed\./, "the second repository got a commit while the question stood");
  assert.equal(one.git("rev-parse", "main"), tip3);
  const fourth = await land();
  assert.match(fourth, /^Landed: main/);
  assert.match(fourth, /t2 is landed\./);
  assert.equal(two.git("rev-parse", "main"), tip4);
});

test("left: a thread is over only when nothing of it is left, and what is left is named with its folder, branch and reason", async (t) => {
  const { call, git, folder, goal, land, inTree, ran, start, rests, asked, texts } = await landing(t);
  await goal("one");
  const one = await inTree("t1", "feat/one", "c1");
  // Two worktrees of one repository: the first one that lands moves the base of the second.
  const two = await inTree("t1", "feat/two", "c2");
  const three = await inTree("t1", "feat/three", "c3");
  commit(one, "one.txt");
  commit(two, "two.txt");
  writeFileSync(join(three, "rest.txt"), "rest\n");
  const first = await land();
  assert.match(first, /^Landed: main/);
  assert.match(first, /t1 is not over, because this is left of it/);
  assert.ok(first.includes(`- ${two} on feat/two: main has 1 commit(s) that feat/two lacks.`), first);
  assert.ok(first.includes(`- ${three} on feat/three: 1 file(s) in ${three} are not committed`), "nothing is ahead there, and still something is left");
  assert.ok(!first.includes(`- ${one} `), first);
  assert.match(await call("space_status"), /Active goal: one \(thread t1\)/);

  gitIn(two)("merge", "--quiet", "--no-edit", "main");
  gitIn(two)("switch", "--quiet", "--detach");
  await assert.rejects(land(), new RegExp(`Nothing can land now:\n- ${two} on feat/two: No branch is checked out[^]*- ${three} on feat/three: 1 file`));
  gitIn(two)("switch", "--quiet", "feat/two");
  commit(three, "rest.txt");
  gitIn(three)("reset", "--quiet", "--hard", "HEAD~1");
  await start("debugger", "report", { checks: "c3" });
  await rests("d1");
  ran("d1", three, ["check.txt"], "done");
  const second = await land();
  assert.match(second, /^Landed: main/);
  assert.ok(second.includes(`- ${three} on feat/three: No debugger has checked what d1 changed there.`), second);

  // Nothing is asked when only the end of the thread is left.
  await call("review_skip", { task: "d1", reason: "made up" });
  asked.length = texts.length = 0;
  assert.match(await land(), /^Nothing is left to land\. t1 is landed\./);
  assert.deepEqual(asked, []);
  assert.equal(git("log", "-1", "--format=%s", "main").length > 0, true);
  await assert.rejects(land("t1"), /t1 is landed already/);
  assert.equal(at(folder, "feat/two"), at(folder, "main"));
});

test("left: the base that was named is remembered, and a branch whose folder is gone is not forgotten", async (t) => {
  const { call, git, folder, goal, land, inTree } = await landing(t);
  git("branch", "other");
  git("branch", "dev");
  const other = at(folder, "other");
  await goal("one");
  const one = await inTree("t1", "feat/one", "c1", { base: git("rev-parse", "HEAD") });
  const two = await inTree("t1", "feat/two", "c2", { base: "dev" });
  commit(one, "one.txt");
  const tip = commit(two, "two.txt");
  // feat/two is known to go into dev, so only feat/one goes where the call says.
  const first = await land(undefined, { base: "main" });
  assert.match(first, /^Landed: main/);
  assert.ok(first.includes(`- ${two} on feat/two: 1 commit(s) can go into dev: call this again.`), first);

  await call("agent_stop", { task: "c2", how: "end", why });
  await call("worktree_remove", { branch: "feat/two" });
  await assert.rejects(land(undefined, { base: "other" }), /No folder of t1 has feat\/two checked out, and dev lacks commits of it/);
  assert.equal(at(folder, "other"), other, "feat/one has landed, so it goes nowhere else");
  // Its base is gone: the commit it landed with still tells that nothing is left of it.
  git("switch", "--quiet", "other");
  git("branch", "-D", "main");
  await assert.rejects(land(undefined, { base: "other" }), /No folder of t1 has feat\/two checked out/);
  assert.equal(at(folder, "other"), other);
  git("branch", "-f", "dev", tip);
  assert.match(await land(undefined, { base: "other" }), /^Nothing is left to land\. t1 is landed\./);
  assert.equal(at(folder, "other"), other);
});

test("closed for a check: its change stays in sight while its thread is only done, and no more once that landed", async (t) => {
  const { call, goal, land, inTree, ran, start, sent, task } = await landing(t, 2);
  await goal("one");
  const one = await inTree("t1", "feat/one", "c1");
  await goal("two", "new");
  const two = await inTree("t2", "feat/two", "c2");
  commit(two, "two.txt");
  ran("c1", one, ["one.txt"]);
  ran("c2", two, ["two.txt"]);
  // Only one whose report was told can be closed.
  await until(() => sent.filter((line) => line.includes("handed in a report")).length >= 2);
  await until(() => task("c2").seen().notes === task("c2").notes().length);
  assert.match(await start("debugger", "report", { checks: "c1" }), /c2 was closed for it/);
  await call("goal_status", { state: "done", thread: "t2" });
  assert.match(await call("space_status"), /Closed to make room for a check[^\n]*\n\{"task":"c2"/, "its check is still open");
  assert.match(await land("t2"), /t2 is landed/);
  assert.doesNotMatch(await call("space_status"), /Closed to make room/);
});

test("passed: only a check of exactly these commits gives the question the title of one that was passed", async (t) => {
  const { goal, land, inTree, ran, start, rests, asked, texts, user, call } = await landing(t);
  await goal("one");
  const tree = await inTree("t1", "feat/one", "c1");
  commit(tree, "one.txt");
  user.confirm = false;
  /** Asks, and returns the title of the question. Nothing in it says that it waits for good. */
  const question = async () => {
    asked.length = texts.length = 0;
    assert.match(await land(), /^Not landed: the user/);
    assert.equal(asked.length, 1);
    assert.doesNotMatch(texts[0]!, /waits for you/);
    return asked[0];
  };
  const [waits, answered] = ["Landing", "Landing, passed by a debugger"];
  assert.deepEqual(await question(), waits, "nobody looked");
  await call("review_skip", { task: "c1", reason: "made up" }).catch(() => undefined);
  assert.deepEqual(await question(), waits, "the check was left out");
  await start("debugger", "report", { checks: "c1" });
  await rests("d1");
  ran("d1", tree, [], "done");
  assert.deepEqual(await question(), answered);
  ran("d1", tree, [], "rejected");
  assert.deepEqual(await question(), waits, "it did not pass");
  // Files that nobody committed were there when it looked, so it did not see what lands.
  writeFileSync(join(tree, "rest.txt"), "rest\n");
  ran("d1", tree, [], "done");
  rmSync(join(tree, "rest.txt"));
  assert.deepEqual(await question(), waits, "other files were there");
  assert.match(texts[0]!, /passed this commit, but not exactly it/);
  ran("d1", tree, [], "done");
  assert.deepEqual(await question(), answered);
  commit(tree, "two.txt");
  assert.deepEqual(await question(), waits, "it passed an earlier state");
});

test("passed: the check still has to count when the answer comes, and a folder nobody can read stops nothing", async (t) => {
  const { folder, goal, land, inTree, ran, start, rests, ctx } = await landing(t);
  await goal("one");
  const tree = await inTree("t1", "feat/one", "c1");
  await goal("two", "new");
  rmSync(await inTree("t2", "feat/two", "c2"), { recursive: true });
  const tip = commit(tree, "one.txt");
  await start("debugger", "report", { checks: "c1" });
  await rests("d1");
  ran("d1", tree, [], "done");
  const { confirm } = ctx.ui;
  ctx.ui.confirm = async (...words) => (ran("d1", tree, [], "rejected"), confirm(...words));
  assert.match(await land("t1"), /^Not landed: a branch[^]*or its check did/);
  ctx.ui.confirm = confirm;
  assert.match(await land("t1"), /^Landed: main/);
  assert.equal(at(folder, "main"), tip);
});

test("passed: nothing uncommitted in a submodule and no other commit while it looked", async (t) => {
  const { goal, land, inTree, start, rests, asked, user, task } = await landing(t);
  await goal("one");
  const tree = await inTree("t1", "feat/one", "c1");
  const early = commit(tree, "one.txt");
  gitIn(tree)("commit", "--quiet", "--allow-empty", "-m", "empty");
  const tip = gitIn(tree)("rev-parse", "HEAD");
  user.confirm = false;
  await start("debugger", "report", { checks: "c1" });
  await rests("d1");
  /** Notes a run that passed, and returns the title of the question. */
  const title = async (before: object, after: object) => {
    const files = snapshot(tree)!.tree!;
    task("d1").note({ kind: "before", tree: files, commit: tip, ...before, at: Date.now() });
    task("d1").note({ kind: "report", report: { outcome: "done", summary: "made up" }, at: Date.now() });
    task("d1").note({ kind: "after", tree: files, files: [], commit: tip, ...after, at: Date.now() });
    task("d1").note({ kind: "rest", why: "report", at: Date.now() });
    asked.length = 0;
    await land();
    return asked[0];
  };
  assert.equal(await title({}, {}), "Landing, passed by a debugger");
  assert.equal(await title({ commit: early }, {}), "Landing", "an empty commit came in between");
  assert.equal(await title({ inside: true }, {}), "Landing");
  assert.equal(await title({}, { inside: true }), "Landing");
});

test("one question: it shows who works there and the commits, and nothing lands when the check stops to count", async (t) => {
  const { folder, goal, land, inTree, ran, start, rests, asked, texts, ctx, r } = await landing(t);
  await goal("one");
  const tree = await inTree("t1", "feat/one", "c1");
  const tip = commit(tree, "one.txt");
  await start("debugger", "report", { checks: "c1" });
  await rests("d1");
  ran("d1", tree, [], "done");
  // An agent of the user works in the folder in which main is checked out.
  userWorksIn(r.dir, folder);
  const { confirm } = ctx.ui;
  ctx.ui.confirm = async (...words) => (ran("d1", tree, [], "rejected"), confirm(...words));
  asked.length = texts.length = 0;
  assert.match(await land(), /^Not landed: a branch[^]*or its check did/);
  ctx.ui.confirm = confirm;
  assert.match(await land(), /^Landed: main/);
  assert.deepEqual(asked, ["Landing, passed by a debugger", "Landing"]);
  for (const text of texts) assert.match(text, /change one\.txt[^]*1 agent\(s\) of yours are working there\.[^]*Move main forward to [0-9a-f]{12} anyway\?/);
  assert.equal(at(folder, "main"), tip);
});

/**
 * Opens a space in which d1 judged the work of c1 in t1, and c1 then committed something further that nobody looked at.
 *
 * @param t - the test
 * @param first - what d1 said
 * @param further - whether c1 went on after that
 * @returns the space with what the tests about checks need
 */
async function judged(t: TestContext, first: "done" | "rejected", further = true) {
  const space = await landing(t);
  const { call, start, goal, atHome, rests, ran, land, folder, user, asked, r, task } = space;
  await goal("one");
  await atHome("t1", "feat/one", "c1");
  commit(folder, "one.txt");
  await start("debugger", first === "done" ? "report" : "report rejected", { checks: "c1" });
  await rests("d1");
  if (further) {
    await call("agent_send", { task: "c1", instruction: "report" });
    await rests("c1", 2);
    commit(folder, "two.txt");
    ran("c1", folder, ["two.txt"], "done");
  }
  /** Makes sure that nobody decided about what waited: the further change, and the finding that only d1 may clear. */
  const stays = async (when: string) => {
    if (further) assert.match(await call("task_report", { task: "c1" }), /"undecided":\{"task":"c1","files":\["two\.txt"\]/, `${when}, the further change waits for a check`);
    if (first === "rejected") {
      const other = await start("debugger", "report", { checks: "c1", fresh: "made up" });
      assert.match(other, /^Not started: d1 found problems in the work of c1/, `${when}, the finding of d1 stands`);
    }
  };
  /**
   * Gives d1 an instruction that does not say that it is a check, and lets it report `done` on the folder as it is. The call may also be
   * refused, but only with words about the work in t1: no other error is taken for that.
   */
  const passes = async (tool: "agent_send" | "agent_reopen", more: object = {}) => {
    const rested = () => task("d1").notes().filter((note) => note.kind === "rest").length;
    const before = rested();
    const answer = await call(tool, { task: "d1", instruction: "report", ...more }).catch((error: Error) => error.message);
    if (!/^(Sent to|Opened debugger) d1/.test(answer)) return assert.match(answer, /\b(c1|t1)\b/, "it was refused for another reason");
    await until(() => rested() > before);
    ran("d1", folder, [], "done");
  };
  /** Closes d1 with a conversation, so that it can be opened again. The stand-in keeps none. */
  const closes = async () => {
    const session = join(r.dir, "d1.jsonl");
    writeFileSync(session, "made-up");
    task("d1").note({ ...task("d1").notes().findLast((note) => note.kind === "started")!, session });
    await call("agent_stop", { task: "d1", how: "end", why });
  };
  /** Names the questions of a landing that the user says no to. "Landing" alone says that no debugger passed it. */
  const landAsks = async (thread: string) => {
    user.confirm = false;
    asked.length = 0;
    await land(thread);
    return asked;
  };
  return { ...space, stays, passes, closes, landAsks };
}

for (const first of ["done", "rejected"] as const) {
  for (const more of [{}, { thread: "none" }]) {
    test(`no check: with no goal open, an instruction ${"thread" in more ? "outside of all" : "that names none"} settles nothing after d1 said ${first}`, async (t) => {
      const { call, stays, passes, landAsks } = await judged(t, first);
      await call("goal_status", { state: "done", thread: "t1" });
      await stays("before");
      await passes("agent_send", more);
      await stays("after");
      assert.deepEqual(await landAsks("t1"), ["Landing"]);
    });
  }

  test(`no check: a debugger that is named for finding a cause does not pass the work it once checked, after it said ${first}`, async (t) => {
    const { start, rests, ran, folder, stays, passes, landAsks } = await judged(t, first);
    await stays("before");
    // Without `checks` this is no check. Taken at its word when it names d1 for it, else a new one does it.
    if (/"task":"d1"/.test(await start("debugger", "report"))) {
      await passes("agent_send");
    } else {
      await rests("d2");
      ran("d2", folder, [], "done");
    }
    await stays("after");
    assert.deepEqual(await landAsks("t1"), ["Landing"]);
  });
}

test("no check: a debugger that is opened again with no goal open, without naming one, settles nothing", async (t) => {
  const { call, stays, passes, closes, landAsks } = await judged(t, "rejected");
  await call("goal_status", { state: "done", thread: "t1" });
  await closes();
  await passes("agent_reopen");
  await stays("after");
  assert.deepEqual(await landAsks("t1"), ["Landing"]);
});

for (const more of [{}, { thread: "none" }]) {
  test(`no check: with its goal parked, d1 does not clear its own finding by an instruction ${"thread" in more ? "outside of all" : "that names none"}`, async (t) => {
    const { call, stays, passes, landAsks } = await judged(t, "rejected", false);
    await call("goal_status", { state: "parked", thread: "t1" });
    await stays("before");
    await passes("agent_send", more);
    await stays("after");
    await call("goal_status", { state: "active", thread: "t1" });
    assert.deepEqual(await landAsks("t1"), ["Landing"]);
  });
}

for (const state of ["parked", "done"]) {
  test(`no check: what a coder left in a ${state} goal is not settled by a debugger in another one, once the coder is in none`, async (t) => {
    const { call, goal, rests, task, stays, passes, landAsks } = await judged(t, "done");
    await call("goal_status", { state, thread: "t1" });
    await call("agent_send", { task: "c1", instruction: "report" });
    await rests("c1", 3);
    assert.equal(task("c1").orders().at(-1)?.thread, undefined);
    await stays("before");
    await goal("two");
    await passes("agent_send");
    assert.equal(task("d1").orders().at(-1)?.thread, "t2");
    await stays("after");
    assert.doesNotMatch(await call("space_status"), /^Finished agents[^\n]* c1 /m);
    await call("goal_status", { state: "parked", thread: "t2" });
    if (state === "parked") await call("goal_status", { state: "active", thread: "t1" });
    assert.deepEqual(await landAsks("t1"), ["Landing"]);
    if (state === "done") return;
    // Sent with that very thread it does settle it, as the line to the commander says.
    await passes("agent_send", { thread: "t1" });
    assert.doesNotMatch(await call("task_report", { task: "c1" }), /"undecided"/);
  });
}

test("no check: what the commander left unchecked after a finding is not passed by an instruction that names no goal", async (t) => {
  const { call, passes, landAsks } = await judged(t, "rejected");
  await call("review_skip", { task: "c1", reason: "made up" });
  await call("goal_status", { state: "done", thread: "t1" });
  await passes("agent_send");
  assert.deepEqual(await landAsks("t1"), ["Landing"]);
});

test("no check: a debugger that goes on in another goal does not pass the work of somebody it never checked", async (t) => {
  const { call, start, goal, rests, ran, folder, passes, landAsks } = await judged(t, "done", false);
  await call("goal_status", { state: "done", thread: "t1" });
  await goal("two");
  await call("branch_add", { branch: "feat/two", why });
  await start("coder", "report", { thread: "t2", fresh: "made up" });
  await rests("c2");
  commit(folder, "other.txt");
  ran("c2", folder, ["other.txt"], "done");
  await passes("agent_send");
  assert.match(await call("task_report", { task: "c2" }), /"undecided":\{"task":"c2","files":\["other\.txt"\]/);
  assert.deepEqual(await landAsks("t2"), ["Landing"]);
});

test("no check: a debugger that looks at another debugger does not pass the work", async (t) => {
  const { start, rests, ran, folder, stays, landAsks } = await judged(t, "done");
  assert.match(await start("debugger", "report", { checks: "d1" }), /^Started debugger d2/);
  await rests("d2");
  ran("d2", folder, [], "done");
  await stays("after");
  assert.deepEqual(await landAsks("t1"), ["Landing"]);
});

test("passed: a check that names a goal that is over counts for that goal", async (t) => {
  const { call, start, rests, ran, folder, texts, landAsks } = await judged(t, "done");
  await call("goal_status", { state: "done", thread: "t1" });
  assert.match(await start("debugger", "report", { checks: "c1", thread: "t1", fresh: "made up" }), /^Started debugger d2/);
  await rests("d2");
  ran("d2", folder, [], "done");
  assert.deepEqual(await landAsks("t1"), ["Landing, passed by a debugger"]);
  assert.match(texts.at(-1)!, /The debugger d2 passed exactly this\./);
});

test("taken over: a thread that goes on with a branch another one landed has not landed anything by that", async (t) => {
  const { call, folder, goal, land, inTree, start, rests } = await landing(t);
  await goal("one");
  const tree = await inTree("t1", "feat/one", "c1");
  commit(tree, "one.txt");
  assert.match(await land(), /t1 is landed/);
  await goal("two", "new");
  await start("coder", "report", { worktree: "feat/one", thread: "t2", fresh: "made up" });
  await rests("c2");
  await assert.rejects(land("t2"), /feat\/one has no commit that main lacks/);
  assert.match(await call("space_status"), /Active goal: two \(thread t2\)/);
  const tip = commit(tree, "two.txt");
  assert.match(await land("t2"), /t2 is landed/);
  assert.equal(at(folder, "main"), tip);
});

/** A thread whose branch has a commit, in a space whose user answers later, when the test says so. */
async function later(t: TestContext) {
  const space = await landing(t, 5, 20);
  await space.goal("one");
  const tree = await space.inTree("t1", "feat/one", "c1");
  const tip = commit(tree, "one.txt");
  /** The answers that pi waits for. */
  const open: ((yes: boolean) => void)[] = [];
  const { confirm } = space.ctx.ui;
  space.ctx.ui.confirm = async (...words) => {
    await confirm(...words);
    return new Promise<boolean>((resolve) => open.push(resolve));
  };
  space.asked.length = space.sent.length = 0;
  /** Waits for the message that brings the answer. */
  const word = async (pattern: RegExp) => void (await until(() => space.sent.some((line) => pattern.test(line))));
  return { ...space, tree, tip, open, word };
}

test("later: the question stays open while another goal goes on, and the same call lands after a yes, once", async (t) => {
  const { goal, land, start, rests, folder, tree, tip, open, word, asked, r, scope } = await later(t);
  const first = at(folder, "main");
  const said = await land();
  assert.match(said, /^The user is asked whether to bring feat\/one into main and has not answered yet, so nothing was done\./);
  assert.match(said, /do not call branch_land for t1 again before you are woken/);
  // What belongs to another goal is not held up.
  await goal("two", "new");
  await start("coder", "report", { thread: "t2", fresh: "made up" });
  await rests("c2");
  assert.match(await land("t1"), /^The user is asked/);
  assert.deepEqual([asked, at(folder, "main")], [["Landing"], first], "it is asked once");
  /** What the next start would tell, should this one end now. */
  const notes = () => new Undelivered(r.env, scope.key).notes.map(({ text }) => text);
  assert.match(notes().join(), /closed together with dgrm.*bring feat\/one into main\? .*the user is asked anew/);

  open[0]!(true);
  await word(/^\[note of dgrm, not a message of the user\] The question whether to bring feat\/one into main was answered with yes\. Nothing is done yet: call branch_land for t1 again/);
  assert.equal(at(folder, "main"), first, "only the call does it");
  assert.match(await land("t1"), /^Landed: main/);
  assert.deepEqual([asked.length, at(folder, "main")], [1, tip]);

  await goal("three", "new");
  await start("coder", "report", { worktree: "feat/one", thread: "t3", fresh: "made up" });
  await rests("c3");
  commit(tree, "two.txt");
  assert.match(await land("t3"), /^The user is asked/, "the yes was for one landing");
  assert.equal(at(folder, "main"), tip);
});

test("later: a yes does not count for a branch that moved, and a no is told and lands nothing", async (t) => {
  const { land, folder, tree, tip, open, word, asked } = await later(t);
  const first = at(folder, "main");
  await land();
  commit(tree, "late.txt");
  open[0]!(true);
  await word(/was answered with yes/);
  assert.match(await land(), /^The user is asked/, "what would land now is asked about");
  assert.deepEqual([asked.length, at(folder, "main")], [2, first]);
  // Back to what the user agreed to first, but they were shown something else since.
  gitIn(tree)("reset", "--quiet", "--hard", tip);
  assert.match(await land(), /^The user is asked/);
  assert.deepEqual([asked.length, at(folder, "main")], [3, first]);
  open[2]!(false);
  await word(/The user said no to this: bring feat\/one into main\. Nothing was done\./);
  assert.match(await land(), /^The user is asked/);
  assert.equal(at(folder, "main"), first);
});

test("later: one yes lands also where somebody works", async (t) => {
  const { land, folder, tip, open, word, asked, texts, r } = await later(t);
  userWorksIn(r.dir, folder);
  assert.match(await land(), /^The user is asked/);
  assert.match(texts.at(-1)!, /change one\.txt[^]*working there/);
  open[0]!(true);
  await word(/was answered with yes/);
  assert.match(await land(), /^Landed: main/);
  assert.deepEqual([asked.length, at(folder, "main")], [1, tip]);
});

test("later: the yes holds only for those who were shown to work there", async (t) => {
  const { land, folder, open, word, asked, r } = await later(t);
  const first = at(folder, "main");
  userWorksIn(r.dir, folder);
  await land();
  userWorksIn(r.dir, folder, "made-up");
  open[0]!(true);
  await word(/was answered with yes/);
  assert.match(await land(), /^The user is asked/, "as many, but somebody else");
  assert.deepEqual([asked.length, at(folder, "main")], [2, first]);
});

test("later: /stop takes the question back, and that is no answer", async (t) => {
  const { land, commands, ctx, folder, open, sent, asked } = await later(t);
  const first = at(folder, "main");
  await land();
  Object.assign(ctx, { abort: () => {}, waitForIdle: async () => {} });
  await commands.get("dgrm-stop-all")!.handler("", ctx);
  open[0]!(true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(!sent.some((line) => /answered with yes|said no/.test(line)), sent.join("\n"));
  await assert.rejects(land("t1"), /t1 is parked/);
  assert.deepEqual([asked.length, at(folder, "main")], [1, first]);
});

test("later: a commander that closes leaves word of the open question, one that begins another conversation does not", async (t) => {
  for (const reason of ["quit", "new"]) {
    const { land, handlers, r, scope, open, sent } = await later(t);
    const notes = () => new Undelivered(r.env, scope.key).notes;
    await land();
    assert.equal(notes().length, 1);
    await handlers.get("session_shutdown")!({ type: "session_shutdown", reason });
    open[0]!(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(notes().length, reason === "quit" ? 1 : 0, reason);
    assert.ok(notes().every(({ wake }) => wake), "only one that goes on is woken for it");
    assert.ok(!sent.some((line) => /answered with yes/.test(line)));
  }
});

test("later, gone: a yes does not outlive a call that found the branch could not land, also when all is as before", async (t) => {
  const { land, folder, open, word, asked, sent } = await later(t);
  const first = at(folder, "main");
  await land();
  open[0]!(true);
  await word(/was answered with yes.*with thread "t1" and otherwise the same parameters/);
  commit(folder, "other.txt");
  await assert.rejects(land(), /main has 1 commit\(s\) that feat\/one lacks/);
  gitIn(folder)("reset", "--quiet", "--hard", first);
  assert.match(await land(), /^The user is asked/);
  assert.deepEqual([asked.length, at(folder, "main")], [2, first]);
  // A question that is still open then goes as well, and the model hears of that.
  commit(folder, "other.txt");
  await assert.rejects(land(), /lacks[^]*The question about it that was still open is closed without an answer/);
  sent.length = 0;
  open[1]!(true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(sent, []);
});

test("later, gone: with its thread the question goes, and a call that names none of several threads changes nothing", async (t) => {
  const { call, goal, land, folder, open, word, asked, tip } = await later(t);
  const first = at(folder, "main");
  await land();
  assert.match(await call("goal_status", { state: "parked", thread: "t1" }), /is parked now\..*Its question to the user is closed without an answer\./);
  await goal("one", "t1");
  await goal("two", "new");
  assert.match(await land("t1"), /^The user is asked/);
  open[1]!(true);
  await word(/was answered with yes/);
  await assert.rejects(land(), /2 threads are open/);
  await goal("one, nearly done", "t1");
  assert.equal(at(folder, "main"), first);
  assert.match(await land("t1"), /^Landed: main/);
  assert.deepEqual([asked.length, at(folder, "main")], [2, tip]);
});

for (const busy of [false, true]) {
  test(`later, done: the answer about a thread that was done before the question wakes the model ${busy ? "after its run" : "at rest"}`, async (t) => {
    const { call, land, folder, open, word, asked, sent, tip, user, handlers, ctx } = await later(t);
    const first = at(folder, "main");
    await call("goal_status", { state: "done", thread: "t1" });
    /** Answers the newest question, while the model works or at rest, and waits until the model hears of it. */
    const answer = async (yes: boolean, pattern: RegExp) => {
      sent.length = 0;
      user.idle = !busy;
      open.at(-1)!(yes);
      if (busy) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.deepEqual(sent, [], "it waits for the end of the run");
        user.idle = true;
        await handlers.get("agent_settled")!({ aborted: false }, ctx);
      }
      await word(pattern);
      assert.equal(sent.length, 1, "it is told once");
    };
    assert.match(await land("t1"), /^The user is asked/);
    await answer(false, /The user said no to this: bring feat\/one into main\. Nothing was done\./);
    assert.match(await land("t1"), /^The user is asked/, "a no is no permission");
    await answer(true, /was answered with yes\. Nothing is done yet: call branch_land for t1 again/);
    assert.equal(at(folder, "main"), first, "only the call does it");
    assert.match(await land("t1"), /^Landed: main/);
    assert.deepEqual([asked.length, at(folder, "main")], [2, tip]);
  });
}

test("later, over: an answer that waits is dropped with its yes when its thread ends or is parked meanwhile", async (t) => {
  for (const state of ["done", "dropped", "parked"]) {
    const { call, goal, land, folder, open, asked, sent, user, handlers, ctx, r, scope } = await later(t);
    const first = at(folder, "main");
    await land();
    user.idle = false;
    open[0]!(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await call("goal_status", { state, thread: "t1" });
    sent.length = 0;
    user.idle = true;
    await handlers.get("agent_settled")!({ aborted: false }, ctx);
    assert.ok(!sent.some((line) => /answered with yes/.test(line)), `${state}: ${sent.join("\n")}`);
    assert.deepEqual(new Undelivered(r.env, scope.key).notes.filter(({ text }) => /closed together with dgrm/.test(text)), [], state);
    if (state === "dropped") await assert.rejects(land("t1"), /t1 is dropped already/);
    else {
      if (state === "parked") await goal("one", "t1");
      assert.match(await land("t1"), /^The user is asked/, `${state}: the yes is gone, too`);
    }
    assert.deepEqual([asked.length, at(folder, "main")], [state === "dropped" ? 1 : 2, first], state);
  }
});

test("while the question stands: a rejection that arrives while the question is open stops a landing that had not passed either", async (t) => {
  const { folder, goal, land, inTree, ran, start, rests, ctx } = await landing(t);
  await goal("one");
  const tree = await inTree("t1", "feat/one", "c1");
  commit(tree, "one.txt");
  await start("debugger", "report", { checks: "c1" });
  await rests("d1");
  ran("d1", tree, [], "done");
  // Another commit arrives after the check, so the question shows an earlier pass and not a current one.
  commit(tree, "two.txt");
  const first = at(folder, "main");
  const { confirm } = ctx.ui;
  ctx.ui.confirm = async (...words) => (ran("d1", tree, [], "rejected"), confirm(...words));
  try {
    assert.match(await land(), /^Not landed: a branch[^]*or its check did/);
  } finally {
    ctx.ui.confirm = confirm;
  }
  assert.equal(at(folder, "main"), first);
});

test("while the question stands: a second user agent in another space is not hidden by one that left this space", async (t) => {
  const { folder, goal, land, inTree, ctx, r } = await landing(t);
  await goal("one");
  const tree = await inTree("t1", "feat/one", "c1");
  commit(tree, "one.txt");
  const first = at(folder, "main");
  const file = join(r.dir, "world.json");
  /** Puts one working user pane of this space and `other` working user panes of another space into the target folder. */
  const setPanes = (here: boolean, other: number) => {
    const picture = JSON.parse(readFileSync(file, "utf8"));
    picture.machines[1].workspaces[0].tabs[0].panes[1].foreground.cwd = here ? folder : "/work/app";
    picture.machines[1].workspaces[1].tabs[0].panes = Array.from({ length: other }, (_, i) =>
      pane(`t${4 + i}`, { cwd: folder, foreground: { name: "zsh", cwd: folder }, activity: { state: "working", failed: false } }),
    );
    writeFileSync(file, JSON.stringify(picture));
  };
  setPanes(true, 1);
  const { confirm } = ctx.ui;
  // The pane in this space leaves while a second pane in another space starts working in the target folder.
  ctx.ui.confirm = async (...words) => (setPanes(false, 2), confirm(...words));
  try {
    assert.match(await land(), /^Not landed: a branch, or who works there, changed/);
  } finally {
    ctx.ui.confirm = confirm;
  }
  assert.equal(at(folder, "main"), first);
});
