// The threads of one commander space: one record for each goal that can be finished by itself, so that several stand side by side. A
// thread is a line in a ledger. It is no process and starts nothing. Which thread an agent works for stands in its instructions
// (`Order.thread`), and wake-ups stay in `followup.json`.

import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import { type FollowUp, checkedLine, storedLine } from "./followup.ts";
import { overlap } from "./guard.ts";
import { type Mark, type Over, THREADS_FILE, type ThreadLock, type Told, type Waiting, locksIn, oversIn, stillClaimed, waitingIn } from "./locks.ts";
import type { Role } from "./roles.ts";
import { TaskFolder, replaceFile, tasksPlace } from "./tasks.ts";

/** What the parameter `thread` says for a step that belongs to no thread. */
export const NONE = "none";

/** What the parameter `thread` of `goal_status` says to open a further thread. */
export const NEW = "new";

/** How long a thread that ended is kept, in milliseconds: 30 days, like the files of an agent that is gone. */
const KEEP = 30 * 24 * 60 * 60_000;

/** `open` is worked on, `parked` waits until somebody takes it up again. The others are over: `landed` when its branch went into the base. */
export type ThreadState = "open" | "parked" | "done" | "dropped" | "landed";

/** A checkout that a thread writes in. */
export interface Place {
  /** The folder its agents work in. */
  folder: string;
  /** The branch that was checked out there at its last instruction; missing without one. */
  branch?: string;
}

/** A branch that the commander made. */
export interface MadeBranch {
  /** The folder with the git data of the repository, which all of its checkouts share. */
  data: string;
  /** The name of the branch. */
  branch: string;
  /** The local branch it started from; missing when it started from anything else. */
  base?: string;
  /** The thread it is for: the first one that wrote on it. */
  thread?: string;
  /** The commit it was at when it last landed. Without its base, which may be gone by then, only this tells that nothing is left. */
  landed?: string;
  /** The thread that landed it then. One that takes the branch over later has not landed anything by that. */
  landedBy?: string;
}

/** One goal that can be finished by itself. */
export interface Thread {
  /** The id, `t1` for the first one. It is never used again. */
  id: string;
  /** What the goal is and what still remains, in one short line of the commander's model. */
  goal: string;
  /** How it stands. */
  state: ThreadState;
  /** When it was opened, in milliseconds since 1970. */
  since: number;
  /** When it ended, in milliseconds since 1970; missing while it is open or parked. */
  ended?: number;
  /** The threads that have to be over before this one writes. */
  after?: string[];
  /**
   * Where it writes. It is one place, unless it was the only open thread when it went to another one, as one goal always could. While it is
   * open no other thread writes there.
   */
  places?: Place[];
  /** The folder with the git data for each folder it ever wrote in, kept when that is removed: it tells when files of two threads are the same. */
  repositories?: Record<string, string>;
  /** What it has to itself, also while it is parked, see locks.ts. Commanders of other spaces read this. */
  locks?: ThreadLock[];
  /** The locks that it was refused and waits for; only while it is open. */
  waits?: Waiting;
}

/** What `threads.json` holds. */
interface StoredThreads {
  /** The highest number that an id ever had. */
  last: number;
  /** The threads, the oldest first. */
  threads: Thread[];
  /** The branches that the commander made. */
  bases?: MadeBranch[];
  /** The process of the commander that wrote this. While it runs, nobody takes over the locks of an open thread. */
  commander?: Mark;
  /** The locks that threads took over, for as long as the old claim is written down somewhere. */
  over?: Over[];
}

/** What tells for which thread an instruction is, see {@link Threads.which}. */
export interface Meant {
  /** The parameter `thread` of the call. */
  named?: string;
  /** The role of the agent. */
  role: Role;
  /** The task whose work a new agent checks, with its thread. */
  checked?: { task: string; thread?: string };
  /** The present thread of an agent that is there already. */
  present?: string;
  /** Whether that agent is at work, so that the instruction becomes part of its run. */
  working?: boolean;
  /** The thread in which this agent found problems whose repair only it may check, or in which a change waits that it was started to check. */
  finding?: string;
}

