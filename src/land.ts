// What has to be known before the branch of a thread goes into its base. Everything here only reads: the tool `branch_land` decides, asks the
// user and moves the branch.

import type { SpaceScope } from "./scope.ts";

/** How a branch stands to the branch it is to go into. */
export interface Landing {
  /** The folder the branch is checked out in. */
  folder: string;
  /** The folder with the git data of the repository. */
  data: string;
  /** The branch. */
  branch: string;
  /** The local branch it goes into. */
  base: string;
  /** The commit the branch is at. That one is moved, and nothing that comes later. */
  tip: string;
  /** The commit the base is at. */
  old: string;
  /** The commits only the branch has, the newest first. */
  ahead: string[];
  /** The commits only the base has, the newest first. With one of them the base cannot simply move forward. */
  behind: string[];
  /** The files the branch changed since both parted, from the top of the repository. */
  files: string[];
  /** Those of them that the base changed as well. */
  both: string[];
  /** The files in which git foresees a conflict; missing when it cannot tell. */
  conflicts?: string[];
  /** The folder in which the base is checked out, among those that were given. */
  target?: string;
  /** Set when the base is checked out in some other folder. */
  elsewhere?: true;
}

/**
 * Compares a branch with its base.
 *
 * @param scope - the space, through which git is asked
 * @param folder - the folder the branch is checked out in
 * @param data - the folder with the git data of its repository
 * @param branch - the branch
 * @param base - the branch it is to go into
 * @param targets - the folders in which the base may be moved while it is checked out there
 * @returns how both stand
 * @throws Error when one of the two is no local branch, or with the words of git, for example when they have nothing in common
 */
// TEST:land.test.ts
export async function compare(scope: SpaceScope, folder: string, data: string, branch: string, base: string, targets: string[]): Promise<Landing> {
  const [tip, old] = [await scope.tipOf(folder, branch), await scope.tipOf(folder, base)];
  if (!tip) throw new Error(`There is no commit on ${branch} yet.`);
  if (!old) throw new Error(`${JSON.stringify(base)} is no local branch here. A commit, a tag or a remote branch cannot be moved.`);
  const ahead = await scope.commitsBetween(folder, old, tip);
  const behind = await scope.commitsBetween(folder, tip, old);
  const files = ahead.length ? await scope.changedSince(folder, old, tip) : [];
  const theirs = behind.length && ahead.length ? new Set(await scope.changedSince(folder, tip, old)) : new Set<string>();
  const conflicts = theirs.size ? await scope.conflicts(folder, tip, old) : [];
  const found = { folder, data, branch, base, tip, old, ahead, behind, files, both: files.filter((file) => theirs.has(file)), ...(conflicts ? { conflicts } : {}) };
  if (!(await scope.checkedOut(folder, base))) return found;
  for (const target of targets) {
    if ((await scope.repository(target))?.data !== data) continue;
    if ((await scope.folderFacts(target))?.branch === base) return { ...found, target };
  }
  return { ...found, elsewhere: true };
}

/**
 * Tells whether nothing that the user was asked about changed while the question stood.
 *
 * @param before - what the user saw
 * @param now - how it is now
 * @returns whether both are the same
 */
// TEST:land.test.ts[while the question stands]
export const sameLanding = (before: Landing, now: Landing): boolean =>
  (["folder", "data", "branch", "base", "tip", "old", "target", "elsewhere"] as const).every((key) => before[key] === now[key]);
