// The git steps the commander takes itself, against real repositories in a scratch folder. No network is used: the remote is a folder.

import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { listed } from "../extensions/commander.ts";
import { Undelivered } from "../src/delivery.ts";
import { STOP_ALL, STOP_RUN } from "../src/launch.ts";
import { answersLater, inSpace } from "./space.ts";
import { repository, until } from "./fixture.ts";

/** Opens a space whose folder is a repository with a remote that has its first commit. */
async function withRemote(t: TestContext, askWait?: number) {
  const space = await inSpace(t, {}, { askWait });
  const { folder, git } = repository(space.ctx.cwd);
  const remote = join(space.ctx.cwd, "remote.git");
  git("init", "--quiet", "--bare", "-b", "main", remote);
  git("remote", "add", "origin", remote);
  git("push", "--quiet", "-u", "origin", "main");
  space.ctx.cwd = folder;
  /** Changes a file and commits it. */
  const commit = (file: string, text: string) => {
    writeFileSync(join(folder, file), text);
    git("add", "--", file);
    git("commit", "--quiet", "-m", `change ${file}`);
  };
  /** What the remote has under a name. */
  const there = (ref: string) => git("ls-remote", remote, ref).split("\t")[0];
  return { ...space, folder, git, remote, commit, there };
}

test("listed: a long list says how much is left out", () => {
  assert.deepEqual(listed(["a\nb"]).length, 1);
  assert.equal(listed(Array.from({ length: 42 }, (_, i) => `f${i}`)).at(-1), "- and 2 more");
});

test("local branch: only a branch of this repository counts as what a new one started from", async (t) => {
  const { scope, folder, git } = await withRemote(t);
  assert.equal(await scope.localBranch(folder), "main");
  assert.equal(await scope.localBranch(folder, "main"), "main");
  git("tag", "v1");
  for (const base of ["origin/main", "v1", git("rev-parse", "HEAD"), "none"]) assert.equal(await scope.localBranch(folder, base), undefined, base);
  git("switch", "-q", "--detach");
  assert.equal(await scope.localBranch(folder), undefined);
});

test("commit: only the named files, only after a yes, and only what was there when it was asked", async (t) => {
  const { call, git, folder, user, ctx, asked, texts, start } = await withRemote(t);
  writeFileSync(join(folder, "a.txt"), "two\n");
  writeFileSync(join(folder, "new file.txt"), "new\n");
  const one = { files: ["new file.txt"], message: "feat: add a file\n\nWith a reason.", why: "a rest" };
  await assert.rejects(call("git_commit", { ...one, files: ["none.txt"] }), /no files with changes: "none\.txt"/);
  await assert.rejects(call("git_commit", { ...one, files: ["."] }), /no files with changes/);
  await assert.rejects(call("git_commit", { ...one, message: "a\x1b[2J" }), /cannot be shown/);
  assert.deepEqual(asked, []);

  user.confirm = false;
  assert.match(await call("git_commit", one), /^Not committed: the user/);
  assert.match(texts[0]!, /^Next step: commit 1 file\(s\) on main\nWhy, says the commander: a rest\n[^]*- new file\.txt\n\nIts message:\nfeat: add a file\n\nWith a reason\./);
  assert.equal(git("log", "-1", "--format=%s"), "first");

  // Somebody changes the file while the question stands.
  const { confirm } = ctx.ui;
  ctx.ui.confirm = async () => (writeFileSync(join(folder, "new file.txt"), "other\n"), true);
  assert.match(await call("git_commit", one), /^Not committed: the files or the branch changed/);
  ctx.ui.confirm = confirm;

  user.confirm = true;
  assert.match(await call("git_commit", one), /^Committed 1 file\(s\) on main: [0-9a-f]{40}\. 1 file\(s\) are still not committed/);
  assert.equal(git("log", "-1", "--format=%B", "--name-only"), "feat: add a file\n\nWith a reason.\n\n\nnew file.txt");

  user.picks = ["Leave"];
  await start("coder", "work");
  await assert.rejects(call("git_commit", { ...one, files: ["a.txt"] }), /c1 .* is working in/);
});

