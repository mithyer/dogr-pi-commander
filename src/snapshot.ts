// What a git checkout holds, files that are not committed included, as a tree object of that repository. The worker extension takes one
// before and one after each run, so that plain code and not the agent says what was changed. The index of the user stays as it is.
// Changes inside a submodule that are not committed there are not part of a tree and are not seen.

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

/** How long one git command may take, in milliseconds. */
const LIMIT = 60_000;

/**
 * The variable whose value git writes in front of what it did, into its log of what was checked out (`git reflog`). Every program that an
 * agent starts inherits it, so the commits of an agent can be told from those of everybody else, whose name is the same.
 */
export const REFLOG_VAR = "GIT_REFLOG_ACTION";

/** The value of {@link REFLOG_VAR} for an agent. */
export const REFLOG_MARK = "dgrm agent";

/** The mode of a submodule in a tree. */
const SUBMODULE = "160000 ";

/** The most one git command may print, in bytes. */
const LARGEST = 16 * 1024 * 1024;

/**
 * Runs git. It is waited for, so that nothing else happens between a run of the agent and the look at its files.
 *
 * @param folder - where it runs
 * @param words - its arguments
 * @param env - the environment, when it is not the usual one
 * @param input - what it reads, if anything
 * @returns what it printed
 * @throws Error when git fails
 */
function git(folder: string, words: string[], env = process.env, input?: string): string {
  return execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...words], {
    cwd: folder,
    env,
    encoding: "utf8",
    timeout: LIMIT,
    maxBuffer: LARGEST,
    ...(input === undefined ? { stdio: ["ignore", "pipe", "pipe"] } : { input, stdio: "pipe" }),
  });
}

/**
 * Writes the files of a checkout as a tree, those that are new and not ignored included.
 *
 * @param folder - a folder in the checkout
 * @returns nothing when the folder is under no git, else the tree; without `tree` when git could not write it
 */
