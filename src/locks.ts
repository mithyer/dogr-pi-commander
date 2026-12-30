// What only one agent of this computer may use at a time, such as a simulator. Plain code, no model.
//
// There is no list of holders. A lock is derived from the files of the agents of all commanders: it is held while its agent works, so
// nothing has to be given back after a crash. Whoever wants one writes that down first and looks at the others once more afterwards.
// Two that want the same at the same moment both write before they look, so at least one of them sees the other.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { Env } from "./backend.ts";
import { processRuns } from "./processes.ts";
import { type Note, type Order, type Task, TaskFolder, lastInstruction, nextOrder, owesReport, sinceOpened, waits } from "./tasks.ts";
import { oneLine } from "./world.ts";

/** What the name of a device begins with. */
const DEVICE = "device:";

/** The id of a simulator, which programs write in small and in capital letters. */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Words in the place of an id that name no single device. */
const NO_DEVICE = new Set(["booted", "all", "any"]);

/** How often a claim is tried when others claim the same at the same moment. */
const TRIES = 3;

/** How long one waits before it tries again, in milliseconds: at least the first, at most both together. Random, so that two do not meet again. */
const [PAUSE, PAUSE_MORE] = [50, 150];

/** How long an agent that is started or opened again may give no sign before it counts as gone, when nothing tells who started it. */
export const COMING_UP = 60_000;

/** The folder below the usual state folder in which the other state folders are listed. */
const ROOTS = "roots";

/** Says that something is held by somebody else. */
export class Taken extends Error {}

/** Who holds a lock. */
export interface Holder {
  /** The full name of the lock. */
  lock: string;
  /** The id of its task. */
  task: string;
  /** The name of its task. */
  title: string;
  /** The name of its space, or a text that says that it is another one; missing when it is the own space. */
  space?: string;
}

/** From where somebody looks at the locks. */
export interface Looker {
  /** The environment, which tells the home folder. */
  env: Env;
  /** The folder with the tasks of the own space. */
  place: string;
  /** The path of the own task, whose locks are not in the way. */
  self?: string;
}

/**
 * Makes the full name of the lock of a device.
 *
 * @param id - the id of the device, as a call names it
 * @returns the name, the same for a simulator in small and in capital letters
 */
// TEST:locks.test.ts[names]
export const deviceLock = (id: string): string => DEVICE + (UUID.test(id) ? id.toUpperCase() : id);

/**
 * Reads the locks that the commander declares for an instruction.
 *
 * @param names - what stands in the call
 * @returns the full names, each once
 * @throws Error when one is no device with an id
 */
// TEST:locks.test.ts[names]
export function readLocks(names: unknown): string[] {
  if (names === undefined || names === null) return [];
  if (!Array.isArray(names)) throw new Error('locks is a list, for example ["device:emulator-5554"].');
  const found = names.map((name) => {
    const id = typeof name === "string" && name.startsWith(DEVICE) ? name.slice(DEVICE.length) : "";
    if (/^\S{1,200}$/.test(id) && !NO_DEVICE.has(id.toLowerCase())) return deviceLock(id);
    throw new Error(`${JSON.stringify(name)?.slice(0, 80)} is no lock. Only devices can be locked: "device:" and the id of one device, not its name, "booted" or "all".`);
  });
  return [...new Set(found)];
}

/** Gives a path its real form, so that one folder has one name; a path that is not there stays as it is. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** The state folder that is used unless a variable names another one. */
const usualState = (env: Env): string => join(env.HOME || homedir(), ".local", "state", "dogr-pi-commander");

/**
 * Notes where the tasks of this commander lie, so that commanders with another state folder find them: a backend can set one for its
 * terminals. It has to be done before anything is claimed.
 *
 * @param env - the environment
 * @param place - the folder with the tasks of the own space
 */
