// What a git checkout holds, files that are not committed included, as a tree object of that repository. The worker extension takes one
// before and one after each run, so that plain code and not the agent says what was changed. The index of the user stays as it is.
// Changes inside a submodule that are not committed there are not part of a tree and are not seen.

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** How long one git command may take, in milliseconds. */
const LIMIT = 60_000;

/** The most one git command may print, in bytes. */
const LARGEST = 16 * 1024 * 1024;

/**
 * Runs git. It is waited for, so that nothing else happens between a run of the agent and the look at its files.
 *
 * @param folder - where it runs
 * @param words - its arguments
 * @param env - the environment, when it is not the usual one
 * @returns what it printed
 * @throws Error when git fails
 */
function git(folder: string, words: string[], env = process.env): string {
  return execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...words], {
    cwd: folder,
    env,
    encoding: "utf8",
    timeout: LIMIT,
    maxBuffer: LARGEST,
    stdio: ["ignore", "pipe", "pipe"],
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
 * @returns the lines added and removed, those of binary files not counted; nothing when git cannot tell
 */
// TEST:snapshot.test.ts[snapshot]
export function changedLines(folder: string, before: string, after: string): [number, number] | undefined {
  try {
    const sum: [number, number] = [0, 0];
    const counted = git(folder, ["diff", "--numstat", "--no-renames", "--no-ext-diff", "--no-textconv", before, after]);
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
