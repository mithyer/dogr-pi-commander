import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { changedFiles, changedLines, snapshot } from "../src/snapshot.ts";
import { repository } from "./fixture.ts";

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
