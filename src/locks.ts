// What only one agent or one thread of this computer may use at a time, such as a simulator, a release or a server for tests. Plain code,
// no model.
//
// There is no list of holders. A lock is derived from the files of all commanders. That of an agent is held while the agent works, so
// nothing has to be given back after a crash. That of a thread stands in `threads.json` and is held while it is open or parked. Whoever wants one writes that down first and looks at the others once more afterwards.
// Two that want the same at the same moment both write before they look, so at least one of them sees the other.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { Env } from "./backend.ts";
import { processRuns } from "./processes.ts";
import { type Note, type Order, type Task, TaskFolder, lastInstruction, nextOrder, owesReport, sinceOpened, waits } from "./tasks.ts";
import { oneLine } from "./world.ts";

/** What the name of a device begins with. */
const DEVICE = "device:";

/** The lock of a release (version, tag) of a repository. With `:` and a path behind it, it is that of a submodule. */
const RELEASE = "release";

/** Says in place of a name that nothing is locked. */
export const NO_LOCK = "none";

/** What a name of the project looks like. */
const NAME = /^[a-z0-9-]{1,40}$/;

/** Names that mean something else in a call. */
const RESERVED = new Set(["device", RELEASE, NO_LOCK]);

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

/** The folder below the usual state folder with the names of locks, by project. */
const PROJECTS = "projects";

/** The file in which a commander keeps its threads, next to its tasks. */
export const THREADS_FILE = "threads.json";

/** Says that something is held by somebody else. */
export class Taken extends Error {}

/** A process, and a time at which it ran. */
export interface Mark {
  /** Its id. */
  pid: number;
  /** The time in milliseconds, which tells it from a later process with the same id. */
  at: number;
}

/** A lock of a thread, in `threads.json`. */
export interface ThreadLock {
  /** The full name. */
  lock: string;
  /** Since when, in milliseconds. With it this claim is told from a later one of the same thread. */
  at: number;
  /** Set until it is known that nobody else claimed it at the same moment. It counts only while that process runs. */
  claiming?: Mark;
}

/** What a waiting thread can be told. */
const TOLD = ["left", "stalled", "circle"] as const;

/**
 * What a waiting thread was told already: that whoever has the lock left it behind, that an open thread has it which comes after a parked one,
 * or that threads wait for each other.
 */
export type Told = (typeof TOLD)[number];

/** What a thread waits for, after it was refused. */
export interface Waiting {
  /** The full names of the locks. */
  locks: string[];
  /** Since when, in milliseconds. */
  since: number;
  /** What holds about it now and was said. Whoever was told something has to act and does not only wait. */
  told?: Told[];
}

/** A lock that a thread took over from another one. It makes that claim void for everybody, so nobody writes into files of others. */
export interface Over {
  /** The folder of the space that had it. */
  place: string;
  /** The thread that had it. */
  thread: string;
  /** The full name of the lock. */
  lock: string;
  /** Since when it had it, see {@link ThreadLock.at}. */
  at: number;
  /** The thread that has it now. */
  by: string;
  /** As in {@link ThreadLock}. */
  claiming?: Mark;
}

/** Who holds a lock. */
export interface Holder {
  /** The full name of the lock. */
  lock: string;
  /** The id of its task, or of its thread. */
  task: string;
  /** The name of its task, or the goal of its thread. */
  title: string;
  /** The name of its space, or a text that says that it is another one; missing when it is the own space. */
  space?: string;
  /**
   * Set when a thread holds it: its claim, and `left` when nobody goes on with that thread now, so that the user can let it be taken over.
   * `behind` is the parked thread that an open one comes after: it may not write until somebody sees to that, but it is not left behind.
   */
  claim?: { place: string; at: number; left?: "parked" | "closed"; behind?: string };
}

/** From where somebody looks at the locks. */
export interface Looker {
  /** The environment, which tells the home folder. */
  env: Env;
  /** The folder with the tasks of the own space. */
  place: string;
  /** The path of the own task, whose locks are not in the way. */
  self?: string;
  /** The thread of the own space for which this is. What it holds itself is not in the way. */
  thread?: string | undefined;
  /** Whether the thread itself wants the lock, so that its agents are not in the way either. */
  whole?: boolean;
}

/** Shortens a text to a name for a file or a lock. */
const hash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * Makes the full name of the lock of a device.
 *
 * @param id - the id of the device, as a call names it
 * @returns the name, the same for a simulator in small and in capital letters
 */
