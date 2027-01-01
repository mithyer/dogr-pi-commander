// The folder of a task: how the commander and one agent talk to each other. Every file has one writer, and the two logs only grow, so
// neither side needs a lock and a restarted commander finds everything again.
//
//   task.json     written by the commander: what the task is
//   orders.jsonl  written by the commander: what the agent shall do
//   notes.jsonl   written by the agent's worker extension: what happened; the commander adds one line when it opens a closed agent
//                 again, at a time when no agent is there to write
//   answers.jsonl written by the commander: whether a tool call that waits may run
//   seen.json     written by the commander: how many notes it already dealt with, and from where on its model may not have heard of them
//   using.json    written by the agent's worker extension: the devices it uses in its present run

import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import type { Choice, Role } from "./roles.ts";
import type { Held } from "./snapshot.ts";

/** The variable that tells the worker extension the folder of its task. */
export const TASK_VAR = "DOGR_COMMANDER_TASK";

/** What a task is. */
export interface Task {
  /** The id, `c1` for the first coder. */
  id: string;
  /** The role of the agent. */
  role: Role;
  /** A short name for people. */
  title: string;
  /** The folder the agent works in and may change. */
  folder: string;
  /** The folder of the commander, when the agent works in a submodule of it: the agent may read it, and changes nothing there. */
  around?: string;
  /** The models to try, the first one first; never empty. The worker extension goes to the next one when a model fails. */
  models: Choice[];
  /**
   * The models that the user had set for this work when `models` was made of them. When the user sets others, the agent gets those with its
   * next instruction. Missing when the user named a model for this one task, and in a task of a version before 0.9.32.
   */
  set?: Choice[];
  /** The model its pi was started with, once `models` is another list than the one it was started with. */
  began?: string;
  /** Set when its pi was started with the extension for the models of Antigravity. Without it, it cannot change to one of them. */
  bridge?: true;
  /** The only file a planner may write. It lies in the folder of the task, outside of the project. */
  plan?: string;
  /**
   * The file with the settings of the user, as the commander reads it. The terminal of an agent has not the environment of the commander, so
   * the agent could look in another place. Missing in a task of an older version.
   */
  settings?: string;
  /** The id of the task whose work this one checks. */
  checks?: string;
  /** Set when the agent has no tool to edit files: a debugger whose changes could not be checked. */
  readOnly?: boolean;
  /**
   * Set for a debugger that checks a plan. It has no tool to edit files. Whether it may run tests is decided with each instruction, see
   * `Order.holds`; without that it only reads, so it can work beside whoever changes the folder.
   */
  planCheck?: true;
  /** Set for a coder that was closed to make room for a check while its own change waited for a decision, so that it stays in sight. */
  madeRoom?: true;
  /**
   * Set for an agent that the user brought back and that had no instruction since: the next one tells it that it was closed, and with
   * `remade` that its folder was made again.
   */
  returned?: { remade?: true };
  /** Set for a debugger that checks what another debugger changed. */
  reviewer?: boolean;
  /** When the commander last said that what this coder had changed needs no check, in milliseconds. */
  skipped?: number;
  /** Every time that happened, the oldest first: each one is about the thread the coder was in then. Missing in older tasks. */
  skips?: number[];
  /** The changes of this debugger that the user let through unchecked, by their keys, see `Unchecked`. */
  accepted?: string[];
  /** The commit that was checked out when the task began, when the folder is in a git repository. */
  startCommit?: string;
  /** The terminal of the agent, once it was started. */
  terminal?: string;
  /** When the task was made, in milliseconds. */
  since: number;
  /** The full names of what this agent has to itself while it works on its last instruction, see locks.ts. */
  locks?: string[];
  /**
   * Set while the commander starts or instructs the agent: its process and when it began. Until then the locks and the folder count as
   * taken, also when the agent was closed before; they do not once that process is gone. `holds` is that of the instruction to come.
   */
  claiming?: { pid: number; at: number; holds?: true };
}

/** The devices that an agent uses. */
export interface Using {
  /** The process of its pi: when it is gone, nothing is used any more. */
  pid: number;
  /** When this was written, in milliseconds, to tell that process from a later one with the same id. */
  at: number;
  /** Their ids; empty while the agent rests. */
  devices: string[];
}

