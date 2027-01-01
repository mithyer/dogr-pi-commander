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
import type { MadeBranch } from "./threads.ts";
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

/** Writes a path as the system names it, also when its last parts are not there. */
function settled(path: string): string {
  return existsSync(path) ? realpathSync(path) : join(settled(dirname(path)), basename(path));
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
  /** The folders that were made again and are in use, each with how many use it, and what ends once nobody does. */
  readonly #lent = new Map<string, { users: number; made: Promise<Worktree>; over?: Promise<void> }>();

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
    const place = this.#placeOf(data);
    this.#mustBeFree(branch, data);
    if (below(place, top)) throw new Error(`The worktree would lie inside the repository ${top}.`);
    const folder = join(place, name);
    // Asked for first: when it fails, there is no folder yet that nobody would know.
    const used = await this.#scope.usedNumbers();
    await this.#scope.addWorktree(top, folder, branch, base);
    return this.#note({ branch, folder: realpathSync(folder), data }, used);
  }

  /**
   * Has the folder of an agent there while something is done. One that was removed is made again from its branch, at its old place, and is
   * removed again at the end when nobody stays in it.
   *
   * @param folder - the folder
   * @param made - the branches that the commander made, among which that of the folder is looked for
   * @param run - what is done; it gets the worktree when its folder was made again for this
   * @param stays - tells at the end whether an agent is open in the folder
   * @returns what `run` returned
   * @throws Error when the folder is gone and cannot be made again, or whatever `run` throws
   */
  // TEST:worktrees.test.ts[again, submodule]
  async whileThere<T>(folder: string, made: Pick<MadeBranch, "data" | "branch">[], run: (again?: Worktree) => Promise<T>, stays: () => boolean): Promise<T> {
    // The commander and the user can want agents of one folder back at the same time. Neither may lose it because the other gives up.
    for (let over; (over = this.#lent.get(folder)?.over); ) await over;
    let lent = this.#lent.get(folder);
    if (!lent) {
      if (existsSync(folder)) return run();
      this.#lent.set(folder, (lent = { users: 0, made: this.#again(folder, made) }));
    }
    lent.users++;
    try {
      return await run(await lent.made);
    } finally {
      if (--lent.users === 0) {
        const { made } = lent;
        // It was just made, so git refuses only what somebody else put there. Then it stays, and the list still names it.
        const giveUp = async () => void (!stays() && (await this.remove((await made).branch)));
        lent.over = giveUp().catch(() => undefined).finally(() => this.#lent.delete(folder));
        await lent.over;
      }
    }
  }

  /**
   * Makes the folder of a removed worktree again. Which branch it had is told by its name, because that is made from the branch.
   *
   * @param folder - the folder
   * @param made - the branches that the commander made
   * @returns the worktree, with a new space
   * @throws Error that says why it cannot be made
   */
  async #again(folder: string, made: Pick<MadeBranch, "data" | "branch">[]): Promise<Worktree> {
    const gone = `The folder ${folder} is not there any more, and it cannot be made again:`;
    const fits = made.filter(({ data, branch }) => settled(join(this.#placeOf(data), slug(branch))) === folder);
    const [found] = fits;
    if (!found) throw new Error(`${gone} no branch of yours is known for it.`);
    if (fits.length > 1) throw new Error(`${gone} it could belong to ${fits.map(({ branch }) => JSON.stringify(branch)).join(", ")}.`);
    const { data, branch } = found;
    try {
      if (!existsSync(data)) throw new Error("Its repository is gone.");
      this.#mustBeFree(branch, data);
      const used = await this.#scope.usedNumbers();
      // Git still knows a folder that was deleted by hand, see `remove`.
      await this.#scope.removeWorktree(data, folder).catch(() => undefined);
      await this.#scope.restoreWorktree(data, folder, branch);
      return this.#note({ branch, folder, data }, used);
    } catch (error) {
      throw new Error(`${gone} ${(error as Error).message}`);
    }
  }

  /** Tells where the worktrees of a repository lie, which is the place Dogr Desktop uses. */
  #placeOf(data: string): string {
    // A submodule has its git data in a folder with its name, every other repository in `.git`.
    return join(this.#home, ".dogr", "worktrees", basename(basename(data) === ".git" ? dirname(data) : data));
  }

  /** Makes sure that no other repository has a worktree for a branch of this name: a worktree is named by its branch alone. */
  #mustBeFree(branch: string, data: string): void {
    if (!this.list().some((each) => each.branch === branch && each.data !== data)) return;
    throw new Error(`You have a worktree for a branch ${JSON.stringify(branch)} of another repository already. Take another name.`);
  }

  /**
   * Gives a new worktree its space and remembers it.
   *
   * @param tree - the worktree, whose folder is there
   * @param used - the numbers of spaces that somebody knows, asked for before the folder was made
   * @returns the worktree with its space
   */
  #note(tree: Omit<Worktree, "space">, used: number[]): Worktree {
    // From here on nothing waits, or two worktrees made at once could get the same number. None is given out twice: the desktop may
    // still have a card of the old one, or write it later, and would take the new worktree for it.
    const all = this.list().filter(({ folder }) => folder !== tree.folder);
    const known = [...this.list(), ...this.#removed()].map(({ space }) => numberOf(space) ?? 0);
    const highest: number = existsSync(this.#numberFile) ? JSON.parse(readFileSync(this.#numberFile, "utf8")).highest : 0;
    const number = Math.max(highest, ...known, ...used) + 1;
    const made = { branch: tree.branch, folder: tree.folder, space: worktreeSpace(this.#scope.home.space, number), data: tree.data };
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