// TEST:locks.test.ts[roots]
export function noteRoot(env: Env, place: string): void {
  const path = real(dirname(place));
  const usual = usualState(env);
  if (path === real(usual)) return;
  const file = join(usual, ROOTS, `${createHash("sha256").update(path).digest("hex").slice(0, 16)}.json`);
  if (rootIn(file) === path) return;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    // Several commanders can write the same entry at once. Each has a file of its own and all of them say the same, so any may be last.
    const mine = `${file}.${process.pid}`;
    writeFileSync(mine, JSON.stringify({ path }), { mode: 0o600 });
    renameSync(mine, file);
  } catch {
    // A home folder that cannot be written must not stop the work. Commanders that share the state folder see one another all the same.
  }
}

/** Reads an entry of the list of state folders; nothing when it cannot be read. */
function rootIn(file: string): string | undefined {
  try {
    const { path } = JSON.parse(readFileSync(file, "utf8"));
    return typeof path === "string" ? path : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Lists the folders with the tasks of every space on this computer, also of those with another state folder. The list is read anew each time.
 *
 * @param env - the environment
 * @param place - the folder with the tasks of the own space
 * @returns the folders in their real form, the own one among them when it is there
 */
// TEST:locks.test.ts[roots]
export function spacePlaces(env: Env, place: string): string[] {
  const usual = usualState(env);
  const list = join(usual, ROOTS);
  let entries: string[] = [];
  try {
    entries = readdirSync(list);
  } catch {
    // Nobody has another state folder.
  }
  const noted = entries.flatMap((name) => (name.endsWith(".json") ? (rootIn(join(list, name)) ?? []) : []));
  const states = new Set([dirname(place), usual, ...noted].map(real));
  return [...states].flatMap((state) => {
    try {
      return readdirSync(state, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() && entry.name !== ROOTS ? [join(state, entry.name)] : []));
    } catch {
      // It was a scratch folder that is gone by now, or nobody has worked there yet.
      return [];
    }
  });
}

/**
 * Reads the name of a space, which its commander wrote down.
 *
 * @param place - the folder with its tasks
 * @returns the name, or nothing when an older commander wrote none
 */
export function spaceName(place: string): string | undefined {
  try {
    return JSON.parse(readFileSync(join(place, "space.json"), "utf8")).name;
  } catch {
    return undefined;
  }
}

/**
 * Tells whether a commander is claiming something for a task right now: it is about to start its agent or to instruct it.
 *
 * @param task - the task
 * @returns whether the process that claims is still there
 */
// TEST:locks.test.ts[phantom, closed agent]
export const claimRuns = ({ claiming }: Pick<Task, "claiming">): boolean => claiming !== undefined && processRuns(claiming.pid, claiming.at);

/**
 * Tells whether the agent of a task is gone, from its files alone.
 *
 * @param folder - the files of the task
 * @param task - what the task is
 * @param notes - its notes
 * @returns whether it is gone. One for which a commander claims something is not, also when it was closed before.
 */
// TEST:locks.test.ts[phantom, booting, closed agent], crew.test.ts[reopen]
export function isGone(folder: TaskFolder, task: Task, notes: Note[]): boolean {
  if (claimRuns(task)) return false;
  if (folder.seen().gone) return true;
  // Whether it is there is told only by what was noted since it was last opened.
  const now = sinceOpened(notes);
  const at = now.findLastIndex((note) => note.kind === "started");
  if (now.findLastIndex((note) => note.kind === "ended") > at) return true;
  if (at >= 0) {
    const { pid, at: since } = now[at] as Extract<Note, { kind: "started" }>;
    return !processRuns(pid, since);
  }
  const reopened = notes.findLast((note) => note.kind === "reopened");
  // Notes without a start were written by hand or by a version that is long gone. They say nothing against the agent.
  if (!reopened && notes.length) return false;
  // Once the instruction is written a pi may be coming up, also when the commander that started it died since. The minute counts from the
  // instruction: before it the commander can have waited long, for a claim or for an agent that it closed.
  const waiting = folder.orders().slice(nextOrder(notes)).findLast((order) => order.kind === "instruction");
  // Without one, whoever claimed this died before it started a pi.
  if (task.claiming && !now.length && !waiting) return true;
  return Date.now() - Math.max(reopened?.at ?? task.since, waiting?.at ?? 0) > COMING_UP;
}

/**
 * Tells whether an agent works on an instruction of its commander, or is about to. A run that the user began is no such work.
 *
 * @param notes - its notes
 * @param orders - its orders
 * @returns whether it does
 */
export const onInstruction = (notes: Note[], orders: Order[]): boolean =>
  waits(notes, orders) || lastInstruction(notes, orders) > notes.findLastIndex((note) => note.kind === "rest");

/**
 * Tells whether the locks that were declared for a task count now: while its agent works on the instruction, and while the user lets it
 * go on with one that has no report yet.
 *
 * @param folder - the files of the task
 * @param task - what the task is
 * @returns whether they do, a claim that is not finished aside
 */
// TEST:locks.test.ts[declared]
export function locksCount(folder: TaskFolder, task: Task): boolean {
  const notes = folder.notes();
  const orders = folder.orders();
  if (isGone(folder, task, notes)) return false;
  const last = (kind: Note["kind"]) => notes.findLastIndex((note) => note.kind === kind);
  return onInstruction(notes, orders) || (last("busy") > last("rest") && owesReport(notes, orders));
}

/** Lists what the agent of a task holds: what was declared for its instruction and the devices that it uses. */
function heldBy(folder: TaskFolder): string[] {
  // Read first: a claim that is gone after this was followed by its order, which is read later.
  const task = folder.task();
  const declared = task.locks?.length && (claimRuns(task) || locksCount(folder, task)) ? task.locks : [];
  const using = folder.using();
  // The agent empties the file when it comes to rest, so what stands there counts for as long as its process runs.
  const used = using?.devices.length && processRuns(using.pid, using.at) ? using.devices.map(deviceLock) : [];
  return [...declared, ...used];
}

/**
 * Finds who holds one of some locks, among the agents of all commanders of this computer.
 *
 * @param locks - the full names
 * @param looker - who looks
 * @returns the first one found, or nothing when all of them are free. A task that cannot be read is left out: a broken file of
 *   somebody else must not stop this one
 */
// TEST:locks.test.ts
export function holderOf(locks: string[], { env, place, self }: Looker): Holder | undefined {
  if (!locks.length) return undefined;
  const own = real(place);
  const mine = self && join(real(dirname(self)), basename(self));
  for (const each of spacePlaces(env, place)) {
    for (const folder of TaskFolder.all(each)) {
      if (folder.path === mine) continue;
      try {
        const held = heldBy(folder);
        const lock = locks.find((name) => held.includes(name));
        if (!lock) continue;
        const { id, title } = folder.task();
        return { lock, task: id, title, ...(each === own ? {} : { space: spaceName(each) ?? "another space" }) };
      } catch {
        continue;
      }
    }
  }
  return undefined;
}

/**
 * Says who holds a lock, for a model.
 *
 * @param holder - the holder
 * @returns one sentence
 */
export function describeHolder({ lock, task, title, space }: Holder): string {
  const where = space === undefined ? "" : ` of another commander (space ${JSON.stringify(oneLine(space))})`;
  return `${lock} is in use by ${task} (${JSON.stringify(oneLine(title))})${where} until that agent comes to rest.`;
}

/** What somebody does to claim something. */
export interface Claim {
  /** Looks at everybody else, and says who is in the way. */
  look(): string | undefined | Promise<string | undefined>;
  /** Writes down what is claimed, so that everybody else sees it. */
  take(): void;
  /** Takes back what `take` wrote. */
  giveBack(): void;
}

/**
 * Claims something that others may claim at the same moment: looks, writes it down, and looks again. Never do two both get it. Two that
 * meet take their claims back and try again after a random time.
 *
 * @param steps - how to look, claim and take back
 * @throws Taken when somebody holds it, or others came in between each time; nothing is claimed then
 */
// TEST:locks.test.ts[two processes]
export async function claim({ look, take, giveBack }: Claim): Promise<void> {
  for (let left = TRIES; ; ) {
    const held = await look();
    if (held) throw new Taken(held);
    take();
    let met: string | undefined;
    try {
      met = await look();
    } catch (error) {
      giveBack();
      throw error;
    }
    if (!met) return;
    giveBack();
    if (--left === 0) throw new Taken(met);
    await wait(PAUSE + Math.random() * PAUSE_MORE);
  }
}

/** Said when a call comes too late, because the run it belonged to is over. */
const OVER = "The run that this call belongs to is over.";

/** The devices that one agent uses in its present run. Only its own extension writes them down. */
export class Devices {
  /** The files of its task. */
  readonly #folder: TaskFolder;
  /** From where it looks. */
  readonly #looker: Looker;
  /** The locks it holds because it used the devices. */
  #held: string[] = [];
  /** Grows when everything is given back, so that a call that still waits then takes nothing. */
  #round = 0;
  /** The end of the last change: calls that run at the same time change the list one after the other. */
  #last: Promise<unknown> = Promise.resolve();

  /**
   * @param folder - the files of the agent's task
   * @param env - the environment of the agent
   */
  constructor(folder: TaskFolder, env: Env) {
    this.#folder = folder;
    this.#looker = { env, place: dirname(folder.path), self: folder.path };
  }

  /**
   * Tells whether devices are free, without taking them.
   *
   * @param devices - the full names of their locks
   * @returns who has one of them, or nothing when the agent may use them all
   */
  // TEST:worker.test.ts[devices]
  trouble(devices: string[]): string | undefined {
    const holder = holderOf(this.#missing(devices), this.#looker);
    return holder && describeHolder(holder);
  }

  /**
   * Takes devices for the present run, all of them or none.
   *
   * @param devices - the full names of their locks
   * @param noted - whether they are only noted, because the user began this run: the user is refused nothing
   * @returns why the agent may not use them, or nothing when it may
   */
  // TEST:worker.test.ts[devices]
  take(devices: string[], noted = false): Promise<string | undefined> {
    const round = this.#round;
    const turn = this.#last.then(async () => {
      try {
        if (round !== this.#round) return OVER;
        if (noted) {
          this.#write([...new Set([...this.#held, ...devices])]);
          return undefined;
        }
        const missing = this.#missing(devices);
        if (!missing.length) return undefined;
        const before = this.#held;
        const say = () => {
          const holder = holderOf(missing, this.#looker);
          return holder && describeHolder(holder);
        };
        await claim({
          look: say,
          take: () => {
            if (round !== this.#round) throw new Taken(OVER);
            this.#write([...before, ...missing]);
          },
          giveBack: () => {
            if (round === this.#round) this.#write(before);
          },
        });
        return round === this.#round ? undefined : OVER;
      } catch (error) {
        // Also when a file cannot be written: what nobody else could see is not used.
        return (error as Error).message;
      }
    });
    this.#last = turn;
    return turn;
  }

  /** Gives all devices back. For the end of a run, and for a new session, which may find what an earlier process left. */
  // TEST:worker.test.ts[devices]
  release(): void {
    this.#round++;
    if (this.#held.length || this.#folder.using()?.devices.length) this.#write([]);
  }

  /**
   * Finds the locks among some that the agent does not hold yet. What was declared for it counts only while others see it as held: not
   * while its commander still claims it, and not once the agent is marked as gone although its process runs. Then the device has to be
   * taken like any other, which writes it down.
   */
  // TEST:locks.test.ts[marked gone]
  #missing(devices: string[]): string[] {
    const missing = devices.filter((each) => !this.#held.includes(each));
    if (!missing.length) return missing;
    const task = this.#folder.task();
    if (!task.locks?.length || task.claiming || !locksCount(this.#folder, task)) return missing;
    return missing.filter((each) => !task.locks!.includes(each));
  }

  /** Writes down what the agent holds from now on. */
  #write(held: string[]): void {
    const devices = held.map((lock) => lock.slice(DEVICE.length));
    this.#folder.use({ pid: process.pid, at: Date.now(), devices });
    this.#held = held;
  }
}