/** The thinking level that the pi of an agent really uses, as it tells it itself. */
export interface Level {
  /** The model it uses with that, as `provider/id`. */
  model: string;
  /** The level, such as `medium`; missing for a model that does not think. */
  level?: string;
  /** When this was written, in milliseconds: what is older than the last opening of the agent does not count. */
  at: number;
}

/** Something the commander wants from the agent. */
export interface Order {
  /** `instruction` starts or continues work, `stop` interrupts it, `end` closes the agent. */
  kind: "instruction" | "stop" | "end";
  /** The text of an instruction. */
  text?: string;
  /** What the instruction comes to in one sentence, for the user and in their language; missing in those from before version 0.9.34. */
  gist?: string;
  /** When an instruction was given, in milliseconds: a debugger that was asked after a coder's change counts as its check. */
  at?: number;
  /** The trees of a debugger's changes that this instruction asks a reviewer to check. */
  reviews?: string[];
  /** The models of the task from this instruction on, when the user set others than before. */
  models?: Choice[];
  /** The thread that an instruction belongs to, see `Threads`; missing when it belongs to none. */
  thread?: string;
  /**
   * Set for a debugger that checks a plan while nobody else needs the folder: until it comes to rest it has the folder like any debugger, so
   * it may run tests there. See `holdsFolder` in crew.ts.
   */
  holds?: true;
}

/** What calls of a plugin's tool have in common that can be allowed together: small steps with one tool on one device. */
export interface Repeat {
  /** The tool that does the step in the end, also when the gateway to MCP servers is called for it. */
  tool: string;
  /** The parameters that stay as they are, the device among them. Only places on the screen, typed text and the like may be others. */
  same: Record<string, unknown>;
}

/** A tool call that waits until somebody allows it. */
export interface Question {
  /** Its number within the task, from 1. */
  id: number;
  /** The tool. */
  tool: string;
  /** The command or the path, exactly as the model wrote it. It is data. */
  what: string;
  /** Why the guard does not let it run by itself. */
  reason: string;
  /** Set for a planner when the call changes files or may do so. */
  writes?: true;
  /** Set when further calls like this one can be allowed with it. */
  repeat?: Repeat;
  /** Set when the call only reads outside of the work folder: a yes counts for everything in these folders until the next instruction. */
  reads?: string[];
}

/** What the commander decided about a question. */
export interface Answer {
  /** The number of the question. */
  id: number;
  /** Whether this one call may run. */
  allow: boolean;
  /** Set when further calls like it may run as well, see {@link Repeat}. It counts until the next instruction or a word of the user. */
  further?: true;
  /** Why not, for the agent. */
  reason?: string;
}

/** What was kept before a tool call that throws something away. */
export interface Kept extends Held {
  /** The id of the call. */
  call: string;
  /** The command, as the model wrote it. It is data. */
  what: string;
  /** When, in milliseconds. */
  at: number;
}

/** What an agent hands over at the end of its work. All of it is a claim of the agent. */
export interface Report {
  /**
   * `done` and `failed` tell whether the agent could do its own work. `rejected` comes from a debugger only: it finished its check, and
   * the work it checked does not fit. `question` waits for an answer.
   */
  outcome: "done" | "rejected" | "failed" | "question";
  /** What was done, what does not fit, or why it failed. */
  summary: string;
  /** The same in one sentence, for the user and in their language; missing in reports from before version 0.9.34. */
  gist?: string;
  /** The question, when the outcome is one. */
  question?: string;
  /** The commits it made. */
  commits?: string[];
  /** The checks it ran. */
  checks?: { command: string; passed: boolean }[];
  /** The files somebody should read. */
  files?: string[];
}

/**
 * Tells whether a report says that something is not as it should be. A debugger that was started before version 0.9.21 says `failed` also
 * for work that does not fit, so whoever asks what follows from a check has to take both the same way.
 *
 * @param outcome - the outcome of the report, if there is one
 * @returns true for `failed` and `rejected`
 */
// TEST:warm.test.ts[coder, debugger], crew.test.ts[rounds]
export function isFailure(outcome?: Report["outcome"]): boolean {
  return outcome === "failed" || outcome === "rejected";
}

