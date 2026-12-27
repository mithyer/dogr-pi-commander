// The worktrees one commander made: a branch with a folder of its own, for a task that runs next to another one. In Dogr a worktree is
// a space of its own; the desktop shows it below the space of its repository.

import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import { below } from "./guard.ts";
import type { SpaceScope } from "./scope.ts";
import { replaceFile, tasksPlace } from "./tasks.ts";
import { worktreeSpace } from "./world.ts";

/** A worktree the commander made. */
export interface Worktree {
  /** The branch it was made for. */
  branch: string;
  /** Its folder. */
  folder: string;
  /** The id of its space. */
  space: string;
  /** The folder with the git data of the repository. */
  data: string;
}

/**
 * Makes the name of a folder from the name of a branch, in the same way as Dogr Desktop: `Feat/Login Page` is `feat-login-page`.
 *
 * @param branch - the name of the branch
 * @returns the name; empty when the branch has no Latin letter and no digit
 */
// TEST:worktrees.test.ts[slug]
export function slug(branch: string): string {
  return branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** The worktrees of one space. Only those the commander made itself are in here, so it can never remove one of the user. */
export class Worktrees {
  /** The space. */
  readonly #scope: SpaceScope;
  /** The home folder of the user. */
  readonly #home: string;
  /** The file that remembers them; it lies next to the tasks of the space. */
  readonly #file: string;

  /**
   * @param scope - the space
   * @param env - the environment of the commander
   */
  constructor(scope: SpaceScope, env: Env) {
    this.#scope = scope;
    this.#home = env.HOME || homedir();
    this.#file = join(tasksPlace(env, scope.key), "worktrees.json");
  }

  /** @returns every worktree that was made and not removed */
  // TEST:worktrees.test.ts[add]
  list(): Worktree[] {
    return existsSync(this.#file) ? JSON.parse(readFileSync(this.#file, "utf8")) : [];
  }

  /**
   * Finds a worktree.
   *
   * @param branch - its branch
   * @returns the worktree
   * @throws Error when the commander made none for this branch
   */
  // TEST:worktrees.test.ts[remove]
  find(branch: string): Worktree {
    const found = this.list().find((each) => each.branch === branch);
    if (!found) throw new Error(`You made no worktree for the branch ${JSON.stringify(branch)}.`);
    return found;
  }

  /**
   * Makes a worktree with a new branch.
   *
   * @param from - the folder of the commander, or of a submodule in it
   * @param branch - the name of the new branch
   * @param base - the branch or commit to start from; the current commit when left out
   * @returns the worktree
   * @throws Error when there is no repository, or when git refuses
   */
  // TEST:worktrees.test.ts[add, refused]
  async add(from: string, branch: string, base?: string): Promise<Worktree> {
    const repository = await this.#scope.repository(from);
    if (!repository) throw new Error("Your folder is in no git repository, so there can be no worktree. Let the tasks run one after the other.");
    const name = slug(branch);
    if (!name) throw new Error("The name of the branch needs a Latin letter or a digit, because the folder is named after it.");
    const { top, data } = repository;
    // The place Dogr Desktop uses. A submodule has its git data in a folder with its name, every other repository in `.git`.
    const place = join(this.#home, ".dogr", "worktrees", basename(basename(data) === ".git" ? dirname(data) : data));
    // Two repositories can have a branch of the same name, and a worktree is named by its branch alone.
    if (this.list().some((each) => each.branch === branch && each.data !== data)) {
      throw new Error(`You have a worktree for a branch ${JSON.stringify(branch)} of another repository already. Take another name.`);
    }
    if (below(place, top)) throw new Error(`The worktree would lie inside the repository ${top}.`);
    const folder = join(place, name);
    await this.#scope.addWorktree(top, folder, branch, base);

    const all = this.list();
    const numbers = all.map(({ space }) => Number(/\d+$/.exec(space)![0]));
    const made = { branch, folder: realpathSync(folder), space: worktreeSpace(this.#scope.home.space, Math.max(0, ...numbers) + 1), data };
    this.#save([...all, made]);
    return made;
  }

  /**
   * Removes the folder of a worktree. Its branch with every commit stays.
   *
   * @param branch - the branch it was made for
   * @returns the worktree that was removed
   * @throws Error when something in it would be lost or somebody still uses it
   */
  // TEST:worktrees.test.ts[remove]
  async remove(branch: string): Promise<Worktree> {
    const tree = this.find(branch);
    const open = (await this.#scope.status()).panes.filter((pane) => pane.space === tree.space);
    if (open.length > 0) {
      const names = open.map((pane) => (pane.task ? `your agent ${pane.task}` : `terminal ${pane.terminal} of the user`));
      throw new Error(`Not removed: ${names.join(", ")} is still open there.`);
    }
    // The user may have removed it already, for example in Dogr Desktop.
    if (existsSync(tree.folder)) {
      const facts = await this.#scope.folderFacts(tree.folder);
      // Commits on no branch would be lost with the folder, and git does not look for them.
      if (facts && !facts.branch) throw new Error("Not removed: no branch is checked out there, so commits could be lost. Ask the user.");
      await this.#scope.removeWorktree(tree.data, tree.folder);
    } else {
      // Git still knows a folder that was deleted by hand, and would hold its branch and its place. It fails for one that git
      // forgot already, which is what is wanted anyway.
      await this.#scope.removeWorktree(tree.data, tree.folder).catch(() => undefined);
    }
    this.#save(this.list().filter((each) => each.branch !== branch));
    return tree;
  }

  /** Writes the file. */
  #save(all: Worktree[]): void {
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    replaceFile(this.#file, all);
  }
}