test("push: the user sees the commits each time, nothing is forced and nothing else goes along", async (t) => {
  const { call, git, folder, commit, there, user, asked, texts, remote } = await withRemote(t);
  assert.match(await call("git_push", { why: "x" }), /^Nothing to push/);
  assert.deepEqual(asked, []);
  // Settings that would take more along.
  git("config", "push.followTags", "true");
  commit("a.txt", "two\n");
  git("tag", "-a", "-m", "one", "v1");
  writeFileSync(join(folder, "rest.txt"), "rest\n");

  user.confirm = false;
  assert.match(await call("git_push", { why: "done" }), /^Not pushed/);
  assert.match(texts[0]!, /^Next step: push the branch main to origin\n[^]*To origin: .*remote\.git\n\n1 commit\(s\) go out:\n- [0-9a-f]+ change a\.txt\n\n1 file\(s\) are not committed/);
  assert.notEqual(there("refs/heads/main"), git("rev-parse", "HEAD"));

  user.confirm = true;
  assert.match(await call("git_push", { why: "done" }), /^Pushed the branch main to origin, 1 commit\(s\)/);
  assert.equal(there("refs/heads/main"), git("rev-parse", "HEAD"));
  assert.equal(there("refs/tags/v1"), "");
  assert.match(await call("git_push", { why: "release", tag: "v1" }), /^Pushed the tag v1/);
  assert.match(texts.at(-1)!, /can start a release[^]*It brings no new commits/);
  assert.equal(there("refs/tags/v1"), git("rev-parse", "v1"));
  git("tag", "-f", "-a", "-m", "moved", "v1");
  await assert.rejects(call("git_push", { why: "x", tag: "v1" }), /another tag v1 already/);

  // A new branch follows the one on the remote afterwards.
  git("switch", "--quiet", "-c", "feat/x");
  commit("b.txt", "b\n");
  await call("git_push", { why: "x" });
  assert.match(texts.at(-1)!, /does not have this branch yet[^]*1 commit\(s\) go out/);
  assert.equal(git("rev-parse", "--abbrev-ref", "@{upstream}"), "origin/feat/x");

  // The remote went another way.
  git("commit", "--quiet", "--amend", "-m", "again");
  const before = asked.length;
  await assert.rejects(call("git_push", { why: "x" }), /never forced/);
  assert.equal(asked.length, before);

  const hook = join(folder, ".git/hooks/pre-push");
  git("reset", "--quiet", "--hard", "origin/feat/x");
  commit("c.txt", "c\n");
  writeFileSync(hook, "#!/bin/sh\necho 'no https://me:secret@example.invalid/x' >&2\nexit 1\n");
  chmodSync(hook, 0o755);
  await assert.rejects(call("git_push", { why: "x" }), (error: Error) => /Git refused: no https:\/\/example\.invalid/.test(error.message) && !/secret/.test(error.message));
  assert.ok(remote);
});

test("push: it needs a remote and a branch, and says which one it cannot choose", async (t) => {
  const { call, git } = await withRemote(t);
  git("switch", "--quiet", "--detach");
  await assert.rejects(call("git_push", { why: "x" }), /No branch is checked out/);
  git("switch", "--quiet", "-c", "own");
  git("remote", "rename", "origin", "one");
  git("remote", "add", "two", "/made-up");
  await assert.rejects(call("git_push", { why: "x" }), /which remote is meant: one, two/);
  await assert.rejects(call("git_push", { why: "x", tag: "--force" }), /cannot be used/);
});