// TEST:locks.test.ts[names]
export const deviceLock = (id: string): string => DEVICE + (UUID.test(id) ? id.toUpperCase() : id);

/**
 * Reads the names of the locks in a call.
 *
 * @param names - what stands in the call
 * @returns the names, each once: `device:` with an id, `release`, `release:` with the path of a submodule, or a name of the project
 * @throws Error when one cannot be a lock
 */
// TEST:locks.test.ts[names]
export function readLocks(names: unknown): string[] {
  if (names === undefined || names === null) return [];
  if (!Array.isArray(names)) throw new Error('locks is a list, for example ["device:emulator-5554"].');
  const found = names.flatMap((name) => {
    // Models fill in what they leave out with an empty text.
    if (name === "" || name === NO_LOCK) return [];
    const text = typeof name === "string" ? name : "";
    const id = text.startsWith(DEVICE) ? text.slice(DEVICE.length) : "";
    if (/^\S{1,200}$/.test(id) && !NO_DEVICE.has(id.toLowerCase())) return deviceLock(id);
    if (text === RELEASE || isNamed(text)) return text;
    const path = text.replace(/\/+$/, "");
    if (/^release:\P{C}{1,500}$/u.test(path)) return path;
    throw new Error(
      `${JSON.stringify(name)?.slice(0, 80)} is no lock. A lock is "device:" and the id of one device (not its name, "booted" or "all"), "${RELEASE}", ` +
        `"${RELEASE}:" and the path of a submodule, or a name of the project from small letters, digits and "-", at most 40.`,
    );
  });
  return [...new Set(found)];
}

/**
 * Tells whether a name is one that a project gives, which has to be known before it is used.
 *
 * @param name - the name in a call
 */
export const isNamed = (name: string): boolean => NAME.test(name) && !RESERVED.has(name);

/**
 * Tells of which repository a lock is the release.
 *
 * @param name - the name in a call
 * @returns the path of a submodule; empty for the repository where the work is, and nothing when the lock is no release
 */
export const releaseOf = (name: string): string | undefined =>
  name === RELEASE ? "" : name.startsWith(`${RELEASE}:`) ? name.slice(RELEASE.length + 1) : undefined;

/**
 * Makes the full name of the lock of a release. Each repository has its own, which all of its checkouts share.
 *
 * @param data - the folder with the git data that they share
 * @returns the name
 */
// TEST:locks.test.ts[projects]
export const releaseLock = (data: string): string => `${RELEASE}:${hash(real(data))}`;

/**
 * Makes the full name of a lock of a project.
 *
 * @param project - the project, see {@link projectOf}
 * @param name - the name in the call
 * @returns the full name
 */
export const projectLock = (project: string, name: string): string => `${project}:${name}`;

/**
 * Finds the project that a repository belongs to: the outermost one, so that commanders in it, in its submodules and in worktrees of them
 * share the names of locks.
 *
 * @param data - the folder with the git data that all checkouts of the repository share, or the folder itself without git
 * @returns the key of the project. A submodule with its git data beside its files is a project of its own
 */
