import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { REFLOG_MARK, REFLOG_VAR, changedFiles, changedLines, differences, headCommit, headTree, hold, insideSubmodules, mergedFiles, movedSince, ownFiles, snapshot } from "../src/snapshot.ts";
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

test("own: what others committed during a run is left out, everything that may be the agent's stays", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-tree-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { folder, git } = repository(dir);
  /** Runs git as a program does that the agent started. */
  const marked = (...words: string[]) =>
    execFileSync("git", ["-c", "user.name=made-up", "-c", "user.email=made-up@example.invalid", ...words], {
      ...{ cwd: folder, stdio: "ignore" as const },
      env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", [REFLOG_VAR]: REFLOG_MARK },
    });
  const write = (name: string, text: string) => writeFileSync(join(folder, name), text);
  /** Does something as during a run and names what counts as the agent's. */
  const during = (work: () => void, written: string[] = []) => {
    const before = { tree: snapshot(folder)!.tree!, commit: headCommit(folder)! };
    work();
    return ownFiles(folder, before, snapshot(folder)!.tree!, written.map((name) => join(folder, name)));
  };
  const commit = (run: (...words: string[]) => unknown, name: string, text: string) => {
    write(name, text);
    run("add", name);
    run("commit", "-qm", "made-up");
  };
  assert.deepEqual(during(() => {}), []);
  assert.deepEqual(during(() => commit(git, "b.txt", "1\n")), []);
  assert.deepEqual(during(() => write("c.txt", "1\n")), ["c.txt"], "nobody committed it");
  // It was there before the run, so committing it changes nothing.
  assert.deepEqual(during(() => (git("add", "c.txt"), git("commit", "-qm", "made-up"))), []);
  assert.deepEqual(during(() => (commit(git, "b.txt", "2\n"), write("b.txt", "3\n"))), ["b.txt"], "it differs from the commit");
  git("commit", "-qam", "made-up");
  assert.deepEqual(during(() => (commit(git, "b.txt", "4\n"), write("d.txt", "1\n"))), ["d.txt"]);
  assert.deepEqual(during(() => commit(git, "b.txt", "5\n"), ["b.txt"]), ["b.txt"], "the agent wrote it, whoever committed it");
  assert.deepEqual(during(() => commit(marked, "b.txt", "6\n")), ["b.txt"], "the agent committed it");
  // One command of the agent on the way, and nothing is taken for somebody else's.
  assert.deepEqual(during(() => (commit(git, "b.txt", "7\n"), commit(marked, "e.txt", "1\n"))), ["b.txt", "e.txt"]);
  // The log does not tell the way.
  assert.deepEqual(during(() => (commit(git, "b.txt", "8\n"), git("reflog", "expire", "--expire=now", "--all"))), ["b.txt"]);
  assert.deepEqual(changedLines(folder, headTree(folder)!, "4b825dc642cb6eb9a060e54bf8d69288fbee4904", ["b.txt"]), [0, 1]);
});

test("merged: only what is surely as it was merged is told apart, and nothing that the agent touched", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-tree-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { folder } = repository(dir);
  const write = (name: string, text: string) => writeFileSync(join(folder, name), text);
  /** Runs git as the agent or somebody else does, at a time in seconds. */
  const at = (second: number, mark: boolean, ...words: string[]) =>
    execFileSync("git", ["-c", "user.name=made-up", "-c", "user.email=made-up@example.invalid", ...words], {
      ...{ cwd: folder, encoding: "utf8" as const, stdio: ["ignore", "pipe", "ignore"] as const },
      env: {
        ...{ PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_EDITOR: "true" },
        ...{ GIT_COMMITTER_DATE: `${second} +0000`, ...(mark ? { [REFLOG_VAR]: REFLOG_MARK } : {}) },
      },
    });
  const RUN = 1_700_000_000;
  const before = (...words: string[]) => at(RUN - 100, false, ...words);
  const during = (...words: string[]) => at(RUN + 10, true, ...words);
  const LINES = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";
  for (const name of ["both.txt", "clean.txt", "edited.txt", "removed.txt", "theirs.txt", "tool.txt"]) write(name, LINES);
  before("add", "--all");
  before("commit", "-qm", "base");
  const base = before("rev-parse", "HEAD").trim();
  before("branch", "work");
  // The other side changes all of them and adds one.
  for (const name of ["both.txt", "clean.txt", "edited.txt", "theirs.txt", "tool.txt"]) write(name, LINES.replace("1", "main"));
  write("new.txt", "new\n");
  rmSync(join(folder, "removed.txt"));
  before("add", "--all");
  before("commit", "-qm", "main");
  const main = before("rev-parse", "HEAD").trim();
  before("checkout", "-q", "work");
  // The branch has work of the coder already: git merges one file by itself, and the other is a conflict.
  write("both.txt", LINES.replace("9", "work"));
  write("theirs.txt", LINES.replace("1", "work"));
  before("commit", "-qam", "work");

  /** Begins at the branch again and does something as in a run that merges. */
  const run = (work: () => void, { since = RUN, written = [] as string[] } = {}) => {
    before("checkout", "-q", "-f", "work");
    before("clean", "-qfd");
    const from = { tree: snapshot(folder)!.tree!, commit: headCommit(folder)! };
    before("checkout", "-q", "-B", "run");
    work();
    return mergedFiles(folder, from, snapshot(folder)!.tree!, since * 1_000, written.map((name) => join(folder, name))).sort();
  };
  /** Merges main, and takes what it has where there is a conflict. */
  const merge = (branch = "main") => {
    assert.throws(() => during("merge", "-q", branch));
    during("checkout", "--theirs", "theirs.txt");
    during("add", "--all");
  };
  const CAME = ["clean.txt", "edited.txt", "new.txt", "removed.txt", "tool.txt"];
  assert.deepEqual(run(() => (merge(), during("commit", "-qm", "merge"))), CAME, "a solved conflict and a file both sides changed stay the coder's");
  assert.deepEqual(
    run(() => (merge(), write("edited.txt", "other\n"), during("commit", "-qam", "merge"), write("clean.txt", "later\n")), { written: ["tool.txt"] }),
    ["new.txt", "removed.txt"],
    "changed in the merge, after it, or written with a tool",
  );
  assert.deepEqual(run(() => write("clean.txt", "1\n")), [], "no merge");
  assert.deepEqual(run(() => merge()), [], "the merge was not committed");
  assert.deepEqual(run(() => (merge(), during("commit", "-qm", "merge")), { since: RUN - 100 }), [], "a commit in the second in which the run began");
  // Work of the run itself on another branch is not somebody else's because it was merged, whatever date it has.
  for (const second of [RUN + 5, RUN - 50]) {
    const own = () => {
      at(second, true, "checkout", "-q", "-B", "aside", "main");
      write("aside.txt", "own\n");
      at(second, true, "add", "--all");
      at(second, true, "commit", "-qm", "aside");
      during("checkout", "-q", "run");
      merge("aside");
      during("commit", "-qm", "merge");
    };
    assert.deepEqual(run(own), [], `at ${second}`);
  }
  assert.deepEqual(run(() => during("checkout", "-q", "-B", "run", main)), [], "another branch");
  assert.notEqual(base, main);
  assert.deepEqual(mergedFiles(dir, { tree: base, commit: base }, main, 0, []), [], "under no git");
});