// TEST:snapshot.test.ts[snapshot]
export function snapshot(folder: string): { tree?: string } | undefined {
  try {
    if (git(folder, ["rev-parse", "--is-inside-work-tree"]).trim() !== "true") return undefined;
  } catch {
    return undefined;
  }
  let scratch: string | undefined;
  try {
    const index = resolve(folder, git(folder, ["rev-parse", "--git-path", "index"]).trim());
    scratch = mkdtempSync(join(tmpdir(), "dgrm-tree-"));
    // A copy of the index keeps what git knows about unchanged files, and the user's own one is not touched.
    const copy = join(scratch, "index");
    if (existsSync(index)) {
      copyFileSync(index, copy);
      // git reads a file again when it is as new as the index. A copy with a later time would hide a change made in the same second.
      const { atime, mtime } = statSync(index);
      utimesSync(copy, atime, mtime);
    }
    const env = { ...process.env, GIT_INDEX_FILE: copy };
    git(folder, ["add", "--all"], env);
    return { tree: git(folder, ["write-tree"], env).trim() };
  } catch {
    return {};
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Counts the lines that differ between two trees.
 *
 * @param folder - a folder in the checkout
 * @param before - the first tree
 * @param after - the second one
 * @param files - the files to look at, from the top of the repository; all when left out
 * @returns the lines added and removed, those of binary files not counted; nothing when git cannot tell
 */
// TEST:snapshot.test.ts[snapshot, own]
export function changedLines(folder: string, before: string, after: string, files: string[] = []): [number, number] | undefined {
  try {
    const sum: [number, number] = [0, 0];
    const only = files.length ? ["--", ...files.map((file) => `:(top,literal)${file}`)] : [];
    const counted = git(folder, ["diff", "--numstat", "--no-renames", "--no-ext-diff", "--no-textconv", before, after, ...only]);
    for (const line of counted.split("\n").filter(Boolean)) {
      // git writes "-" for both counts of a binary file.
      const [added, removed] = line.split("\t");
      sum[0] += Number(added) || 0;
      sum[1] += Number(removed) || 0;
    }
    return sum;
  } catch {
    return undefined;
  }
}

/**
 * Names the files that differ between two trees.
 *
 * @param folder - a folder in the checkout
 * @param before - the first tree
 * @param after - the second one
 * @returns the files, from the top of the repository; nothing when git cannot tell
 */
// TEST:snapshot.test.ts[snapshot]
export function changedFiles(folder: string, before: string, after: string): string[] | undefined {
  if (before === after) return [];
  try {
    return git(folder, ["diff", "--name-only", "--no-renames", "--no-ext-diff", "-z", before, after]).split("\0").filter(Boolean);
  } catch {
    return undefined;
  }
}

/** One file that differs between two trees. */
export interface Difference {
  /** The file, from the top of the repository. */
  path: string;
  /** Its mode and the id of its content in the first tree; zeros when it is not there. */
  before: string;
  /** The same for the second tree. */
  after: string;
}

/**
 * Lists the files that differ between two trees, with what names their contents.
 *
 * @param folder - a folder in the checkout
 * @param before - the first tree or commit
 * @param after - the second one
 * @returns the files; nothing when git cannot tell
 */
// TEST:snapshot.test.ts[differences]
export function differences(folder: string, before: string, after: string): Difference[] | undefined {
  try {
    // Each entry is ":mode mode id id letter", and the path follows as an entry of its own.
    const parts = git(folder, ["diff", "--raw", "--no-abbrev", "--no-renames", "--no-ext-diff", "-z", before, after]).split("\0");
    const found: Difference[] = [];
    for (let at = 0; at + 1 < parts.length; at += 2) {
      const [oldMode, newMode, oldId, newId] = parts[at]!.slice(1).split(" ");
      found.push({ path: parts[at + 1]!, before: `${oldMode} ${oldId}`, after: `${newMode} ${newId}` });
    }
    return found;
  } catch {
    return undefined;
  }
}

/**
 * Names the tree of the commit that is checked out.
 *
 * @param folder - a folder in the checkout
 * @returns the tree, an empty one in a repository without a commit; nothing when git cannot tell
 */
// TEST:snapshot.test.ts[differences]
export function headTree(folder: string): string | undefined {
  try {
    return git(folder, ["rev-parse", "--verify", "--quiet", "HEAD^{tree}"]).trim();
  } catch {
    try {
      return git(folder, ["hash-object", "-t", "tree", "/dev/null"]).trim();
    } catch {
      return undefined;
    }
  }
}

/**
 * Names the submodules that have changes inside which are not committed there. A tree does not show them.
 *
 * @param folder - a folder in the checkout
 * @returns their folders, from the top of the repository; none when git cannot tell
 */
// TEST:snapshot.test.ts[submodule]
export function insideSubmodules(folder: string): string[] {
  try {
    const entries = git(folder, ["status", "--porcelain=v2", "-z", "--no-renames", "--untracked-files=no", "--ignore-submodules=none"]).split("\0");
    // "1 XY Scmu mode mode mode id id path": m stands for changed files in the submodule, u for new ones.
    return entries.flatMap((entry) => /^1 \S+ S.(?:M.|.U) (?:\S+ ){5}([^]+)$/.exec(entry)?.[1] ?? []);
  } catch {
    return [];
  }
}

/**
 * Names the commit that is checked out.
 *
 * @param folder - a folder in the checkout
 * @returns the commit; nothing in a repository without one, or when git cannot tell
 */
// TEST:snapshot.test.ts[own]
export function headCommit(folder: string): string | undefined {
  try {
    return git(folder, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).trim();
  } catch {
    return undefined;
  }
}

/**
 * Names the top folder of a checkout, by its real name: a temporary folder of macOS has two.
 *
 * @param folder - a folder in the checkout
 * @returns the top folder
 * @throws Error without a repository
 */
// TEST:uncommitted.test.ts[others]
export const topOf = (folder: string): string => realpathSync(git(folder, ["rev-parse", "--show-toplevel"]).replace(/\n$/, ""));

/**
 * Looks into a submodule in which another commit is checked out than before.
 *
 * @param folder - a folder in the checkout that holds the submodule
 * @param change - what differs there
 * @returns the real folder of the submodule and the trees of both commits; nothing when this is no submodule or git cannot tell
 */
// TEST:uncommitted.test.ts[submodule]
export function insideOf(folder: string, { path, before, after }: Difference): { folder: string; before: string; after: string } | undefined {
  if (!before.startsWith(SUBMODULE) || !after.startsWith(SUBMODULE)) return undefined;
  try {
    const place = realpathSync(join(topOf(folder), path));
    const treeOf = (id: string) => git(place, ["rev-parse", "--verify", "--quiet", `${id.slice(SUBMODULE.length)}^{tree}`]).trim();
    return { folder: place, before: treeOf(before), after: treeOf(after) };
  } catch {
    return undefined;
  }
}

/**
 * Tells whether a checkout went from one commit to another without any command of an agent.
 *
 * @param folder - a folder in the checkout
 * @param from - the earlier commit
 * @param to - the later one
 * @returns false as well when the log of git does not tell the whole way
 */
function movedByOthers(folder: string, from: string, to: string): boolean {
  try {
    // The newest first. An entry names the commit that was checked out by it.
    const log = git(folder, ["reflog", "show", "--format=%H %gs", "HEAD"]).split("\n");
    const end = log.findIndex((entry) => entry.startsWith(to));
    const start = log.findIndex((entry, at) => at > end && entry.startsWith(from));
    return end >= 0 && start > end && log.slice(end, start).every((entry) => !entry.slice(to.length + 1).startsWith(REFLOG_MARK));
  } catch {
    return false;
  }
}

/** Names files by their real folders, as far as those are there. */
const realNames = (paths: Iterable<string>): string[] =>
  [...paths].map((path) => {
    try {
      return join(realpathSync(dirname(path)), basename(path));
    } catch {
      return path;
    }
  });

/**
 * Names the files that an agent may have changed in a run: those that differ, without what others committed meanwhile. Whatever is not
 * surely somebody else's stays in the list, so a change of the agent is not lost: what others changed and did not commit, everything
 * once the agent used a command of git that moves the checkout, and a file that it wrote with a tool of pi. One gap is left: a file that
 * the agent wrote with a shell command and somebody else committed as it was during the same run counts as theirs.
 *
 * @param folder - a folder in the checkout
 * @param before - the tree and the commit before the run
 * @param after - the tree after it
 * @param written - the files that the agent wrote with a tool of pi, as absolute paths
 * @returns the files, from the top of the repository; nothing when git cannot tell what differs
 */
// TEST:snapshot.test.ts[own], worker.test.ts[others]
export function ownFiles(folder: string, before: { tree: string; commit?: string }, after: string, written: Iterable<string>): string[] | undefined {
  const all = differences(folder, before.tree, after);
  if (!all?.length) return all && [];
  let top: string;
  try {
    top = topOf(folder);
  } catch {
    return all.map(({ path }) => path);
  }
  const wrote = realNames(written);
  const now = headCommit(folder);
  const others = before.commit !== undefined && now !== undefined && now !== before.commit && movedByOthers(folder, before.commit, now);
  /** What the commits of others made of each file. */
  const committed = new Map((others ? differences(folder, before.commit!, now!) : undefined)?.map(({ path, after }) => [path, after]));
  const own = all.filter((each) => {
    const place = join(top, each.path);
    if (wrote.some((path) => path === place || path.startsWith(`${place}/`))) return true;
    if (committed.get(each.path) === each.after) return false;
    // A submodule differs as soon as another commit is checked out in it. It has a log of its own.
    if (!each.before.startsWith(SUBMODULE) || !each.after.startsWith(SUBMODULE)) return true;
    return !movedByOthers(place, each.before.slice(SUBMODULE.length), each.after.slice(SUBMODULE.length));
  });
  return own.map(({ path }) => path);
}

/**
 * Names the files that only came in with a merge of a run: in them nothing is the agent's. This is for telling only, and whatever is not
 * sure is left out. A file is named when what the run did to it is exactly what the merged side did to it since both sides parted, the
 * agent's own side did not touch it in between, and the agent did not write it with a tool of pi. So a conflict never counts as merged, however
 * it was solved. The merged commits have to be older than the run, and none that an agent made in this checkout: otherwise an agent
 * could commit its work on another branch and merge that.
 *
 * @param folder - a folder in the checkout
 * @param before - the tree and the commit before the run
 * @param after - the tree after it
 * @param since - when the run began, in milliseconds
 * @param written - the files that the agent wrote with a tool of pi, as absolute paths
 * @returns the files, from the top of the repository; none when git cannot tell
 */
// TEST:snapshot.test.ts[merged]
export function mergedFiles(folder: string, before: { tree: string; commit?: string }, after: string, since: number, written: Iterable<string>): string[] {
  try {
    const now = headCommit(folder);
    if (!before.commit || !now || now === before.commit) return [];
    // It fails when the run ended on another branch. Then nothing is surely from a merge.
    git(folder, ["merge-base", "--is-ancestor", before.commit, now]);
    const merges = git(folder, ["rev-list", "--first-parent", "--merges", "--parents", `${before.commit}..${now}`]).split("\n").filter(Boolean);
    if (!merges.length) return [];
    const all = differences(folder, before.tree, after) ?? [];
    const log = git(folder, ["reflog", "show", "--format=%H %gs", "HEAD"]).split("\n");
    /** What agents had checked out here by a command of their own, their commits included. */
    const agents = new Set(log.flatMap((entry) => (entry.slice(now.length + 1).startsWith(REFLOG_MARK) ? [entry.slice(0, now.length)] : [])));
    /** The files that came in with one of the merges. */
    const found = new Set<string>();
    for (const [, own, other, ...more] of merges.map((line) => line.split(" "))) {
      if (!own || !other || more.length) continue;
      const commits = git(folder, ["log", "--no-show-signature", "--format=%H %ct", other, "--not", own]).split("\n").filter(Boolean);
      // git knows only the second of a commit.
      const old = commits.every((line) => {
        const [id, second] = line.split(" ");
        return !agents.has(id!) && (Number(second) + 1) * 1_000 <= since;
      });
      const [base, ...others] = git(folder, ["merge-base", "--all", own, other]).split("\n").filter(Boolean);
      if (!old || !base || others.length) continue;
      const mine = differences(folder, base, own);
      const theirs = differences(folder, base, other);
      if (!mine || !theirs) continue;
      const touched = new Set(mine.map(({ path }) => path));
      const brought = new Map(theirs.map((each) => [each.path, each]));
      for (const { path, before, after } of all) {
        const same = brought.get(path);
        if (same && same.before === before && same.after === after && !touched.has(path)) found.add(path);
      }
    }
    if (!found.size) return [];
    const wrote = realNames(written);
    const top = topOf(folder);
    return [...found].filter((path) => !wrote.includes(join(top, path)));
  } catch {
    return [];
  }
}

/**
 * What a repository held before a command that throws something away. All of it stays in the store of git until git tidies up, which by
 * default leaves alone what is younger than two weeks and everything that such a thing leads to.
 */
export interface Held {
  /** The top folder of the checkout. */
  folder: string;
  /** The files as a tree, those that are not committed included. */
  tree: string;
  /** The commit that was checked out; missing in a repository without one. */
  commit?: string;
  /** Where every branch, tag and stash pointed, as `<commit> <name>`; once the command is over only those that point there no more. */
  refs: string[];
}

/**
 * Lists the branches, tags and stashes of a repository.
 *
 * @param folder - a folder in the checkout
 * @returns each as `<commit> <name>`. A stash has its message as the name, because its number changes when another one goes.
 * @throws Error when git fails
 */
function refsOf(folder: string): string[] {
  const refs = git(folder, ["for-each-ref", "--format=%(objectname) %(refname)"]).split("\n");
  const stashes = git(folder, ["-c", "log.showSignature=false", "stash", "list", "--format=%H stash: %gs"]).split("\n");
  return [...refs.filter((line) => !line.endsWith(" refs/stash")), ...stashes].filter(Boolean);
}

/**
 * Keeps what a repository holds, so that it can be brought back after a command that throws something away. Files that git ignores are
 * not part of it, and of a submodule only the commit is.
 *
 * @param folder - a folder in the checkout
 * @returns what it holds; nothing when the folder is under no git, where git cannot throw anything away either
 * @throws Error when not all of it could be kept, so that the command must not run
 */
// TEST:snapshot.test.ts[hold], worker.test.ts[thrown away]
export function hold(folder: string): Held | undefined {
  const shot = snapshot(folder);
  if (!shot) return undefined;
  if (!shot.tree) throw new Error("git could not keep before what is there now.");
  if (git(folder, ["config", "--type=bool", "--default", "false", "--get", "submodule.recurse"]).trim() === "true") {
    throw new Error("The setting submodule.recurse lets git change submodules too, and what lies in them cannot be kept before.");
  }
  const top = git(folder, ["rev-parse", "--show-toplevel"]).replace(/\n$/, "");
  const commit = headCommit(folder);
  return { folder: top, tree: shot.tree, ...(commit ? { commit } : {}), refs: refsOf(folder) };
}

/**
 * Tells which branches, tags and stashes are not where they were, and has git leave alone for the next two weeks what they led to. A
 * stash of last month would be gone the next time git tidies up, because its own age counts. A new object that leads to it keeps it.
 *
 * @param held - what the repository held
 * @returns their old entries; all of them when git cannot tell
 */
// TEST:snapshot.test.ts[hold]
export function movedSince({ folder, refs }: Held): string[] {
  let moved: string[];
  try {
    const now = new Set(refsOf(folder));
    moved = refs.filter((ref) => !now.has(ref));
  } catch {
    return refs;
  }
  for (const [id = ""] of moved.map((ref) => ref.split(" "))) {
    try {
      const type = git(folder, ["cat-file", "-t", id]).trim();
      // A tag object without a name in the repository: nobody sees it in a list, and no push takes it along.
      git(folder, ["mktag"], process.env, `object ${id}\ntype ${type}\ntag dgrm-kept\ntagger dgrm <dgrm@localhost> ${Math.floor(Date.now() / 1000)} +0000\n\n`);
    } catch {
      // The entry still names the commit, and mostly git keeps it long enough.
    }
  }
  return moved;
}