// TEST:locks.test.ts[projects]
export const projectOf = (data: string): string => hash(real(/^(.*?\/\.git)\/modules\//.exec(data)?.[1] ?? data));

/**
 * What the releases are called in the calls of one commander, by their full names. It depends on its folder: the same lock is `release` for a
 * commander in a submodule and `release:lib` for one in the project around it. So it is worked out for who reads and never written down.
 */
export type ReleaseNames = ReadonlyMap<string, string>;

/**
 * Works out what the releases are called for a commander.
 *
 * @param data - the folder with the git data of its own repository; missing without git
 * @param inside - the submodules of its folder, each with its path and its git data
 * @returns the names
 */
// TEST:thread-locks.test.ts[release of a submodule]
export const releaseNames = (data: string | undefined, inside: { path: string; data: string }[]): ReleaseNames =>
  new Map([...inside.map((each): [string, string] => [releaseLock(each.data), `${RELEASE}:${each.path}`]), ...(data ? [[releaseLock(data), RELEASE] as [string, string]] : [])]);

/** Writes a full name as a call has it. A release that has no name there is not called by that of another one. */
const shown = (lock: string, names?: ReleaseNames): string =>
  lock.startsWith(DEVICE) ? lock : lock.startsWith(`${RELEASE}:`) ? (names?.get(lock) ?? "a release") : lock.slice(lock.indexOf(":") + 1);

/**
 * Writes locks for a text.
 *
 * @param locks - the full names
 * @param names - what the releases are called for who reads it
 * @returns the names as a call has them
 */
export const showLocks = (locks: string[], names?: ReleaseNames): string => locks.map((lock) => shown(lock, names)).join(", ");

/** A name for a lock that a project uses. */
export interface KnownLock {
  /** The name. */
  name: string;
  /** What it protects; missing when that cannot be read. */
  protects?: string;
}

/** The folder with the names of a project. It is the same for all state folders. */
const namesOf = (env: Env, project: string): string => join(usualState(env), PROJECTS, project, "locks");

/**
 * Lists the names of locks that a project uses.
 *
 * @param env - the environment
 * @param project - the project, see {@link projectOf}
 * @returns the names in the order of the alphabet
 */
// TEST:locks.test.ts[same name]
export function knownLocks(env: Env, project: string): KnownLock[] {
  const place = namesOf(env, project);
  let files: string[] = [];
  try {
    files = readdirSync(place).sort();
  } catch {
    // Nobody named one yet.
  }
  return files.flatMap((file) => {
    const name = file.replace(/\.json$/, "");
    if (name === file || !isNamed(name)) return [];
    try {
      const { protects } = JSON.parse(readFileSync(join(place, file), "utf8"));
      return [{ name, ...(typeof protects === "string" ? { protects: oneLine(protects) } : {}) }];
    } catch {
      // Somebody is writing it, or died while doing so. The name counts all the same.
      return [{ name }];
    }
  });
}

/**
 * Adds a name to those of a project. One that is there already stays as it is, also when two commanders add it at the same moment.
 *
 * @param env - the environment
 * @param project - the project, see {@link projectOf}
 * @param name - the name
 * @param protects - what it protects, for other commanders
 * @param by - who adds it: the key of the space
 */
// TEST:locks.test.ts[same name]
export function addLock(env: Env, project: string, name: string, protects: string, by: string): void {
  const place = namesOf(env, project);
  mkdirSync(place, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(join(place, `${name}.json`), JSON.stringify({ protects, by, at: Date.now() }), { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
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
  const file = join(usual, ROOTS, `${hash(path)}.json`);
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
      return readdirSync(state, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() && entry.name !== ROOTS && entry.name !== PROJECTS ? [join(state, entry.name)] : []));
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

/** Tells whether a claim counts: it does not when the process that was still making it is gone. */
const counts = ({ claiming }: { claiming?: Mark }): boolean => claiming === undefined || processRuns(claiming.pid, claiming.at);

/** Reads a mark, or nothing when it is none. */
const markIn = (value: any): Mark | undefined => (typeof value?.pid === "number" && typeof value.at === "number" ? { pid: value.pid, at: value.at } : undefined);

/** Keeps the texts of a list. */
const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((each) => typeof each === "string") : []);

/**
 * Reads the locks of a thread from a file.
 *
 * @param value - what stands there
 * @returns the locks that can be read
 */
export const locksIn = (value: unknown): ThreadLock[] =>
  (Array.isArray(value) ? value : []).flatMap((each): ThreadLock[] => {
    const claiming = markIn(each?.claiming);
    return typeof each?.lock === "string" && typeof each.at === "number" ? [{ lock: each.lock, at: each.at, ...(claiming ? { claiming } : {}) }] : [];
  });

/**
 * Reads from a file what a thread waits for.
 *
 * @param value - what stands there
 * @returns it, or nothing when the thread waits for no lock
 */
export function waitingIn(value: any): Waiting | undefined {
  const locks = texts(value?.locks);
  if (!locks.length || typeof value.since !== "number") return undefined;
  const told = TOLD.filter((each) => texts(value.told).includes(each));
  return { locks, since: value.since, ...(told.length ? { told } : {}) };
}

/**
 * Reads from a file which locks were taken over.
 *
 * @param value - what stands there
 * @returns those that can be read
 */
export const oversIn = (value: unknown): Over[] =>
  (Array.isArray(value) ? value : []).flatMap((each): Over[] => {
    if (typeof each?.at !== "number" || texts([each.place, each.thread, each.lock, each.by]).length < 4) return [];
    const claiming = markIn(each.claiming);
    return [{ place: each.place, thread: each.thread, lock: each.lock, at: each.at, by: each.by, ...(claiming ? { claiming } : {}) }];
  });

/** A thread that is not over, as commanders of all spaces read it. */
interface SeenThread {
  /** Its id. */
  id: string;
  /** Its goal. */
  goal: string;
  /** Whether nobody goes on with it now. */
  parked: boolean;
  /** Its locks. */
  locks: ThreadLock[];
  /** The threads that have to be over before it writes. */
  after: string[];
  /** What it waits for. */
  waiting?: Waiting;
}

/** What the file with the threads of a space says about locks. */
interface Ledger {
  /** The folder of the space, in its real form. */
  place: string;
  /** Its threads that are not over. */
  threads: SeenThread[];
  /** What they took over. */
  over: Over[];
  /** The process of the commander that wrote it last. */
  commander?: Mark;
}

/** Reads the file with the threads of a space; nothing when there is none or it cannot be read. */
function ledgerIn(place: string): Ledger | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(place, THREADS_FILE), "utf8"));
    const threads = (Array.isArray(raw.threads) ? raw.threads : []).flatMap((each: any): SeenThread[] => {
      if (typeof each?.id !== "string" || (each.state !== "open" && each.state !== "parked")) return [];
      const waiting = waitingIn(each.waits);
      const goal = typeof each.goal === "string" ? each.goal : "";
      return [{ id: each.id, goal, parked: each.state === "parked", locks: locksIn(each.locks), after: texts(each.after), ...(waiting ? { waiting } : {}) }];
    });
    const commander = markIn(raw.commander);
    return { place, threads, over: oversIn(raw.over), ...(commander ? { commander } : {}) };
  } catch {
    return undefined;
  }
}

