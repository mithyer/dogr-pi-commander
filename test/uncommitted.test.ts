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