test("own: a submodule that somebody else moved is not the agent's, committed or not", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-tree-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { folder, git } = repository(dir);
  const other = join(dir, "other");
  mkdirSync(other);
  git("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", repository(other).folder, "sub");
  git("commit", "-qm", "sub");
  /** Makes a commit in the submodule, as the agent or as somebody else. */
  const move = (mark = {}) =>
    execFileSync("git", ["-c", "user.name=made-up", "-c", "user.email=made-up@example.invalid", "commit", "-q", "--allow-empty", "-m", "made-up"], {
      cwd: join(folder, "sub"),
      env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", ...mark },
    });
  const during = (work: () => void, written: string[] = []) => {
    const before = { tree: snapshot(folder)!.tree!, commit: headCommit(folder)! };
    work();
    return ownFiles(folder, before, snapshot(folder)!.tree!, written);
  };
  assert.deepEqual(during(() => move()), []);
  assert.deepEqual(during(() => (move(), git("commit", "-qam", "pointer"))), []);
  assert.deepEqual(during(() => move({ [REFLOG_VAR]: REFLOG_MARK })), ["sub"]);
  assert.deepEqual(during(() => move(), [join(folder, "sub", "x.txt")]), ["sub"], "the agent wrote inside of it");
});

test("hold: files, branches, tags and stashes can be brought back, also old ones after git tidied up", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-tree-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(hold(dir), undefined, "under no git");
  const { folder, git } = repository(dir);
  /** Makes everything in the store of git three weeks old. */
  const age = () => {
    const then = new Date(Date.now() - 21 * 86_400_000);
    for (const path of readdirSync(join(folder, ".git/objects"), { recursive: true, withFileTypes: true })) {
      if (path.isFile()) utimesSync(join(path.parentPath, path.name), then, then);
    }
  };
  git("tag", "-a", "-m", "made up", "v1");
  git("branch", "stays");
  writeFileSync(join(folder, "a.txt"), "stashed\n");
  git("stash", "--quiet");
  git("switch", "--quiet", "-c", "old");
  writeFileSync(join(folder, "a.txt"), "of the branch\n");
  git("commit", "--quiet", "-am", "second");
  git("switch", "--quiet", "-");
  const [stash, old, tag] = ["refs/stash", "old", "v1"].map((name) => git("rev-parse", name));
  age();
  writeFileSync(join(folder, "a.txt"), "mine\n");
  mkdirSync(join(folder, "sub"));
  writeFileSync(join(folder, "sub/new.txt"), "new\n");

  const held = hold(join(folder, "sub"))!;
  assert.deepEqual([held.folder, held.commit], [realpathSync(folder), headCommit(folder)]);
  assert.deepEqual(movedSince(held), []);
  git("reset", "--quiet", "--hard");
  git("clean", "--quiet", "-fd");
  git("stash", "drop", "--quiet");
  git("branch", "-D", "old");
  git("tag", "-d", "v1");
  const moved = movedSince(held);
  assert.deepEqual(moved.map((ref) => ref.split(" ")[0]).sort(), [stash, old, tag].sort());
  assert.ok(moved.includes(`${old} refs/heads/old`) && moved.some((ref) => ref.startsWith(`${stash} stash: `)));
  git("reflog", "expire", "--expire=now", "--all");
  git("gc", "--quiet", "--prune=2.weeks.ago");
  assert.equal(git("show", `${held.tree}:a.txt`), "mine");
  assert.equal(git("show", `${held.tree}:sub/new.txt`), "new");
  assert.equal(git("show", `${stash}:a.txt`), "stashed");
  assert.equal(git("show", `${old}:a.txt`), "of the branch");
  assert.equal(git("cat-file", "-t", tag!), "tag");
  assert.equal(git("tag"), "", "nobody sees what keeps them");

  git("config", "submodule.recurse", "true");
  assert.throws(() => hold(folder), /submodule\.recurse/);
});