/** Reads the threads of all spaces of this computer. */
const ledgersOf = (env: Env, place: string): Ledger[] => spacePlaces(env, place).flatMap((each) => ledgerIn(each) ?? []);

/** Lists the locks of the threads of a space that count. One that was taken over does not; while that is only being claimed it still does. */
const heldIn = (all: Ledger[], { place, threads }: Ledger): { by: SeenThread; held: ThreadLock }[] =>
  threads.flatMap((by) =>
    by.locks.flatMap((held) => {
      const taken = all.some(({ over }) => over.some((each) => !each.claiming && each.place === place && each.thread === by.id && each.lock === held.lock && each.at === held.at));
      return counts(held) && !taken ? [{ by, held }] : [];
    }),
  );

/** Finds the thread of the last instruction of a task. */
const threadOf = (folder: TaskFolder): string | undefined => folder.orders().findLast((order) => order.kind === "instruction")?.thread;

/** Tells whether an agent of a thread works, or is about to. One that cannot be read counts, because nobody knows. */
const worksFor = (place: string, thread: string): boolean =>
  TaskFolder.all(place).some((folder) => {
    try {
      const task = folder.task();
      const notes = folder.notes();
      if (threadOf(folder) !== thread || isGone(folder, task, notes)) return false;
      const last = (kind: Note["kind"]) => notes.findLastIndex((note) => note.kind === kind);
      return claimRuns(task) || onInstruction(notes, folder.orders()) || last("busy") > last("rest");
    } catch {
      return true;
    }
  });

/** Says why nobody goes on with a thread: it is parked or its commander is closed, and none of its agents works. */
function leftAs({ place, commander }: Ledger, { id, parked }: SeenThread): "parked" | "closed" | undefined {
  const left = parked ? "parked" : commander && processRuns(commander.pid, commander.at) ? undefined : "closed";
  return left && !worksFor(place, id) ? left : undefined;
}

/** Finds the parked thread that an open one comes after, directly or through others, while none of its agents works. */
function behindOf({ place, threads }: Ledger, thread: SeenThread): string | undefined {
  const before = [...thread.after];
  // The list grows while it is gone through; a thread is added once.
  for (const id of before) {
    const found = threads.find((each) => each.id === id);
    if (found?.parked) return worksFor(place, thread.id) ? undefined : id;
    before.push(...(found?.after ?? []).filter((each) => !before.includes(each)));
  }
  return undefined;
}

/**
 * Finds everybody who holds one of some locks, among the agents and the threads of all commanders of this computer.
 *
 * @param locks - the full names
 * @param looker - who looks
 * @returns the holders. A task that cannot be read is left out: a broken file of somebody else must not stop this one
 */