/** Reads the number of an id such as `t12`; 0 when it is none. */
const numberOf = (id: unknown): number => Number(/^t([1-9]\d{0,8})$/.exec(typeof id === "string" ? id : "")?.[1] ?? 0);

/**
 * Names threads in one line, for the model and the user.
 *
 * @param threads - the threads
 * @returns each one with its goal, such as `t1 ("Ship it")`
 */
// TEST:threads.test.ts[which]
export const nameThreads = (threads: Pick<Thread, "id" | "goal">[]): string => threads.map(({ id, goal }) => `${id} (${JSON.stringify(goal)})`).join(", ");

/**
 * Reads the goals of all threads of a space, also of those that ended, for the window. Nothing is written.
 *
 * @param place - the folder with the tasks of the space, see `tasksPlace`
 * @returns the goal for each id; what cannot be read is left out
 */
// TEST:exchange.test.ts[reader: an agent has the goal]
export function goalsIn(place: string): Map<string, string> {
  try {
    const { threads } = JSON.parse(readFileSync(join(place, THREADS_FILE), "utf8"));
    return new Map((Array.isArray(threads) ? threads : []).flatMap((each): [string, string][] => {
      const goal = storedLine(each?.goal);
      return numberOf(each?.id) && goal ? [[each.id, goal]] : [];
    }));
  } catch {
    // Missing or broken. The agents are shown all the same.
    return new Map();
  }
}

/** Leaves out an empty list of locks. */
const plain = ({ locks, ...thread }: Thread): Thread => ({ ...thread, ...(locks?.length ? { locks } : {}) });

/** Takes from a thread what it has only while it is open; one that is over keeps no locks either. */
const put = ({ waits: _, locks, ...thread }: Thread, over: boolean): Thread => ({ ...thread, ...(locks && !over ? { locks } : {}) });

/** The threads of one space, kept in `threads.json` next to its tasks. Only the commander of the space writes it. */
// TEST:threads.test.ts, extension.test.ts[threads]
export class Threads {
  /** The path of `threads.json`. */
  readonly #file: string;
  /** The folder with the tasks of the space. */
  readonly #place: string;
  /** What the file holds. */
  #state: StoredThreads;
  /** This process, which tells others whether the commander is there. */
  readonly #commander: Mark = { pid: process.pid, at: Date.now() };
  /** Where a copy of the file is that could not be read whole, see `lost`. */
  #lost: string | undefined;

  /**
   * @param env - the environment, which tells where the state folder is
   * @param key - the key of the space, see `SpaceScope.key`
   */
  constructor(env: Env, key: string) {
    this.#place = tasksPlace(env, key);
    this.#file = join(this.#place, THREADS_FILE);
    this.#state = this.#load();
  }

  /** The path of a copy of the file, when threads in it could not be read and are missing here; nothing when all is well. */
  // TEST:threads.test.ts[broken], extension.test.ts[threads: a broken]
  get lost(): string | undefined {
    return this.#lost;
  }

  /** The threads that are open, the oldest first. */
  get open(): Thread[] {
    return this.#state.threads.filter(({ state }) => state === "open");
  }

  /** The threads that are parked, the oldest first. */
  get parked(): Thread[] {
    return this.#state.threads.filter(({ state }) => state === "parked");
  }

  /** The branches that the commander made, also those whose worktree was removed. */
  // TEST:extension.test.ts[reopen: a removed worktree]
  get branches(): MadeBranch[] {
    return this.#state.bases ?? [];
  }

  /**
   * Tells whether an instruction that names no thread can only be for this one.
   *
   * @param id - its id
   * @returns whether it is open and no other one is
   */
  // TEST:threads.test.ts[which]
  isOnly(id: string): boolean {
    const { open } = this;
    return open.length === 1 && open[0]!.id === id;
  }

