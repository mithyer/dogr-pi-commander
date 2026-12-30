import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import type { Work } from "../src/review.ts";
import { changedFiles, snapshot } from "../src/snapshot.ts";
import { Uncommitted } from "../src/uncommitted.ts";
import { repository, submodule } from "./fixture.ts";

/** A repository with a file a.txt, and a way to note runs of an agent there. */
function rig(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-open-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { folder, git } = repository(dir);
  const write = (name: string, text: string) => writeFileSync(join(folder, name), text);
  const work = { task: { folder, startCommit: git("rev-parse", "HEAD") }, runs: [], gone: false } as unknown as Work;
  /** Notes a run in which this happens. */
  const run = (happens: () => void) => {
    const before = snapshot(folder)!.tree!;
    happens();
    const after = snapshot(folder)!.tree!;
    work.runs.push({ before, after, files: changedFiles(folder, before, after)!, from: work.runs.length, reviews: [] });
  };
  const known = new Uncommitted();
  return { folder, git, write, run, known, files: () => known.open(folder, [work])?.files };
}

test("open: runs that follow each other are known, also over a commit, and somebody else's change is not", (t) => {
  const { write, run, files, git } = rig(t);
  assert.equal(files(), undefined);
  run(() => write("own.txt", "one"));
  run(() => write("own.txt", "two"));
  assert.equal(files(), undefined);
  // Committed and changed in one run: the file was clean at its beginning.
  run(() => {
    git("add", ".");
    git("commit", "-qm", "x");
    write("own.txt", "three");
  });
  assert.equal(files(), undefined);
  write("own.txt", "mine");
  assert.deepEqual(files(), ["own.txt"]);
});

test("open: a run does not make the user's changes in the same file its own", (t) => {
  const { write, run, files, known, folder } = rig(t);
  write("a.txt", "mine");
  run(() => write("a.txt", "mine and the agent's"));
  assert.deepEqual(files(), ["a.txt"]);
  known.agree(folder, known.open(folder, [])!);
  assert.equal(files(), undefined);
});

test("submodule: the commits of an agent in it are known in the project, those of somebody else are asked about", (t) => {
  const { folder, git, known } = rig(t);
  const sub = submodule({ folder, git }, "sub");
  const work = { task: { folder: sub.folder, startCommit: sub.git("rev-parse", "HEAD") }, runs: [], gone: false } as unknown as Work;
  const commit = (text: string) => {
    writeFileSync(join(sub.folder, "a.txt"), text);
    sub.git("commit", "-qam", "made-up");
  };
  /** Commits in a run of the agent. */
  const run = (text: string) => {
    const before = snapshot(sub.folder)!.tree!;
    commit(text);
    const after = snapshot(sub.folder)!.tree!;
    work.runs.push({ before, after, files: ["a.txt"], from: work.runs.length, reviews: [] });
  };
  const files = () => known.open(folder, [work])?.files;
  assert.equal(files(), undefined);
  run("two\n");
  run("three\n");
  assert.equal(files(), undefined);
  commit("mine\n");
  assert.deepEqual(files(), ["sub"]);
  run("four\n");
  assert.deepEqual(files(), ["sub"], "the commit of somebody else is among them");
});