// TEST:locks.test.ts
export function holdersOf(locks: string[], { env, place, self, thread, whole }: Looker): Holder[] {
  if (!locks.length) return [];
  const own = real(place);
  const mine = self && join(real(dirname(self)), basename(self));
  const spaceOf = (each: string) => (each === own ? {} : { space: spaceName(each) ?? "another space" });
  const agents = spacePlaces(env, place).flatMap((each) =>
    TaskFolder.all(each).flatMap((folder): Holder[] => {
      if (folder.path === mine) return [];
      try {
        const held = heldBy(folder);
        const found = locks.filter((lock) => held.includes(lock));
        if (!found.length || (whole && thread !== undefined && each === own && threadOf(folder) === thread)) return [];
        const { id, title } = folder.task();
        return found.map((lock) => ({ lock, task: id, title, ...spaceOf(each) }));
      } catch {
        return [];
      }
    }),
  );
  // A thread never holds a device, and an agent looks for one before each step on it.
  if (locks.every((lock) => lock.startsWith(DEVICE))) return agents;
  const all = ledgersOf(env, place);
  const threads = all.flatMap((ledger) =>
    heldIn(all, ledger).flatMap(({ by, held: { lock, at, claiming } }): Holder[] => {
      if (!locks.includes(lock) || (ledger.place === own && by.id === thread)) return [];
      const left = claiming ? undefined : leftAs(ledger, by);
      const behind = left || by.parked ? undefined : behindOf(ledger, by);
      return [{ lock, task: by.id, title: by.goal, ...spaceOf(ledger.place), claim: { place: ledger.place, at, ...(left ? { left } : {}), ...(behind ? { behind } : {}) } }];
    }),
  );
  return [...agents, ...threads];
}

/**
 * Finds which of some locks whoever wants them has already through an agent: the agent itself, or with `whole` any agent of the thread.
 * It reads the own space alone, so what another commander takes at the same moment never passes for one's own.
 *
 * @param locks - the full names
 * @param looker - who wants them
 * @returns those of the locks that are its own
 */
// TEST:locks.test.ts[its own]
export function ownLocks(locks: string[], { place, self, thread, whole }: Looker): string[] {
  const mine = self && join(real(dirname(self)), basename(self));
  const own = TaskFolder.all(real(place)).flatMap((folder) => {
    try {
      return folder.path === mine || (whole && thread !== undefined && threadOf(folder) === thread) ? heldBy(folder) : [];
    } catch {
      return [];
    }
  });
  return locks.filter((lock) => own.includes(lock));
}

/**
 * Finds who holds one of some locks.
 *
 * @param locks - the full names
 * @param looker - who looks
 * @returns the first one found, or nothing when all of them are free
 */
// TEST:locks.test.ts
export const holderOf = (locks: string[], looker: Looker): Holder | undefined => holdersOf(locks, looker)[0];

/** Names the space of somebody behind the name; empty for the own one. */
const whose = (space: string | undefined): string => (space === undefined ? "" : ` of another commander (space ${JSON.stringify(oneLine(space))})`);

/** Names a thread of any space, as seen from the space `own`. */
const nameIn = (own: string, { place }: Ledger, id: string): string => `${id}${whose(place === own ? undefined : (spaceName(place) ?? "another space"))}`;

/**
 * Names the other threads that wait for one of some locks. There is no queue: whoever asks first once it is free gets it.
 *
 * @param locks - the full names
 * @param looker - who looks; its thread is left out
 * @returns the threads, those of other spaces with these
 */
// TEST:locks.test.ts[circle]
export function waitersFor(locks: string[], { env, place, thread }: Looker): string[] {
  const own = real(place);
  return ledgersOf(env, place).flatMap((ledger) =>
    ledger.threads
      .filter(({ id, waiting }) => waiting?.locks.some((lock) => locks.includes(lock)) && !(ledger.place === own && id === thread))
      .map(({ id }) => nameIn(own, ledger, id)),
  );
}

/** One step from a thread to one that it waits for. */
interface Step {
  /** The space of the other thread. */
  ledger: Ledger;
  /** The other thread. */
  thread: SeenThread;
  /** The locks of it that are waited for, by their full names; none when it is waited for because of the order alone. */
  locks: string[];
  /** When it got the last one of them, in milliseconds. */
  at: number;
}

/**
 * Finds out whether a thread waits for a lock that comes free only when the thread itself goes on. Agents are never part of that: they come
 * to rest without waiting for anybody. The order of threads (`after`) counts as well.
 *
 * @param looker - the own space and the thread
 * @param names - what the releases are called for who reads it
 * @returns the way around the circle, and which thread should give way with which locks: of those whose locks are waited for in it the one
 *   that got them last, so that all commanders in it are told the same. Nothing when there is no circle
 */
