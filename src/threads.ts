// The threads of one commander space: one record for each goal that can be finished by itself, so that several stand side by side. A
// thread is a line in a ledger. It is no process and starts nothing. Which thread an agent works for stands in its instructions
// (`Order.thread`), and wake-ups stay in `followup.json`.

import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import { type FollowUp, checkedLine, storedLine } from "./followup.ts";
import type { Role } from "./roles.ts";
import { TaskFolder, replaceFile, tasksPlace } from "./tasks.ts";

/** What the parameter `thread` says for a step that belongs to no thread. */
export const NONE = "none";

/** What the parameter `thread` of `goal_status` says to open a further thread. */
export const NEW = "new";

/** How long a thread that ended is kept, in milliseconds: 30 days, like the files of an agent that is gone. */
const KEEP = 30 * 24 * 60 * 60_000;

/** `open` is worked on, `parked` waits until somebody takes it up again, `done` and `dropped` are over. */
export type ThreadState = "open" | "parked" | "done" | "dropped";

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
}

/** What `threads.json` holds. */
interface StoredThreads {
  /** The highest number that an id ever had. */
  last: number;
  /** The threads, the oldest first. */
  threads: Thread[];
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

/** The threads of one space, kept in `threads.json` next to its tasks. Only the commander of the space writes it. */
// TEST:threads.test.ts, extension.test.ts[threads]
export class Threads {
  /** The path of `threads.json`. */
  readonly #file: string;
  /** The folder with the tasks of the space. */
  readonly #place: string;
  /** What the file holds. */
  #state: StoredThreads;
  /** Where a copy of the file is that could not be read whole, see `lost`. */
  #lost: string | undefined;

  /**
   * @param env - the environment, which tells where the state folder is
   * @param key - the key of the space, see `SpaceScope.key`
   */
  constructor(env: Env, key: string) {
    this.#place = tasksPlace(env, key);
    this.#file = join(this.#place, "threads.json");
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
  }

  /**
   * Opens a thread, takes up a parked one, or writes down what remains of one.
   *
   * @param goal - the goal and what remains, in one short line; it may be missing when a parked thread is taken up
   * @param named - `new`, or the id of the thread. Left out, it is the only open one, or a new one when none is open
   * @param now - the present time in milliseconds
   * @returns the thread
   * @throws Error when the goal is empty or too long, or when it is not clear which thread is meant or that one is over
   */
  // TEST:threads.test.ts[states]
  activate(goal: unknown, named?: string, now = Date.now()): Thread {
    const thread = named === NEW ? undefined : this.#meant(named);
    if (!thread) return this.#add(checkedLine(goal, "summary"), now);
    if (thread.ended) throw new Error(`${thread.id} is ${thread.state}. Open a new thread with thread "${NEW}".`);
    // A parked one keeps its goal when nothing new is said about it.
    const text = goal === undefined && thread.state === "parked" ? thread.goal : checkedLine(goal, "summary");
    return this.#change({ ...thread, goal: text, state: "open" });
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
  close(state: Exclude<ThreadState, "open">, named?: string, now = Date.now()): Thread | undefined {
    if (named === NEW) throw new Error(`thread "${NEW}" goes with state "active" only.`);
    const thread = this.#meant(named);
    if (!thread) return undefined;
    if (thread.ended) throw new Error(`${thread.id} is ${thread.state} already.`);
    return this.#change({ ...thread, state, ...(state === "parked" ? {} : { ended: now }) });
  }

  /**
   * Parks every open thread, because the conversation that worked on them is over or the user stopped everything.
   *
   * @returns the threads that were open
   */
  // TEST:threads.test.ts[states], extension.test.ts[threads: /new]
  parkAll(): Thread[] {
    const { open } = this;
    for (const thread of open) this.#change({ ...thread, state: "parked" });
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
  which({ named, role, checked, present, working }: Meant): string | undefined {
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
    if (named !== undefined) {
      const thread = this.#known(named);
      if (thread.state === "parked") throw new Error(`${named} is parked. Open it first: goal_status, state "active", thread "${named}".`);
      if (thread.ended) throw new Error(`${named} is ${thread.state}. ${this.#choice()}`);
      return named;
    }
    // A word to an agent at work becomes part of its run, which stays where it began.
    if (working && present) return present;
    if (open.some(({ id }) => id === present)) return present;
    if (open.length > 1) throw new Error(`${open.length} threads are open, so say which one this is for. ${this.#choice()}`);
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

  /** Opens a thread with the next id. */
  #add(goal: string, since: number): Thread {
    const last = this.#state.last + 1;
    const thread: Thread = { id: `t${last}`, goal, state: "open", since };
    this.#save({ last, threads: [...this.#state.threads, thread] });
    return thread;
  }

  /** Puts a thread in the place of the one with its id. */
  #change(thread: Thread): Thread {
    this.#save({ ...this.#state, threads: this.#state.threads.map((each) => (each.id === thread.id ? thread : each)) });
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
      if (state === "open" || state === "parked") return [{ id, goal, state, since }];
      if (state === "done" || state === "dropped") return [{ id, goal, state, since, ended: typeof each.ended === "number" ? each.ended : since }];
      return [];
    });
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
    return { last: Math.max(0, last, ...threads.map(({ id }) => numberOf(id))), threads };
  }

  /** Finds the highest number in the instructions of the agents. Only they know the ids once the file is lost. */
  #lastUsed(): number {
    const used = TaskFolder.all(this.#place).flatMap((folder) => folder.orders().map(({ thread }) => numberOf(thread)));
    return Math.max(0, ...used);
  }

  /** Writes the file and remembers what it holds. */
  #save(state: StoredThreads): void {
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    replaceFile(this.#file, state);
    this.#state = state;
  }
}