/**
 * Why an agent came to rest. `user` ends a run of the user's own; `unreported` ends one that the user began while an instruction of the
 * commander still had no report, so that the commander has to hear of it.
 */
export type Rest = "report" | "silent" | "stopped" | "error" | "user" | "unreported";

/** One line in the log of an agent. */
export type Note =
  /**
   * pi came up, or went to another conversation; `at` tells its process from a later one with the same id. `session` is the file of
   * the conversation when it is the agent's own, and not one of the user's that was opened in its pane.
   */
  | { kind: "started"; pid: number; at?: number; session?: string }
  /** The order with this number was taken; `dropped` when a later order cancelled it, so that the agent never read it. */
  | { kind: "took"; order: number; at: number; dropped?: true }
  /**
   * This model is used in place of the one before: that one failed, or with `back` the agent returned to a model it prefers. With `chosen`,
   * which comes with `back`, the user had set other models.
   */
  | { kind: "model"; model: string; after: string; back?: boolean; chosen?: true }
  /**
   * The files of the folder before a run on an instruction, as a git tree; without it git could not tell. A planner changes nothing by
   * itself, so for it this stands before a call that was allowed to change files, and the next one after that call. `commit` is the one that
   * was checked out then; older agents do not note it. `inside` is set for a debugger when files in a submodule are not committed, which
   * the tree does not show.
   */
  | { kind: "before"; tree?: string; commit?: string; inside?: true; at: number }
  /**
   * The same after it, with the files that differ and the lines added and removed; without them git could not tell. `merge` tells that the
   * run of a coder contained a merge, which may have brought some of the files; older agents do not note it.
   */
  | { kind: "after"; tree?: string; commit?: string; inside?: true; files?: string[]; lines?: [number, number]; merge?: true; at: number }
  /** A run began; the user began it by typing, or the commander by an order. */
  | { kind: "busy"; by: "commander" | "user" }
  /** The user typed into the agent's pane. */
  | { kind: "user" }
  /** A tool call was refused. */
  | { kind: "refused"; tool: string; reason: string }
  /**
   * A tool call ran that would have waited for the commander, because the user switched that on. `what` and `reason` are those of a
   * {@link Question}. An older commander leaves out this kind of note.
   */
  | { kind: "passed"; tool: string; what: string; reason: string; at: number }
  /** A tool call waits for the commander. */
  | { kind: "ask"; question: Question; at: number }
  /**
   * A question was decided; `nobody` when no answer came. The number is 0 when the user was asked in the agent's own pane. With `further`
   * the calls like it that follow are not asked about until the next instruction.
   */
  | { kind: "answered"; id: number; allow: boolean; by: "commander" | "user" | "nobody"; further?: true }
  | { kind: "report"; report: Report; at: number }
  /** The agent came to rest. `context` is the size of its conversation in tokens, when pi knows it. */
  | { kind: "rest"; why: Rest; error?: string; at?: number; context?: number }
  /** pi was closed. */
  | { kind: "ended" }
  /**
   * The commander opens the closed agent again. What came before says nothing about whether the agent is there, and the orders before
   * the number `orders` are void: an `end` that was never taken would close the new pi at once.
   */
  | { kind: "reopened"; orders: number; at: number };

/** How far the commander got with the notes of a task. */
export interface Seen {
  /** The number of notes it dealt with. */
  notes: number;
  /** Whether it already knows that the agent is gone. */
  gone: boolean;
  /** When it learned that, in milliseconds; missing in those from before version 0.9.59. */
  goneAt?: number;
  /** The number of the instruction for which it already heard that the agent takes long. */
  late?: number;
  /**
   * How far it had got before the oldest news that is not known to stand in its conversation. The next commander begins there again. Versions
   * before 0.9.53 leave it as it is and do not use it.
   */
  untold?: Omit<Seen, "untold">;
}

/**
 * Tells which order comes next for an agent.
 *
 * @param notes - its notes
 * @returns the number of the first order it did not take yet
 */
// TEST:crew.test.ts[news, reopen], worker.test.ts[stop and then an instruction]
export function nextOrder(notes: Note[]): number {
  return notes.reduce((next, note) => {
    if (note.kind === "reopened") return Math.max(next, note.orders);
    return note.kind === "took" ? Math.max(next, note.order + 1) : next;
  }, 0);
}