  /**
   * Tells whether a thread is over: done, dropped or landed. One that is not known any more ended long ago.
   *
   * @param id - its id
   * @returns whether nobody works for it any more; a parked one is not over
   */
  // TEST:threads.test.ts[is over]
  isOver(id: string): boolean {
    const thread = this.find(id);
    return !thread || thread.ended !== undefined;
  }

  /**
   * Finds a thread, also one that ended.
   *
   * @param id - its id
   * @returns the thread, or nothing when there is none with this id
   */
  find(id: string | undefined): Thread | undefined {
    return this.#state.threads.find((thread) => thread.id === id);
  }

  /**
   * Takes over the one goal that a version without threads kept, and puts away wake-ups whose thread is not open any more.
   *
   * @param followup - the wake-ups of the space, with that goal
   */
  // TEST:threads.test.ts[old goal]
  takeOver(followup: FollowUp): void {
    const { goal } = followup;
    // Once only: a goal that is still there beside the file was taken over by a commander that ended before it could remove it.
    if (goal && !existsSync(this.#file)) this.#add(goal.summary, goal.at);
    followup.clearGoal();
    followup.keepWakes(this.open.map(({ id }) => id));
    // At once: until then others take this commander for closed, and its locks can be taken over.
    if (this.#state.threads.some(({ locks }) => locks)) this.#save(this.#state);
  }

  /**
   * Writes down that a thread claims locks. They count for everybody from now on, but it has them only after {@link keepLocks}.
   *
   * @param id - the thread
   * @param locks - the full names of those it does not have yet
   * @param over - the claims of other threads that this takes over
   * @param now - the present time in milliseconds
   */
  // TEST:threads.test.ts[locks], thread-locks.test.ts[a thread]
  claimLocks(id: string, locks: string[], over: Omit<Over, "by" | "claiming">[], now = Date.now()): void {
    const claiming = { pid: process.pid, at: now };
    const thread = this.#known(id);
    const claimed = locks.map((lock) => ({ lock, at: now, claiming }));
    this.#change({ ...thread, locks: [...(thread.locks ?? []), ...claimed] }, [...(this.#state.over ?? []), ...over.map((each) => ({ ...each, by: id, claiming }))]);
  }

  /**
   * Takes back what {@link claimLocks} wrote. What the thread had before stays.
   *
   * @param id - the thread
   */
  // TEST:threads.test.ts[locks]
  unclaimLocks(id: string): void {
    const thread = this.#known(id);
    this.#change({ ...thread, locks: (thread.locks ?? []).filter(({ claiming }) => !claiming) }, (this.#state.over ?? []).filter(({ claiming }) => !claiming));
  }

  /**
   * Gives a thread the locks that it claimed, and gives back those that it does not want any more.
   *
   * @param id - the thread
   * @param locks - the full names of all that it has from now on
   */
  // TEST:threads.test.ts[locks], thread-locks.test.ts[a thread, taking over]
  keepLocks(id: string, locks: string[]): void {
    this.#known(id);
    const over = (this.#state.over ?? []).map(({ claiming: _, ...each }) => each);
    // Within this space the old claim is removed here. Any other one is removed by its own commander.
    const own = existsSync(this.#place) ? realpathSync(this.#place) : this.#place;
    const stays = (of: string, held: ThreadLock) => !over.some((each) => each.place === own && each.thread === of && each.lock === held.lock && each.at === held.at);
    const threads = this.#state.threads.map((each) => {
      if (!each.locks) return each;
      const left = each.id === id ? each.locks.filter(({ lock }) => locks.includes(lock)).map(({ lock, at }) => ({ lock, at })) : each.locks;
      return plain({ ...each, locks: left.filter((held) => stays(each.id, held)) });
    });
    this.#save({ ...this.#state, threads, over: over.filter(({ place }) => place !== own) });
  }

  /**
   * Removes a lock that somebody else took over.
   *
   * @param id - the thread that had it
   * @param lock - the full name
   * @param at - since when it had it, so that a later claim of the same lock stays
   * @returns whether it was still written down
   */
  // TEST:thread-locks.test.ts[taking over]
  loseLock(id: string, lock: string, at: number): boolean {
    const thread = this.find(id);
    if (!thread?.locks?.some((held) => held.lock === lock && held.at === at)) return false;
    this.#change({ ...thread, locks: thread.locks.filter((held) => held.lock !== lock || held.at !== at) });
    return true;
  }

  /** Forgets what was taken over once the old claim is gone. */
  // TEST:thread-locks.test.ts[taking over]
  forgetOver(): void {
    const { over = [] } = this.#state;
    const left = over.filter((each) => each.claiming || stillClaimed(each));
    if (left.length < over.length) this.#save({ ...this.#state, over: left });
  }

  /**
   * Remembers which locks a thread waits for, in place of what it waited for before.
   *
   * @param id - the thread; nothing happens unless it is open
   * @param locks - the full names; none when it does not wait any more
   * @param told - what it was told about them and still holds
   * @returns whether it waits now
   */
  // TEST:threads.test.ts[locks], thread-locks.test.ts[a thread]
  wait(id: string | undefined, locks: string[], told: Told[] = []): boolean {
    const thread = this.find(id);
    if (thread?.state !== "open") return false;
    const { waits: before, ...rest } = thread;
    if (!locks.length) {
      if (before) this.#change(rest);
      return false;
    }
    const same = before?.locks.length === locks.length && locks.every((lock) => before.locks.includes(lock));
    this.#change({ ...rest, waits: { locks, since: same ? before.since : Date.now(), ...(told.length ? { told } : {}) } });
    return true;
  }

  /**
   * Opens a thread, takes up a parked one, or writes down what remains of one.
   *
   * @param goal - the goal and what remains, in one short line; it may be missing when a parked thread is taken up or only the order changes
   * @param named - `new`, or the id of the thread. Left out, it is the only open one, or a new one when none is open
   * @param now - the present time in milliseconds
   * @param after - the threads that have to be over before this one writes; `none` alone for none any more. Left out, nothing changes
   * @param more - whether the call says something else about the thread, so that the goal may be left out
   * @returns the thread
   * @throws Error when the goal is empty or too long, when it is not clear which thread is meant or that one is over, when threads would
   *   wait for each other, and when another open thread has the place of a parked one
   */
  // TEST:threads.test.ts[states, order, places]
  activate(goal: unknown, named?: string, now = Date.now(), after?: string[], more = false): Thread {
    const thread = named === NEW ? undefined : this.#meant(named);
    const order = after && { after: this.#order(after, thread?.id) };
    if (!thread) return this.#add(checkedLine(goal, "summary"), now, order);
    if (thread.ended) throw new Error(`${thread.id} is ${thread.state}. Open a new thread with thread "${NEW}".`);
    // It keeps its goal when nothing new is said about it. Models fill in what they leave out with an empty text.
    const changes = order !== undefined || more;
    const silent = goal === undefined || (changes && typeof goal === "string" && !goal.trim());
    const text = silent && (thread.state === "parked" || changes) ? thread.goal : checkedLine(goal, "summary");
    if (thread.state === "parked") for (const { folder } of thread.places ?? []) this.#mustBeFree(thread.id, folder);
    return this.#change({ ...thread, ...order, goal: text, state: "open" });
  }

  /**
   * Finds what a thread still waits for.
   *
   * @param thread - the thread
   * @returns the threads that have to be over first and are not
   */
  // TEST:threads.test.ts[order]
  waitsFor({ after = [] }: Thread): Thread[] {
    return after.flatMap((id) => this.find(id) ?? []).filter(({ ended }) => ended === undefined);
  }

  /**
   * Finds the open threads that were to wait for one.
   *
   * @param id - its id
   * @returns the threads, also those that wait for others as well
   */
  // TEST:threads.test.ts[order]
  waiting(id: string): Thread[] {
    return this.open.filter(({ after }) => after?.includes(id));
  }

  /**
   * Makes sure that a thread may write in a folder. One that is not open any more, whose work is only checked, is not held back.
   *
   * @param id - the thread
   * @param folder - the folder
   * @param ordered - whether it has to wait for the threads before it; false for the check of work that is there already
   * @throws Error when it waits for another thread, when another open one has the folder, or when it has a place elsewhere
   */
  // TEST:threads.test.ts[order, places]
  mayWrite(id: string, folder: string, ordered = true): void {
    const thread = this.find(id);
    if (thread?.state !== "open") return;
    const before = ordered ? this.waitsFor(thread) : [];
    if (before.length) {
      throw new Error(
        `${id} waits for ${before.map((each) => `${nameThreads([each])}, which is ${each.state}`).join(", and ")}. Finish that first; a planner can start now. ` +
          `When ${id} does not need it any more: goal_status, state "active", thread "${id}", after ["${NONE}"].`,
      );
    }
    this.#mustBeFree(id, folder);
    const places = thread.places ?? [];
    // A single goal may go from one repository to the next, as before there were threads.
    if (!places.length || this.open.length < 2 || places.some((place) => overlap(place.folder, folder))) return;
    throw new Error(
      `${id} works in ${places.map((place) => place.folder).join(", ")}, and with several open threads each one has one place. Start its agents there, ` +
        `or open a thread for the part in ${folder}, with after when it needs the other one.`,
    );
  }

  /**
   * Remembers where a thread writes, and for which thread a branch is that the commander made.
   *
   * @param id - the thread; nothing happens unless it is open
   * @param place - the folder with its branch
   * @param data - the folder with the git data of the repository; missing without git
   */
  // TEST:threads.test.ts[places, branches]
  claim(id: string, place: Place, data?: string): void {
    const thread = this.find(id);
    if (thread?.state !== "open") return;
    const places = [...(thread.places ?? []).filter(({ folder }) => folder !== place.folder), place];
    const repositories = data === undefined ? {} : { repositories: { ...thread.repositories, [place.folder]: data } };
    const bases = this.#state.bases?.map((each) => {
      const free = !each.thread || this.find(each.thread)?.ended !== undefined || !this.find(each.thread);
      return free && each.data === data && each.branch === place.branch ? { ...each, thread: id } : each;
    });
    this.#save({ ...this.#state, threads: this.#state.threads.map((each) => (each.id === id ? { ...thread, places, ...repositories } : each)), ...(bases ? { bases } : {}) });
  }

  /**
   * Forgets a folder that was removed, so that a new one with its name is free.
   *
   * @param folder - the folder
   */
  // TEST:threads.test.ts[places]
  leave(folder: string): void {
    if (!this.#state.threads.some(({ places }) => places?.some((place) => place.folder === folder))) return;
    const threads = this.#state.threads.map((each) => (each.places ? { ...each, places: each.places.filter((place) => place.folder !== folder) } : each));
    this.#save({ ...this.#state, threads });
  }

  /**
   * Remembers a branch that the commander made.
   *
   * @param made - the branch and what it started from
   */
  // TEST:threads.test.ts[branches], extension.test.ts[threads: a branch]
  made(made: MadeBranch): void {
    const others = (this.#state.bases ?? []).filter(({ data, branch }) => data !== made.data || branch !== made.branch);
    this.#save({ ...this.#state, bases: [...others, made] });
  }

  /**
   * Finds the other thread that a branch was made for, when that one is not over.
   *
   * @param id - the thread that wants to write on it
   * @param data - the folder with the git data of the repository
   * @param branch - the branch
   * @returns the other thread, or nothing when the branch is free or was not made by the commander
   */
  // TEST:threads.test.ts[branches]
  madeFor(id: string, data: string, branch: string): Thread | undefined {
    const thread = this.find(this.madeBranch(data, branch)?.thread);
    return thread && thread.id !== id && !thread.ended ? thread : undefined;
  }

  /**
   * Ends or parks a thread.
   *
   * @param state - how it stands from now on
   * @param named - its id; left out, it is the only open one
   * @param now - the present time in milliseconds
   * @returns the thread, or nothing when none was named and none is open
   * @throws Error when it is not clear which thread is meant, or when that one is over already
   */
  // TEST:threads.test.ts[states]
  close(state: Exclude<ThreadState, "open" | "landed">, named?: string, now = Date.now()): Thread | undefined {
    if (named === NEW) throw new Error(`thread "${NEW}" goes with state "active" only.`);
    const thread = this.#meant(named);
    if (!thread) return undefined;
    if (thread.ended) throw new Error(`${thread.id} is ${thread.state} already.`);
    return this.#change({ ...put(thread, state !== "parked"), state, ...(state === "parked" ? {} : { ended: now }) });
  }

  /**
   * Finds the thread whose branch is to go into its base. One that was marked done too early can still land.
   *
   * @param named - its id; left out, it is the only open one
   * @returns the thread
   * @throws Error when it is not clear which one is meant, or when it is parked, dropped or landed
   */
  // TEST:threads.test.ts[landed]
  toLand(named?: string): Thread {
    const thread = this.#meant(named);
    if (!thread) throw new Error("No thread is open, so name the one whose branch is meant.");
    if (thread.state === "parked") throw new Error(`${thread.id} is parked. Open it first: goal_status, state "active", thread "${thread.id}".`);
    if (thread.state === "dropped" || thread.state === "landed") throw new Error(`${thread.id} is ${thread.state} already.`);
    return thread;
  }

  /**
   * Notes that the branch of a thread went into its base, which ends the thread.
   *
   * @param id - its id
   * @param now - the present time in milliseconds
   * @returns the thread
   */
  // TEST:threads.test.ts[landed]
  land(id: string, now = Date.now()): Thread {
    const thread = this.toLand(id);
    return this.#change({ ...put(thread, true), state: "landed", ended: thread.ended ?? now });
  }

  /**
   * Finds a branch that the commander made.
   *
   * @param data - the folder with the git data of the repository
   * @param branch - its name
   * @returns what is known of it, or nothing when somebody else made it
   */
  // TEST:threads.test.ts[branches]
  madeBranch(data: string, branch: string): MadeBranch | undefined {
    return this.#state.bases?.find((each) => each.data === data && each.branch === branch);
  }

  /**
   * Lists the branches that the commander made for a thread, or that landed for it.
   *
   * @param id - the thread
   * @returns the branches
   */
  // TEST:land.test.ts[left]
  branchesOf(id: string): MadeBranch[] {
    return (this.#state.bases ?? []).filter(({ thread }) => thread === id);
  }

  /**
   * Parks every open thread, because the conversation that worked on them is over or the user stopped everything.
   *
   * @returns the threads that were open
   */
  // TEST:threads.test.ts[states], extension.test.ts[threads: /new]
  parkAll(): Thread[] {
    const { open } = this;
    for (const thread of open) this.#change({ ...put(thread, false), state: "parked" });
    return open;
  }

  /**
   * Removes the threads that ended long ago. Their ids are not used again.
   *
   * @param now - the present time in milliseconds
   */
  // TEST:threads.test.ts[ids]
  prune(now = Date.now()): void {
    const threads = this.#state.threads.filter(({ ended }) => ended === undefined || now - ended <= KEEP);
    if (threads.length !== this.#state.threads.length) this.#save({ ...this.#state, threads });
  }

  /**
   * Decides for which thread an instruction is. The rule is the same for all tools that give one.
   *
   * @param meant - what the call says, and what is known about the agent
   * @returns the id of the thread, or nothing when it belongs to none
   * @throws Error when the thread that was named does not fit, or when several are open and none was named
   */
  // TEST:threads.test.ts[which], extension.test.ts[threads]
  which({ named, role, checked, present, working, finding }: Meant): string | undefined {
    const { open } = this;
    if (checked && named !== undefined && (named === NONE ? undefined : named) !== checked.thread) {
      throw new Error(`${checked.task} belongs to ${checked.thread ?? "no thread"}, and its check does as well. Leave out thread.`);
    }
    if (named === NONE) {
      if (role === "coder" && open.length) throw new Error(`"${NONE}" is for a step that only reads. A coder needs a thread: ${this.#choice()}`);
      return undefined;
    }
    // Work is checked in its own thread, also when that is over by now.
    if (checked) return open.length ? checked.thread : undefined;
    // So is a repair by the one who found the problems, and a further change by who was started for that work. While another thread is open
    // that one has to be named: an instruction about something else would settle what waits there.
    if (finding && (named ?? (open.length ? undefined : present)) === finding) return finding;
    if (named !== undefined) {
      const thread = this.#known(named);
      if (thread.state === "parked") throw new Error(`${named} is parked. Open it first: goal_status, state "active", thread "${named}".`);
      if (thread.ended) throw new Error(`${named} is ${thread.state}. ${this.#choice()}`);
      return named;
    }
    // A word to an agent at work becomes part of its run, which stays where it began.
    if (working && present) return present;
    if (open.some(({ id }) => id === present)) return present;
    if (open.length > 1) throw new Error(`${open.length} threads are open, so say which one this is for. ${this.#choice()}${finding ? ` What it has to look at still is in ${finding}.` : ""}`);
    return open[0]?.id;
  }

  /**
   * Makes sure that a thread is open, for a wake-up of its own.
   *
   * @param id - its id
   * @returns the thread
   * @throws Error when it is not open
   */
  // TEST:extension.test.ts[threads: two goals]
  mustBeOpen(id: string): Thread {
    const thread = this.#known(id);
    if (thread.state !== "open") throw new Error(`${id} is ${thread.state}. ${this.#choice()}`);
    return thread;
  }

  /**
   * Finds the open thread that has a folder, a submodule of it or the project around it as its place.
   *
   * @param folder - the folder
   * @param id - a thread that does not count
   * @returns the thread, or nothing when the folder is free
   */
  // TEST:extension.test.ts[plan check]
  holderOf(folder: string, id?: string): Thread | undefined {
    return this.open.find((each) => each.id !== id && each.places?.some((place) => overlap(place.folder, folder)));
  }

  /** Makes sure that no other open thread writes in a folder, in a submodule of it or in the project around it. */
  #mustBeFree(id: string, folder: string): void {
    const other = this.holderOf(folder, id);
    if (!other) return;
    throw new Error(
      `${nameThreads([other])} is open and has ${other.places!.find((place) => overlap(place.folder, folder))!.folder}. Give ${id} another place ` +
        `(a submodule beside it, or worktree_add), let it wait (goal_status with after ["${other.id}"]), or finish or park ${other.id} first.`,
    );
  }

  /** Checks what a thread is to wait for. `self` is that thread, when it is there already. */
  #order(after: string[], self?: string): string[] {
    const ids = [...new Set(after.filter((id) => id !== NONE))];
    for (const id of ids) this.#known(id);
    /** Finds the way from a thread to `self` along what each one waits for. */
    const way = (id: string, seen: string[]): string[] | undefined => {
      if (id === self) return [...seen, id];
      if (seen.includes(id)) return undefined;
      for (const next of this.find(id)?.after ?? []) {
        const found = way(next, [...seen, id]);
        if (found) return found;
      }
      return undefined;
    };
    for (const id of self ? ids : []) {
      const circle = way(id, []);
      if (circle) throw new Error(`These threads would wait for each other: ${[self, ...circle].join(" after ")}.`);
    }
    return ids;
  }

  /** Says which threads can be named. */
  #choice(): string {
    const { open } = this;
    return open.length ? `Open threads: ${nameThreads(open)}.` : `No thread is open. goal_status opens one.`;
  }

  /** Finds a thread that was named. */
  #known(id: string): Thread {
    const thread = this.find(id);
    if (!thread) throw new Error(`There is no thread ${JSON.stringify(id)}. ${this.#choice()}`);
    return thread;
  }

  /** Finds the thread that `goal_status` is about: the named one, else the only open one, else none. */
  #meant(named?: string): Thread | undefined {
    if (named !== undefined) return this.#known(named);
    const { open } = this;
    if (open.length > 1) throw new Error(`${open.length} threads are open, so say which one with thread. ${this.#choice()}`);
    return open[0];
  }

  /** Opens a thread with the next id; `order` has what it waits for. */
  #add(goal: string, since: number, order?: Pick<Thread, "after">): Thread {
    const last = this.#state.last + 1;
    const thread: Thread = { id: `t${last}`, goal, state: "open", since, ...order };
    this.#save({ ...this.#state, last, threads: [...this.#state.threads, thread] });
    return thread;
  }