test("pull: the branch only moves forward, and never under a working agent", async (t) => {
  const { call, git, folder, commit, start, asked } = await withRemote(t);
  assert.match(await call("git_pull", { why: "x" }), /Nothing new on origin\/main/);
  commit("a.txt", "two\n");
  const newer = git("rev-parse", "HEAD");
  git("push", "--quiet");
  /** Goes back to the first commit, as if somebody else had pushed. */
  const back = () => git("reset", "--quiet", "--hard", "HEAD~1");
  back();
  assert.match(await call("git_pull", { why: "x" }), /Moved .* forward to origin\/main, 1 commit\(s\)\.\n.*\n- [0-9a-f]+ change a\.txt/);
  assert.equal(git("rev-parse", "HEAD"), newer);

  // A changed file in the way stays as it is.
  back();
  writeFileSync(join(folder, "a.txt"), "mine\n");
  await assert.rejects(call("git_pull", { why: "x" }), /Git refused/);
  git("checkout", "--quiet", "--", "a.txt");

  commit("b.txt", "b\n");
  const own = git("rev-parse", "HEAD");
  assert.match(await call("git_pull", { why: "x" }), /Not moved: 1 commit\(s\) here/);
  assert.equal(git("rev-parse", "HEAD"), own);
  back();
  await start("coder", "work");
  assert.match(await call("git_pull", { why: "x" }), /^Fetched from origin\. Not moved: c1/);
  assert.deepEqual(asked, []);
});

test("switch: only to a branch that exists, and not over changes", async (t) => {
  const { call, git, folder } = await withRemote(t);
  git("branch", "old");
  git("push", "--quiet", "origin", "main:far");
  git("fetch", "--quiet");
  await assert.rejects(call("branch_switch", { branch: "none", why: "x" }), /Git refused/);
  await assert.rejects(call("branch_switch", { branch: "-", why: "x" }), /cannot be used/);
  assert.match(await call("branch_switch", { branch: "old", why: "x" }), /is on old now\. Before it was on main/);
  await call("branch_switch", { branch: "far", why: "x" });
  assert.equal(git("rev-parse", "--abbrev-ref", "@{upstream}"), "origin/far");
  writeFileSync(join(folder, "a.txt"), "two\n");
  await assert.rejects(call("branch_switch", { branch: "main", why: "x" }), /1 file\(s\) in .*repo are not committed/);
});

test("tag: a new one stays here, and one that exists is not moved", async (t) => {
  const { call, git, commit, there } = await withRemote(t);
  assert.match(await call("tag_add", { name: "v1", message: "One" }), /^Made the tag v1 at [0-9a-f]{40}/);
  assert.equal(git("cat-file", "-t", "v1"), "tag");
  assert.equal(there("refs/tags/v1"), "");
  commit("a.txt", "two\n");
  await assert.rejects(call("tag_add", { name: "v1", message: "Again" }), /already exists/);
  await assert.rejects(call("tag_add", { name: "v2", message: "x", commit: "none" }), /no such commit/);
});

/** The same with a user who answers later, when the test says so. */
async function later(t: TestContext) {
  const space = await withRemote(t, 20);
  const answer = answersLater(space);
  return { ...space, yes: (heard?: boolean) => answer(true, heard) };
}

test("later: a commit takes what the user saw, and not what was written into the files while the question was open", async (t) => {
  const { call, git, folder, asked, yes } = await later(t);
  const write = (text: string) => writeFileSync(join(folder, "a.txt"), text);
  const one = { files: ["a.txt"], message: "feat: change a file", why: "a rest" };
  write("seen\n");
  assert.match(await call("git_commit", one), /^The user is asked whether to commit 1 file\(s\) on main and has not answered yet/);
  write("not seen\n");
  await yes();
  assert.equal(git("log", "-1", "--format=%s"), "first", "only a call commits");
  assert.match(await call("git_commit", one), /^The user is asked/);
  assert.equal(asked.length, 2);
  await yes();
  // The yes is for this message and this branch as well.
  assert.match(await call("git_commit", { ...one, message: "feat: something else" }), /^The user is asked/);
  await yes();
  git("switch", "--quiet", "-c", "side");
  assert.match(await call("git_commit", one), /^The user is asked/);
  assert.equal(git("log", "-1", "--format=%s"), "first");
  await yes();
  // Another reason and another file change nothing about it.
  writeFileSync(join(folder, "other.txt"), "other\n");
  assert.match(await call("git_commit", { ...one, why: "in other words" }), /^Committed 1 file\(s\) on side/);
  assert.equal(git("show", "HEAD:a.txt"), "not seen");
  assert.equal(asked.length, 4);
  // The same content once more is another commit.
  git("reset", "--quiet", "--mixed", "HEAD~1");
  assert.match(await call("git_commit", one), /^The user is asked/);
});

