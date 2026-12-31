// The worktrees one commander made: a branch with a folder of its own, for a task that runs next to another one. In Dogr a worktree is
// a space of its own; the desktop shows it below the space of its repository.

import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import type { GoneCard } from "./cards.ts";
import { below } from "./guard.ts";
import type { SpaceScope } from "./scope.ts";
import { replaceFile, tasksPlace } from "./tasks.ts";
import { numberOf, worktreeSpace } from "./world.ts";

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

/** A worktree that this commander removed itself, whose card in Dogr Desktop may still be there. */
interface Removed extends GoneCard {
  /** When it was removed, in milliseconds since 1970. */
  at: number;
}

/**
 * How long after a removal the card is looked for, in milliseconds. The desktop makes it only after it saw the last pane close, and each of
 * its windows does. Later nobody can tell any more whether the user wants the card, so one that comes then stays.
 */
const CARD_TIME = 60_000;
/** The time between two looks for it. */
const CARD_EVERY = 5_000;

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
  /** The file with those this commander removed, as long as their cards are looked for. */
  readonly #removedFile: string;
  /** The file with the highest number that a space of a worktree ever got. */
  readonly #numberFile: string;
  /** When the cards are looked for next. */
  #cardsAt = 0;

  /**
   * @param scope - the space
   * @param env - the environment of the commander
   */
  constructor(scope: SpaceScope, env: Env) {
    this.#scope = scope;
    this.#home = env.HOME || homedir();
    this.#file = join(tasksPlace(env, scope.key), "worktrees.json");
    this.#removedFile = join(tasksPlace(env, scope.key), "removed-worktrees.json");
    this.#numberFile = join(tasksPlace(env, scope.key), "worktree-number.json");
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
  // TEST:worktrees.test.ts[add, refused], cards.test.ts[reused]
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
    // Asked for first: when it fails, there is no folder yet that nobody would know.
    const used = await this.#scope.usedNumbers();
    await this.#scope.addWorktree(top, folder, branch, base);

    // From here on nothing waits, or two worktrees made at once could get the same number. None is given out twice: the desktop may
    // still have a card of the old one, or write it later, and would take the new worktree for it.
    const all = this.list();
    const known = [...all, ...this.#removed()].map(({ space }) => numberOf(space) ?? 0);
    const highest: number = existsSync(this.#numberFile) ? JSON.parse(readFileSync(this.#numberFile, "utf8")).highest : 0;
    const number = Math.max(highest, ...known, ...used) + 1;
    const made = { branch, folder: realpathSync(folder), space: worktreeSpace(this.#scope.home.space, number), data };
    mkdirSync(dirname(this.#numberFile), { recursive: true, mode: 0o700 });
    replaceFile(this.#numberFile, { highest: number });
    this.#save([...all, made]);
    return made;
  }

  /**
   * Removes the folder of a worktree and its card in Dogr Desktop. Its branch with every commit stays. When the folder is gone already,
   * somebody else removed it, and its card is left to the user (asked, 2026-12-31).
   *
   * @param branch - the branch it was made for
   * @returns the worktree that was removed, and whether its folder was gone before
   * @throws Error when something in it would be lost or somebody still uses it
   */
  // TEST:worktrees.test.ts[remove], cards.test.ts[removed, outside]
  async remove(branch: string): Promise<Worktree & { outside: boolean }> {
    const tree = this.find(branch);
    const open = (await this.#scope.status()).panes.filter((pane) => pane.space === tree.space);
    if (open.length > 0) {
      const names = open.map((pane) => (pane.task ? `your agent ${pane.task}` : `terminal ${pane.terminal} of the user`));
      throw new Error(`Not removed: ${names.join(", ")} is still open there.`);
    }
    // The user may have removed it already, for example in Dogr Desktop.
    const outside = !existsSync(tree.folder);
    if (!outside) {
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
    if (!outside) {
      replaceFile(this.#removedFile, [...this.#removed(), { space: tree.space, folder: tree.folder, at: Date.now() }]);
      this.#cardsAt = 0;
      await this.clearCards();
    }
    return { ...tree, outside };
  }

  /**
   * Takes away the cards of the worktrees that this commander removed itself within the last minute. With its folder there again or a pane
   * open in its space, a worktree is the user's, and its card is not looked for any more. A card is no reason to stop anything, so whatever
   * goes wrong is tried again later without a word. It is called about once a second.
   *
   * @param now - the present time, in milliseconds since 1970
   */
  // TEST:cards.test.ts[late, restored, reopened pane, closed]
  async clearCards(now = Date.now()): Promise<void> {
    try {
      // Before the waiting time: the user can restore a folder and remove it again between two looks. A clock that was set back must not
      // make the time longer.
      this.#keepNoted(({ folder, at }) => Math.abs(now - at) < CARD_TIME && !existsSync(folder));
      if (now < this.#cardsAt || !this.#removed().length) return;
      this.#cardsAt = now + CARD_EVERY;
      const { panes } = await this.#scope.status();
      this.#keepNoted(({ space }) => !panes.some((pane) => pane.space === space));
      const wanted = this.#removed();
      if (wanted.length) await this.#scope.removeCards(wanted, (taken) => this.#keepNoted(({ space }) => space !== taken.space));
    } catch {
      // See above.
    }
  }

  /** Forgets the removed worktrees that do not pass. Nothing waits in here, so calls side by side cannot bring one back. */
  #keepNoted(passes: (each: Removed) => boolean): void {
    const before = this.#removed();
    const after = before.filter(passes);
    if (after.length < before.length) replaceFile(this.#removedFile, after);
  }

  /** Those this commander removed and whose cards are still looked for. */
  #removed(): Removed[] {
    return existsSync(this.#removedFile) ? JSON.parse(readFileSync(this.#removedFile, "utf8")) : [];
  }

  /** Writes the file. */
  #save(all: Worktree[]): void {
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    replaceFile(this.#file, all);
  }
}