/**
 * Keeps the notes since the agent was last opened. Only they tell whether it is there.
 *
 * @param notes - its notes
 * @returns those after the last `reopened`, or all of them
 */
// TEST:crew.test.ts[reopen]
export function sinceOpened(notes: Note[]): Note[] {
  return notes.slice(notes.findLastIndex((note) => note.kind === "reopened") + 1);
}

/**
 * Finds where an agent took its last instruction. Orders that only interrupt or close it do not begin a new piece of work.
 *
 * @param notes - its notes
 * @param orders - its orders
 * @returns the position of that note, or -1 when it took none
 */
// TEST:crew.test.ts[user, report]
export function lastInstruction(notes: Note[], orders: Order[]): number {
  return notes.findLastIndex((note) => note.kind === "took" && orders[note.order]?.kind === "instruction");
}

/**
 * Tells whether an instruction was given that the agent did not take yet.
 *
 * @param notes - its notes
 * @param orders - its orders
 * @returns whether one waits
 */
export function waits(notes: Note[], orders: Order[]): boolean {
  return orders.slice(nextOrder(notes)).some((order) => order.kind === "instruction");
}

/**
 * Tells whether the agent still owes the commander a report on its last instruction. What the user types then may let that work go on.
 * In another conversation, which the user opened in the pane, nothing is owed: the instruction is not known there.
 *
 * @param notes - its notes
 * @param orders - its orders
 * @returns whether the last instruction it read has no report yet
 */
// TEST:tasks.test.ts[owes], worker.test.ts[goes on]
export function owesReport(notes: Note[], orders: Order[]): boolean {
  const took = notes.findLastIndex((note) => note.kind === "took" && !note.dropped && orders[note.order]?.kind === "instruction");
  if (took < 0 || notes.slice(took).some((note) => note.kind === "report")) return false;
  const conversation = (of: Note[]) => (of.findLast((note) => note.kind === "started") as Extract<Note, { kind: "started" }> | undefined)?.session;
  return conversation(notes) === conversation(notes.slice(0, took));
}

/**
 * Finds the tool calls of an agent that wait for an answer. There can be several: a tool that runs a script can call others at once.
 *
 * @param notes - its notes
 * @returns the questions, the oldest first; none when the agent came to rest or began anew since it asked
 */
// TEST:crew.test.ts[question, several questions]
export function openQuestions(notes: Note[]): Question[] {
  const now = notes.slice(notes.findLastIndex(({ kind }) => kind === "rest" || kind === "started" || kind === "reopened") + 1);
  const answered = new Set(now.flatMap((note) => (note.kind === "answered" ? [note.id] : [])));
  return now.flatMap((note) => (note.kind === "ask" && !answered.has(note.question.id) ? [note.question] : []));
}

/**
 * Reads a file of JSON that another process may have left broken.
 *
 * @param file - the path
 * @returns its value, or undefined when it is missing or cannot be read as JSON
 */
function readValue<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

/**
 * Tells where the tasks of a space are kept. That is outside of every project, so that they never end up in a commit.
 *
 * @param env - the environment
 * @param key - the key of the space, see `SpaceScope.key`
 * @returns the folder
 */
// TEST:tasks.test.ts[place]
export function tasksPlace(env: Env, key: string): string {
  const state = env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state");
  return join(state, "dogr-pi-commander", key);
}

/**
 * Reads a log. A line that is not finished yet is left for the next time, a broken one is skipped.
 *
 * @param file - the path of the log
 * @returns its entries
 */
// TEST:tasks.test.ts[log]
function readLog<T>(file: string): T[] {
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n").slice(0, -1);
  return lines.flatMap((line) => {
    try {
      return [JSON.parse(line) as T];
    } catch {
      return [];
    }
  });
}

/**
 * Replaces a file in one step, so that a reader never sees half of it. Only this user may read it.
 *
 * @param file - the path
 * @param value - what is written, as JSON
 */
export function replaceFile(file: string, value: object): void {
  writeFileSync(`${file}.new`, JSON.stringify(value), { mode: 0o600 });
  renameSync(`${file}.new`, file);
}

/**
 * Moves a file, also to another disk. A copy gets its name last, so that half of one never counts as the file.
 *
 * @param from - where it is
 * @param to - where it goes; nothing is there yet
 */