test("later: a push sends the commits that the user saw, and nothing when there are others", async (t) => {
  const { call, git, commit, there, asked, yes } = await later(t);
  const first = git("rev-parse", "HEAD");
  commit("a.txt", "two\n");
  assert.match(await call("git_push", { why: "x" }), /^The user is asked whether to push the branch main to origin/);
  commit("b.txt", "b\n");
  await yes();
  assert.match(await call("git_push", { why: "x" }), /^The user is asked/);
  await yes();
  assert.equal(there("refs/heads/main"), first, "only a call pushes");
  // Another place under the same name.
  const url = git("remote", "get-url", "origin");
  git("remote", "set-url", "--push", "origin", `${url}/`);
  assert.match(await call("git_push", { why: "x" }), /^The user is asked/);
  await yes();
  assert.match(await call("git_push", { why: "x" }), /^Pushed the branch main to origin, 2 commit\(s\)/);
  assert.equal(there("refs/heads/main"), git("rev-parse", "HEAD"));
  assert.equal(asked.length, 3);
  git("push", "--quiet", "--force", url, `${first}:refs/heads/main`);
  assert.match(await call("git_push", { why: "x" }), /^The user is asked/, "the yes was for one push");
});

test("later: a push yes is gone once the remote already has it, even if the remote moves back later", async (t) => {
  const { call, git, commit, there, asked, yes } = await later(t);
  const first = git("rev-parse", "HEAD");
  const url = git("remote", "get-url", "origin");
  commit("a.txt", "two\n");
  assert.match(await call("git_push", { why: "x" }), /^The user is asked whether to push the branch main to origin/);
  await yes();
  // Pushed outside the commander, so the call finds nothing left to push.
  git("push", "--quiet", "origin", "main");
  assert.match(await call("git_push", { why: "x" }), /^Nothing to push:/);
  // Later the remote is rolled back: the earlier yes must not push it back without asking.
  git("push", "--quiet", "--force", url, `${first}:refs/heads/main`);
  assert.match(await call("git_push", { why: "x" }), /^The user is asked/, "the earlier yes is gone");
  assert.equal(there("refs/heads/main"), first);
  assert.equal(asked.length, 2);
});

test("later: a commit yes is gone once the files had no changes, even if the same changes come back", async (t) => {
  const { call, git, folder, asked, yes } = await later(t);
  const one = { files: ["a.txt"], message: "feat: change a file", why: "a rest" };
  writeFileSync(join(folder, "a.txt"), "two\n");
  await call("git_commit", one);
  await yes();
  // Somebody else commits it, and takes that back after the call.
  git("commit", "--quiet", "-a", "-m", "theirs");
  await assert.rejects(call("git_commit", one), /These are no files with changes/);
  git("reset", "--quiet", "--mixed", "HEAD~1");
  assert.match(await call("git_commit", one), /^The user is asked/);
  assert.deepEqual([asked.length, git("log", "-1", "--format=%s")], [2, "first"]);
  await yes();
  // Before it is known which files are meant no yes can be told from another.
  await assert.rejects(call("git_commit", { ...one, worktree: "none" }));
  assert.match(await call("git_commit", one), /^The user is asked/);
});

test("push: what changed while the question stood is not pushed", async (t) => {
  const { call, git, commit, there, ctx, remote } = await withRemote(t);
  const first = git("rev-parse", "HEAD");
  commit("a.txt", "two\n");
  commit("b.txt", "b\n");
  git("push", "--quiet", "origin", "HEAD~1:refs/heads/main");
  const { confirm } = ctx.ui;
  // The remote goes back, so more would go out than the user sees.
  ctx.ui.confirm = async (...words) => (git("push", "--quiet", "--force", remote, `${first}:refs/heads/main`), confirm(...words));
  assert.match(await call("git_push", { why: "x" }), /^Not pushed: the branch, the tag or the remote changed while the user was asked/);
  ctx.ui.confirm = confirm;
  assert.equal(there("refs/heads/main"), first);
  assert.match(await call("git_push", { why: "x" }), /^Pushed the branch main to origin, 2 commit\(s\)/);
});

