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

/** A worktree that this commander removed itself, whose card in Dogr Desktop may still be there. */
interface Removed extends GoneCard {
  /** When it was removed, in milliseconds since 1970. */
  at: number;
  /** Whether its card was seen and taken away. */
  cleared?: true;
}

/**
 * How long after a removal the card is looked for often, in milliseconds. The desktop makes it only after it saw the last pane close, and
 * each of its windows does.
 */
const CARD_SOON = 60_000;
/** The time between two looks for it then. */
const CARD_EVERY = 5_000;
/** The time between two looks later: a desktop that has no connection makes the card once it is back. */
const CARD_LATER = 10 * 60_000;
/** After this time a card that never came is not looked for any more. */
const CARD_FORGET = 7 * 24 * 60 * 60_000;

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
    // A space whose card may still be there is not used again, or the card of the new worktree would be taken for it.
    const numbers = [...all, ...this.#removed()].map(({ space }) => Number(/\d+$/.exec(space)![0]));
    const made = { branch, folder: realpathSync(folder), space: worktreeSpace(this.#scope.home.space, Math.max(0, ...numbers) + 1), data };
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
   * Takes away the cards of the worktrees that this commander removed itself, when it is time to look for them again. A card is no reason to
   * stop anything, so whatever goes wrong is tried again later without a word.
   *
   * @param now - the present time, in milliseconds since 1970
   */
  // TEST:cards.test.ts[late, restored]
  async clearCards(now = Date.now()): Promise<void> {
    if (now < this.#cardsAt) return;
    this.#cardsAt = now + CARD_EVERY;
    try {
      const made = this.list();
      const before = this.#removed();
      // With its folder there again the user restored it from the card, unless this commander made another worktree in the same place.
      const wanted = before.filter(({ folder }) => !existsSync(folder) || made.some((each) => each.folder === folder));
      const cleared = wanted.length ? await this.#scope.removeCards(wanted) : [];
      const left = wanted
        .map((each): Removed => (cleared.includes(each.space) ? { ...each, cleared: true } : each))
        .filter((each) => now - each.at < (each.cleared ? CARD_SOON : CARD_FORGET));
      // Read again: a worktree can have been removed meanwhile.
      const known = new Set(before.map(({ space }) => space));
      const after = [...left, ...this.#removed().filter(({ space }) => !known.has(space))];
      if (JSON.stringify(after) !== JSON.stringify(before)) replaceFile(this.#removedFile, after);
      if (!after.some(({ at }) => now - at < CARD_SOON)) this.#cardsAt = now + CARD_LATER;
    } catch {
      // See above.
    }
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