function moveFile(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    copyFileSync(from, `${to}.new`);
    renameSync(`${to}.new`, to);
    rmSync(from);
  }
}

/** The folder of one task. */
export class TaskFolder {
  /** Its path. */
  readonly path: string;

  /** @param path - the path of a folder that exists */
  constructor(path: string) {
    this.path = path;
  }

  /**
   * Makes the folder of a new task with the next free id.
   *
   * @param place - the folder with all tasks of the space
   * @param task - the task without its id
   * @returns the folder
   */
  // TEST:tasks.test.ts[create]
  static create(place: string, task: Omit<Task, "id">): TaskFolder {
    // Instructions and reports can hold what a project keeps to itself, so only this user may read them.
    mkdirSync(place, { recursive: true, mode: 0o700 });
    const letter = task.role[0]!;
    const used = readdirSync(place).map((name) => (name.startsWith(letter) ? Number(name.slice(1)) || 0 : 0));
    const id = `${letter}${Math.max(0, ...used) + 1}`;
    const folder = new TaskFolder(join(place, id));
    mkdirSync(folder.path, { mode: 0o700 });
    folder.save({ ...task, id });
    return folder;
  }

  /**
   * Finds the tasks of a space. A folder whose `task.json` cannot be read is left out, so that one broken file does not stop the work.
   *
   * @param place - the folder with all of them
   * @returns their folders, the oldest first
   */
  // TEST:tasks.test.ts[create], crew.test.ts[files]
  static all(place: string): TaskFolder[] {
    return TaskFolder.#among(place, () => true);
  }

  /**
   * Finds the tasks whose agent is not known to be gone. Of the others, which pile up for weeks, only `seen.json` is read.
   *
   * @param place - the folder with all tasks of the space
   * @returns their folders, the oldest first
   */
  // TEST:tasks.test.ts[open]
  static open(place: string): TaskFolder[] {
    return TaskFolder.#among(place, (folder) => !folder.seen().gone);
  }

  /**
   * Finds one task by its id, without a look at the others.
   *
   * @param place - the folder with all tasks of the space
   * @param id - the id, which a model may have made up
   * @returns its folder, or nothing when there is no such task or its `task.json` cannot be read
   */
  // TEST:tasks.test.ts[find]
  static find(place: string, id: string): TaskFolder | undefined {
    const folder = new TaskFolder(join(place, id));
    // The name of the folder is the id. What stands in the file decides, because a made-up id can lead to any other place.
    return readValue<Task>(join(folder.path, "task.json"))?.id === id ? folder : undefined;
  }