test("others: only what another thread left is found, also below a change of the user or of a run that died, until it is committed", (t) => {
  const { folder, git, write, known } = rig(t);
  const work = { task: { folder, startCommit: git("rev-parse", "HEAD") }, runs: [], gone: false } as unknown as Work;
  /** Notes a run for a thread; one that died has no end. */
  const run = (thread: string, name: string, text: string, died = false) => {
    const before = snapshot(folder)!.tree!;
    write(name, text);
    const after = snapshot(folder)!.tree!;
    work.runs.push({ before, ...(died ? { files: [] } : { after, files: changedFiles(folder, before, after)! }), from: work.runs.length, reviews: [], thread });
  };
  const others = (thread?: string) => known.openOfOthers(folder, [work], thread)?.files;
  write("mine.txt", "mine");
  run("t1", "own.txt", "one");
  assert.equal(others("t1"), undefined);
  assert.equal(others(), undefined);
  assert.deepEqual(others("t2"), ["own.txt"]);
  // The user, and the agent on top of the user.
  write("own.txt", "one and mine");
  assert.deepEqual(others("t2"), ["own.txt"]);
  run("t1", "mine.txt", "mine and one");
  assert.deepEqual(others("t2"), ["mine.txt", "own.txt"]);
  known.agree(folder, known.openOfOthers(folder, [work], "t2")!);
  assert.equal(others("t2"), undefined, "agreed");
  run("t2", "own.txt", "two on one");
  assert.equal(others("t2"), undefined, "built on what was agreed");

  git("add", ".");
  git("commit", "-qm", "x");
  write("own.txt", "mine again");
  assert.equal(others("t2"), undefined, "committed since, so this is the user's alone");
  run("t1", "died.txt", "half", true);
  assert.deepEqual(others("t2"), ["died.txt"]);
});

test("others: a file that the user changed before the run and after it is found until it is committed", (t) => {
  const { folder, git, write, known } = rig(t);
  const head = () => git("rev-parse", "HEAD");
  const work = { task: { folder, startCommit: head() }, runs: [], gone: false } as unknown as Work;
  const others = () => known.openOfOthers(folder, [work], "t2")?.files;
  /** Notes a run of t1 on top of what the user wrote. */
  const run = (text: string, commit = false) => {
    const before = snapshot(folder)!.tree!;
    write("a.txt", text);
    if (commit) git("commit", "-qam", "x");
    const after = snapshot(folder)!.tree!;
    work.runs.push({ before, after, commit: head(), files: ["a.txt"], from: work.runs.length, reviews: [], thread: "t1" });
  };
  write("a.txt", "mine");
  run("mine and one");
  write("a.txt", "mine and one and mine");
  assert.deepEqual(others(), ["a.txt"]);
  git("commit", "-qam", "x");
  write("a.txt", "mine alone");
  assert.equal(others(), undefined, "committed since");
  run("committed in the run", true);
  write("a.txt", "mine alone again");
  assert.equal(others(), undefined, "the run left nothing");
});

test("others: what an agent left inside of a submodule for another thread is found in the project around it", (t) => {
  const { folder, git, write, known } = rig(t);
  const sub = submodule({ folder, git }, "sub");
  const work = { task: { folder: sub.folder, startCommit: sub.git("rev-parse", "HEAD") }, runs: [], gone: false } as unknown as Work;
  const others = (thread: string) => known.openOfOthers(folder, [work], thread);
  writeFileSync(join(sub.folder, "a.txt"), "mine");
  assert.equal(others("t2"), undefined, "the user's alone");
  const before = snapshot(sub.folder)!.tree!;
  writeFileSync(join(sub.folder, "b.txt"), "one");
  work.runs.push({ before, after: snapshot(sub.folder)!.tree!, files: ["b.txt"], from: 1, reviews: [], thread: "t1" });
  write("mine.txt", "mine");
  assert.equal(others("t1"), undefined);
  assert.deepEqual([others("t2")?.files, others("t2")?.inside], [[], ["sub"]]);
  known.agree(folder, others("t2")!);
  assert.equal(others("t2"), undefined, "agreed");
});

test("threads: what was made for another thread is asked about, the own work and work without a thread is not", (t) => {
  const { folder, git, write, known } = rig(t);
  const work = { task: { folder, startCommit: git("rev-parse", "HEAD") }, runs: [], gone: false } as unknown as Work;
  const before = snapshot(folder)!.tree!;
  write("own.txt", "one");
  const after = snapshot(folder)!.tree!;
  work.runs.push({ before, after, files: ["own.txt"], from: 1, reviews: [], thread: "t1" });
  assert.equal(known.open(folder, [work], "t1"), undefined);
  assert.equal(known.open(folder, [work]), undefined);
  assert.deepEqual(known.open(folder, [work], "t2")?.files, ["own.txt"]);
  delete work.runs[0]!.thread;
  assert.equal(known.open(folder, [work], "t2"), undefined);
});