test("later: no reminder of a goal whose work waits for the user, also beside another goal", async (t) => {
  const { call, commit, folder, start, sent, handlers } = await later(t);
  await call("goal_status", { state: "active", summary: "one" });
  await start("coder", "report", { thread: "t1" });
  await until(() => sent.some((line) => line.includes("handed in a report")));
  await call("review_skip", { task: "c1", reason: "small" });
  await call("goal_status", { state: "active", summary: "two", thread: "new" });
  commit("a.txt", "two\n");
  writeFileSync(join(folder, "b.txt"), "b\n");
  for (const [tool, params] of [["git_push", { why: "x" }], ["git_commit", { files: ["b.txt"], message: "feat: b", why: "x" }]] as const) {
    assert.match(await call(tool, params), /^The user is asked/);
    await call("goal_status", { state: "active", summary: "two", thread: "t2" });
    sent.length = 0;
    await handlers.get("agent_settled")!({});
    assert.ok(sent.some((line) => /still open \("two"\)/.test(line)) && !sent.some((line) => /"one"/.test(line)), `${tool}: ${sent.join("|")}`);
    await handlers.get("session_shutdown")!({ reason: "new" });
  }
});

test("later, busy: an answer waits for the end of the run, and is not told when it is used up, asked anew or taken back by then", async (t) => {
  const { call, git, folder, asked, yes, user, sent, handlers, commands, ctx, notified, r, scope } = await later(t);
  const write = (file: string, text: string) => writeFileSync(join(folder, file), text);
  const one = (file: string) => ({ files: [file], message: `feat: change ${file}`, why: "a rest" });
  const notes = () => new Undelivered(r.env, scope.key).notes.length;
  const told = () => sent.filter((line) => /was answered with yes/.test(line));
  /** The run ends. */
  const settled = async (aborted = false) => {
    user.idle = true;
    await handlers.get("agent_settled")!({ aborted }, ctx);
  };
  write("a.txt", "two\n");
  write("b.txt", "b\n");
  await call("git_commit", one("a.txt"));
  user.idle = false;
  await yes(false);
  await call("git_commit", one("b.txt"));
  await yes(false);
  assert.deepEqual([told().length, notes()], [0, 2], "the model works");
  await settled(true);
  assert.equal(told().length, 1, "both start one turn");
  assert.equal(told()[0]!.match(/was answered with yes/g)!.length, 2);

  // The model makes one call before the run ends, and the other one is about something else by now.
  sent.length = 0;
  write("c.txt", "c\n");
  write("d.txt", "d\n");
  user.idle = false;
  for (const file of ["c.txt", "d.txt"]) {
    await call("git_commit", one(file));
    await yes(false);
  }
  assert.match(await call("git_commit", one("c.txt")), /^Committed/);
  write("d.txt", "other\n");
  assert.match(await call("git_commit", one("d.txt")), /^The user is asked/);
  await settled();
  assert.deepEqual(told(), []);

  // Taken back with the run alone, and then although no run is there.
  const before = git("rev-parse", "HEAD");
  const stop = () => commands.get(STOP_ALL).handler(STOP_RUN, { ...ctx, abort: () => {} });
  user.idle = false;
  await yes(false);
  await stop();
  await settled(true);
  assert.deepEqual(told(), []);
  assert.match(notified.at(-1)!, /is taken back/);
  assert.match(await call("git_commit", one("d.txt")), /^The user is asked/);
  await yes();
  await stop();
  const questions = asked.length;
  assert.match(await call("git_commit", one("d.txt")), /^The user is asked/);
  assert.deepEqual([asked.length, git("rev-parse", "HEAD")], [questions + 1, before]);
});