  /** Finds the tasks that are wanted, the oldest first. Whether one is, is asked before its `task.json` is read. */
  static #among(place: string, wanted: (folder: TaskFolder) => boolean): TaskFolder[] {
    if (!existsSync(place)) return [];
    return readdirSync(place)
      .flatMap((name) => {
        const folder = new TaskFolder(join(place, name));
        if (!wanted(folder)) return [];
        const task = readValue<Task>(join(folder.path, "task.json"));
        return task ? [{ folder, since: task.since }] : [];
      })
      .sort((a, b) => a.since - b.since)
      .map(({ folder }) => folder);
  }

  /** @returns the files of the agent's own conversations, wherever they are by now */
  sessions(): string[] {
    return this.notes().flatMap((note) => (note.kind === "started" && note.session ? [note.session] : []));
  }

  /**
   * Moves the agent's conversations out of pi's usual folder, where `pi --continue` of the user would take them up. They are kept for
   * good, next to the tasks and not in this folder, which is removed one day. Only for an agent whose pi writes no more: it would
   * begin the file anew. What cannot be moved stays where it is; the next commander tries again.
   */
  // TEST:tasks.test.ts[sessions], worker.test.ts[kept], crew.test.ts[crashed]
  keepSessions(): void {
    const place = join(dirname(this.path), "agent-conversations");
    for (const session of this.sessions()) {
      const kept = join(place, basename(session));
      // One that was kept already is never replaced by what somebody wrote to the old path later.
      if (!existsSync(session) || existsSync(kept)) continue;
      try {
        mkdirSync(place, { recursive: true, mode: 0o700 });
        moveFile(session, kept);
      } catch {
        // Not worth stopping an agent's end or the commander for.
      }
    }
  }

  /**
   * Finds the agent's newest conversation, wherever it is by now. One that pi never wrote to a file does not count.
   *
   * @returns where pi had it and where it is, or nothing when there is none any more
   */
  // TEST:tasks.test.ts[sessions], crew.test.ts[reopen]
  lastSession(): { session: string; now: string } | undefined {
    for (const session of this.sessions().reverse()) {
      // The kept file goes first: what somebody wrote to the old path later has no beginning.
      const now = [join(dirname(this.path), "agent-conversations", basename(session)), session].find((path) => existsSync(path));
      if (now) return { session, now };
    }
    return undefined;
  }

  /**
   * Brings the agent's newest conversation back to pi's usual folder, where the conversation panels look for it.
   *
   * @returns the file to open. It is the kept one when it could not be moved, or when something else stands at the old path by now.
   * @throws Error when there is none any more
   */
  // TEST:tasks.test.ts[sessions], crew.test.ts[reopen]
  bringBackSession(): string {
    const found = this.lastSession();
    if (!found) throw new Error("The conversation of this agent is not there any more.");
    const { session, now } = found;
    if (now === session || existsSync(session)) return now;
    try {
      mkdirSync(dirname(session), { recursive: true });
      moveFile(now, session);
      return session;
    } catch {
      return now;
    }
  }

  /** Removes the folder with everything in it. */
  // TEST:crew.test.ts[prune]
  remove(): void {
    rmSync(this.path, { recursive: true, force: true });
  }

  /** @returns what the task is */
  task(): Task {
    return JSON.parse(readFileSync(join(this.path, "task.json"), "utf8"));
  }

  /** @param task - the task as it is now */
  save(task: Task): void {
    replaceFile(join(this.path, "task.json"), task);
  }

  /** @returns every order so far */
  orders(): Order[] {
    return readLog(join(this.path, "orders.jsonl"));
  }

  /** @param order - a new order */
  order(order: Order): void {
    this.#append("orders.jsonl", order);
  }

  /** @returns every answer so far */
  answers(): Answer[] {
    return readLog(join(this.path, "answers.jsonl"));
  }

  /** @param answer - what the commander decided */
  answer(answer: Answer): void {
    this.#append("answers.jsonl", answer);
  }

  /** @returns what was kept before calls that threw something away, the oldest first */
  // TEST:tasks.test.ts[kept]
  kept(): Kept[] {
    // Written before the call and once more after it. The later entry says which branches, tags and stashes really changed.
    return [...new Map(readLog<Kept>(join(this.path, "kept.jsonl")).map((kept) => [`${kept.call} ${kept.folder}`, kept])).values()];
  }

  /** @param kept - what is kept; it takes the place of an earlier entry for the same call and folder */
  keep(kept: Kept): void {
    this.#append("kept.jsonl", kept);
  }

  /** @returns every note so far */
  notes(): Note[] {
    return readLog(join(this.path, "notes.jsonl"));
  }

  /** @param note - a new note */
  note(note: Note): void {
    this.#append("notes.jsonl", note);
  }

  /** @returns how far the commander got; a file that cannot be read counts as not written, so the news is told again */
  seen(): Seen {
    return readValue<Seen>(join(this.path, "seen.json")) ?? { notes: 0, gone: false };
  }

  /** @param seen - how far the commander got now */
  markSeen(seen: Seen): void {
    replaceFile(join(this.path, "seen.json"), seen);
  }

  /** @returns the devices the agent wrote down last; nothing when it never used one */
  using(): Using | undefined {
    return readValue<Using>(join(this.path, "using.json"));
  }

  /** @param using - the devices that the agent uses from now on */
  use(using: Using): void {
    replaceFile(join(this.path, "using.json"), using);
  }

  /** @returns the thinking level the agent wrote down last; nothing for one from before version 0.9.46 */
  level(): Level | undefined {
    return readValue<Level>(join(this.path, "level.json"));
  }

  /** @param level - the model and the thinking level that the agent uses from now on */
  tellLevel(level: Level): void {
    replaceFile(join(this.path, "level.json"), level);
  }

  /** Adds one line to a log in a single write, so that a reader never sees two lines mixed. */
  #append(name: string, entry: object): void {
    appendFileSync(join(this.path, name), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  }
}
