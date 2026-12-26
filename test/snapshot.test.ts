import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { changedFiles, changedLines, differences, headTree, insideSubmodules, snapshot } from "../src/snapshot.ts";
import { repository } from "./fixture.ts";

test("snapshot: a change of the same size in the second of the last git command is seen", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-tree-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { folder, git } = repository(dir);
  const file = join(folder, "a.txt");
  // Only size and time tell git that a file changed, so that the test does not depend on the clock.
  git("config", "core.checkStat", "minimal");
  git("config", "core.trustctime", "false");
  const then = new Date("2026-01-01T00:00:00Z");
  writeFileSync(file, "one\n");
  utimesSync(file, then, then);
  git("add", "a.txt");
  const before = git("write-tree");
  utimesSync(join(folder, ".git/index"), then, then);
  writeFileSync(file, "two\n");
  utimesSync(file, then, then);
  assert.deepEqual(changedFiles(folder, before, snapshot(folder)!.tree!), ["a.txt"]);
});

test("snapshot: what is not committed counts, what git ignores does not, and the user's index stays", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-tree-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { folder, git } = repository(dir);
  writeFileSync(join(folder, ".gitignore"), "out\n");
  writeFileSync(join(folder, "staged.txt"), "the user's\n");
  git("add", "staged.txt");
  const staged = git("status", "--porcelain");

  const before = snapshot(folder)!.tree!;
  assert.deepEqual(changedFiles(folder, before, snapshot(folder)!.tree!), []);
  writeFileSync(join(folder, "a.txt"), "two\n");
  writeFileSync(join(folder, "new file.txt"), "new\n");
  writeFileSync(join(folder, "out"), "built\n");
  const after = snapshot(folder)!.tree!;
  assert.deepEqual(changedFiles(folder, before, after), ["a.txt", "new file.txt"]);
  assert.deepEqual(changedLines(folder, before, after), [2, 1]);
  assert.equal(git("status", "--porcelain").includes("A  staged.txt"), true);
  assert.equal(git("diff", "--cached", "--name-only"), "staged.txt", staged);
  // A commit does not change what the folder holds.
  git("add", "--all");
  git("commit", "--quiet", "-m", "second");
  assert.equal(snapshot(folder)!.tree, after);

  assert.equal(changedFiles(folder, before, "0".repeat(40)), undefined);
  assert.equal(changedLines(folder, before, "0".repeat(40)), undefined);
  assert.equal(snapshot(dir), undefined, "under no git");
});

test("differences: each file comes with what names its contents", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-tree-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { folder } = repository(dir);
  const head = headTree(folder)!;
  writeFileSync(join(folder, "new file.txt"), "new\n");
  rmSync(join(folder, "a.txt"));
  const [gone, made] = differences(folder, head, snapshot(folder)!.tree!)!;
  assert.deepEqual([gone!.path, made!.path], ["a.txt", "new file.txt"]);
  assert.match(gone!.after, /^0+ 0+$/);
  assert.match(made!.after, /^100644 [0-9a-f]{40}$/);
  assert.equal(differences(folder, "made-up", head), undefined);
});

test("submodule: changes inside of one are named, which a tree does not show", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-tree-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { folder, git } = repository(dir);
  const other = join(dir, "other");
  mkdirSync(other);
  const inner = repository(other).folder;
  git("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", inner, "in side");
  git("commit", "-qm", "sub");
  assert.deepEqual(insideSubmodules(folder), []);
  writeFileSync(join(folder, "in side", "a.txt"), "changed\n");
  assert.deepEqual(insideSubmodules(folder), ["in side"]);
  assert.deepEqual(differences(folder, headTree(folder)!, snapshot(folder)!.tree!), []);
});