// TEST:locks.test.ts[circle, circle with after]
export function circleOf({ env, place, thread }: Looker, names?: ReleaseNames): { way: string; gives: string; locks: string } | undefined {
  const own = real(place);
  const all = ledgersOf(env, place);
  const ledger = all.find((each) => each.place === own);
  const start = ledger?.threads.find(({ id }) => id === thread);
  if (!ledger || !start) return undefined;
  const claims = all.flatMap((each) => heldIn(all, each).map(({ by, held }) => ({ ledger: each, thread: by, held })));
  /** Finds the threads that one waits for, each once with all of its locks that are wanted. */
  const next = (from: Pick<Step, "ledger" | "thread">): Step[] => {
    const wanted = claims.filter((claim) => claim.thread !== from.thread && from.thread.waiting?.locks.includes(claim.held.lock));
    return [
      ...[...new Set(wanted.map((claim) => claim.thread))].map((holder) => {
        const its = wanted.filter((claim) => claim.thread === holder);
        return { ledger: its[0]!.ledger, thread: holder, locks: its.map(({ held }) => held.lock), at: Math.max(...its.map(({ held }) => held.at)) };
      }),
      ...from.ledger.threads.filter(({ id }) => from.thread.after.includes(id)).map((other) => ({ ledger: from.ledger, thread: other, locks: [], at: 0 })),
    ];
  };
  const seen = new Set<SeenThread>();
  const search = (from: Pick<Step, "ledger" | "thread">, way: Step[]): Step[] | undefined => {
    for (const step of next(from)) {
      if (step.thread === start) return [...way, step];
      if (seen.has(step.thread)) continue;
      seen.add(step.thread);
      const found = search(step, [...way, step]);
      if (found) return found;
    }
    return undefined;
  };
  const steps = search({ ledger, thread: start }, []);
  if (!steps) return undefined;
  // Only who has something that is waited for can open the circle. Two that got it at the same moment are told apart by their place, or each
  // side would name another one.
  const keyOf = (step: Step) => `${step.ledger.place}/${step.thread.id}`;
  const last = steps.filter(({ locks }) => locks.length).sort((a, b) => b.at - a.at || (keyOf(a) < keyOf(b) ? -1 : 1))[0];
  if (!last) return undefined;
  const why = ({ locks }: Step) => (locks.length ? `waits for ${showLocks(locks, names)} of` : "comes after");
  const way = steps.map((step, at) => `${at ? ", which" : start.id} ${why(step)} ${nameIn(own, step.ledger, step.thread.id)}`).join("");
  return { way, gives: nameIn(own, last.ledger, last.thread.id), locks: showLocks(last.locks, names) };
}

/**
 * Lists what threads took over from those of a space, or are about to.
 *
 * @param env - the environment
 * @param place - the folder of the space
 * @returns the entries, each with the name of the space that has the lock now when it is another one; `claiming` is set while that is not
 *   decided yet
 */
// TEST:thread-locks.test.ts[taking over]
export function takenFrom(env: Env, place: string): (Over & { space?: string })[] {
  const own = real(place);
  return ledgersOf(env, place).flatMap((ledger) =>
    ledger.over
      .filter((each) => each.place === own && counts(each))
      .map((each) => ({ ...each, ...(ledger.place === own ? {} : { space: spaceName(ledger.place) ?? "another space" }) })),
  );
}

/**
 * Tells whether the claim that a lock was taken over from is still written down. Until it is gone the entry about it has to stay.
 *
 * @param over - the entry
 * @returns false only when the claim is certainly gone
 */
// TEST:thread-locks.test.ts[taking over]
export function stillClaimed({ place, thread, lock, at }: Over): boolean {
  if (!existsSync(join(place, THREADS_FILE))) return false;
  const ledger = ledgerIn(place);
  return !ledger || ledger.threads.some((each) => each.id === thread && each.locks.some((held) => held.lock === lock && held.at === at));
}

/**
 * Says who holds a lock, for a model.
 *
 * @param holder - the holder
 * @param names - what the releases are called for who reads it
 * @returns one sentence
 */
export function describeHolder({ lock, task, title, space, claim }: Holder, names?: ReleaseNames): string {
  const who = `${task} (${JSON.stringify(oneLine(title))})${whose(space)}`;
  if (!claim) return `${shown(lock, names)} is in use by ${who} until that agent comes to rest.`;
  const how = claim.left === "parked" ? ", which is parked" : claim.left ? ", whose commander is closed" : ` until that thread gives it back or is over${claim.behind ? `; it comes after ${claim.behind}, which is parked` : ""}`;
  return `${shown(lock, names)} is held by thread ${who}${how}.`;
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