  /** Puts a thread in the place of the one with its id; `over` replaces what was taken over. */
  #change(changed: Thread, over = this.#state.over): Thread {
    const thread = plain(changed);
    this.#save({ ...this.#state, threads: this.#state.threads.map((each) => (each.id === thread.id ? thread : each)), ...(over ? { over } : {}) });
    return thread;
  }

  /**
   * Reads the file. What cannot be read in it is left out, so that a broken file does not stop the work. It is copied first, because the
   * next goal overwrites it.
   */
  #load(): StoredThreads {
    let raw: Partial<StoredThreads> | undefined;
    try {
      raw = JSON.parse(readFileSync(this.#file, "utf8"));
    } catch {
      // Missing or broken.
    }
    const threads = (Array.isArray(raw?.threads) ? raw.threads : []).flatMap((each: Partial<Thread> | null): Thread[] => {
      const goal = storedLine(each?.goal);
      if (!each || !numberOf(each.id) || !goal || typeof each.since !== "number") return [];
      const { id, since, state } = each as Thread;
      const after = Array.isArray(each.after) ? each.after.filter(numberOf) : [];
      const places = Array.isArray(each.places) ? each.places.filter((place) => typeof place?.folder === "string") : [];
      const known = Object.entries(each.repositories ?? {}).filter(([, data]) => typeof data === "string");
      const repositories = known.length ? { repositories: Object.fromEntries(known) } : {};
      const more = { ...(after.length ? { after } : {}), ...(places.length ? { places } : {}), ...repositories };
      // A claim that was not finished belongs to a commander that is gone.
      const locks = locksIn(each.locks).filter(({ claiming }) => !claiming);
      const waits = state === "open" ? waitingIn(each.waits) : undefined;
      if (state === "open" || state === "parked") return [{ id, goal, state, since, ...more, ...(locks.length ? { locks } : {}), ...(waits ? { waits } : {}) }];
      if (state === "done" || state === "dropped" || state === "landed") return [{ id, goal, state, since, ended: typeof each.ended === "number" ? each.ended : since, ...more }];
      return [];
    });
    const bases = (Array.isArray(raw?.bases) ? raw.bases : []).filter((each) => typeof each?.data === "string" && typeof each.branch === "string");
    if (existsSync(this.#file) && (!Array.isArray(raw?.threads) || threads.length < raw.threads.length)) {
      this.#lost = `${this.#file}.broken`;
      try {
        copyFileSync(this.#file, this.#lost);
      } catch {
        // The file itself is all there is then.
        this.#lost = this.#file;
      }
    }
    const last = Number.isSafeInteger(raw?.last) ? raw!.last! : this.#lastUsed();
    const over = oversIn(raw?.over).filter(({ claiming }) => !claiming);
    return { last: Math.max(0, last, ...threads.map(({ id }) => numberOf(id))), threads, ...(bases.length ? { bases } : {}), ...(over.length ? { over } : {}) };
  }

  /** Finds the highest number in the instructions of the agents. Only they know the ids once the file is lost. */
  #lastUsed(): number {
    const used = TaskFolder.all(this.#place).flatMap((folder) => folder.orders().map(({ thread }) => numberOf(thread)));
    return Math.max(0, ...used);
  }

  /** Writes the file and remembers what it holds. */
  #save(state: StoredThreads): void {
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    const { over, ...rest } = state;
    const next = { ...rest, commander: this.#commander, ...(over?.length ? { over } : {}) };
    replaceFile(this.#file, next);
    this.#state = next;
  }
}
