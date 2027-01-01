// The agents of one commander: starts them, gives them orders, and finds out what became of them. Plain code, no model.

import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { type Bridge, bridgeFor } from "./antigravity.ts";
import type { Env } from "./backend.ts";
import { overlap, within } from "./guard.ts";
import { agentCommand } from "./launch.ts";
import { COMING_UP, type ReleaseNames, Taken, claim, claimRuns, describeHolder, holderOf, isGone, locksCount, noteRoot, onInstruction } from "./locks.ts";
import { pluginsFor } from "./plugins.ts";
import { processRuns } from "./processes.ts";
import { type Said, findingOf, keepsFailing, saidBy, skipsOf, standing } from "./recheck.ts";
import { type Unchecked, type Work, commandFor, covers, runsOf, sharesThread, touchedChecks, uncheckedOf, undecidedOf, type Undecided } from "./review.ts";
import { type Choice, type Limits, type Role, settingsFile } from "./roles.ts";
import type { FolderFacts, SpaceScope } from "./scope.ts";
import { type Note, type Order, type Report, type Rest, type Kept, type Seen, type Task, TaskFolder, isFailure, lastInstruction, nextOrder, tasksPlace, type Question, openQuestions, sinceOpened, waits } from "./tasks.ts";
import { type CacheState, cacheOf, neededSoon } from "./warm.ts";

/** How long an agent may take to come up, in milliseconds. */
const START_LIMIT = 30_000;

/** How long an agent may take to close itself before its program is ended, in milliseconds. */
const END_LIMIT = 6_000;

/** Stands before the first instruction of an agent that was opened again. */
const REOPENED =
  "You were closed and are open again, with your conversation so far. A step that was cut off is not finished. Files, branches and " +
  "commits may have changed since, also by others: look at what is there before you go on.";

/** Stands behind that when its worktree had been removed. */
const REMADE =
  "Your folder had been removed and was made again from its branch. What git ignores is missing there, such as dependencies, build output " +
  "and local settings: prepare what you need.";

/** Puts before an instruction what an agent that was closed has to know. `remade` is set when its folder was made again. */
const reopenedText = (instruction: string, remade = false): string => `${REOPENED}${remade ? ` ${REMADE}` : ""}\n\n${instruction}`;

/**
 * Stands behind the first instruction of an agent in a submodule.
 *
 * @param around - the folder of the commander, which holds the submodule
 * @returns the text
 */
// TEST:extension.test.ts[submodule]
const aroundText = (around: string): string =>
  `Your folder is a submodule, a repository of its own, of the project in ${JSON.stringify(around)}. You can read that project without ` +
  "asking, with calls that do nothing else. Change nothing there, also not the commit of your submodule that it records: the commander does that.";

/** How many of the calls that threw something away are named in a report, the newest ones. */
const KEPT_CALLS = 5;

/** How many branches, tags and stashes are named for one of them, and how much of its command, in characters. */
const [KEPT_REFS, KEPT_WHAT] = [20, 200];

/** How many of the calls that ran without a question are named in a report, the newest ones, and how much of each, in characters. */
const [PASSED_CALLS, PASSED_WHAT] = [30, 200];

/** How much of a plan the commander reads, in characters. */
const LONGEST_PLAN = 30_000;

/** The most closed agents that are named when a new one is wanted: the commander reads all of them. */
const CLOSED_NAMED = 3;

/** How many closed agents are listed beside the panes of the space, for the same reason. */
const CLOSED_LISTED = 5;

/** How long ago the last work of a closed agent may be for both, in milliseconds: two days. After that hardly anything goes on with it. */
const CLOSED_WITHIN = 2 * 24 * 60 * 60_000;

/** How long the files of an agent that is gone are kept after it last came to rest, in milliseconds: 30 days. */
const KEEP = 30 * 24 * 60 * 60_000;

/** The files the crew hands to an agent, and how it starts one. */
export interface CrewParts {
  /** The program pi. */
  pi: string;
  /** The path of the worker extension. */
  extension: string;
  /** The folder with the prompts: `agent.md` for every agent and one file per role. */
  prompts: string;
  /** The environment of the commander. */
  env: Env;
  /** Tells what the releases are called for the commander, once that is known. */
  releases?: () => ReleaseNames | undefined;
  /** Tells whether a thread is over: done, dropped or landed. Left out, none counts as over. */
  ended?: (thread: string) => boolean;
  /** Tells whether a thread is the only open one, so that an instruction about it need not name it. Left out, none is. */
  only?: (thread: string) => boolean;
}

/**
 * Tells whether an agent is started to check a plan.
 *
 * @param role - its role
 * @param author - the one whose work it checks, if any
 * @returns true for a debugger of a planner, which gets no way to change files; else nothing
 */
// TEST:extension.test.ts[threads: checking a plan]
export const checksPlan = (role: Role, author: { role: Role } | undefined): true | undefined =>
  role === "debugger" && author?.role === "planner" ? true : undefined;

/** How a debugger that checks a plan may work: with the folder to itself until it rests, or only reading, and why. */
export type PlanMode = { holds: true } | { because: string };

/** Tells whether an agent changes nothing where it works, so that it is in nobody's way: a planner, or who checks a plan and only reads. */
// TEST:extension.test.ts[plan check]
export const onlyReads = ({ role, planCheck, holds }: Pick<AgentFacts, "role" | "planCheck" | "holds">): boolean => role === "planner" || (planCheck === true && !holds);

/** What is known about an agent. */
export interface AgentFacts {
  /** The id of its task. */
  task: string;
  /** Its role. */
  role: Role;
  /** The name of its task. */
  title: string;
  /** The thread it works for, which is that of its last instruction; missing when that belonged to none. */
  thread?: string;
  /** Its terminal. */
  terminal: string;
  /** Its folder. */
  folder: string;
  /** The model it uses now. */
  model: string;
  /** The thinking level it really uses with that model; missing when that is not known, as for older tasks, or when the model has none. */
  level?: string;
  /** The models that failed in this task before. */
  failedModels: string[];
  /** The plan file of a planner. */
  plan?: string;
  /** Set for a debugger that checks a plan. Without `holds` it only reads. */
  planCheck?: true;
  /** Set while such a debugger has the folder for its run, so that it may run tests and nobody else writes there. */
  holds?: true;
  /** The id of the task whose work it checks. */
  checks?: string;
  /** Set for a debugger that checks what another debugger changed. */
  reviewer?: boolean;
  /** The commit that was checked out when the task began. */
  startCommit?: string;
  /** `working`, how it came to rest, or `gone`. */
  state: "working" | "gone" | Rest;
  /** The outcome of the last report when `state` is `report`. */
  outcome?: Report["outcome"];
  /** The error, when that is why it rests, or why it rested last before it was gone. */
  error?: string;
  /** When it came to rest, in milliseconds; missing while it works. */
  rested?: number;
  /** The size of its conversation when it last came to rest, in tokens: every further call reads that again. Missing when not known. */
  context?: number;
  /** Whether the user typed into its pane since the last instruction. */
  userTyped: boolean;
  /** The tool calls that wait for the commander, the oldest first; missing when none does. */
  asks?: Question[];
}

/** Something the commander's model has to know. */
export interface News {
  /** The agent, as it is now. */
  agent: AgentFacts;
  /** Set when its pi was closed after its work was over and told, and nothing of it waits for a decision or a check. This needs no turn. */
  finished?: true;
  /** What its report claims, when it handed one in. */
  outcome?: Report["outcome"];
  /** Set when it still works but has reached the time limit: the limit in minutes. */
  late?: number;
  /** Set when it waits for answers: the numbers of the questions that are new. */
  questions?: number[];
  /** Set when it is a debugger whose changes no other debugger has passed. */
  unchecked?: boolean;
  /** Set when it is a reviewer that changed files itself. */
  discarded?: boolean;
  /** Set when it is a coder that changed files in which a debugger made checks. */
  touched?: boolean;
  /** Set when it is a coder that finished a change whose check the commander has not decided about. */
  undecided?: Undecided;
  /** Set when it is a planner that was allowed to change files and did: all that it changed so far. */
  wrote?: Undecided;
}

/** What plain code saw of the files an agent changed, as far as somebody has to act on it. */
export interface Changes {
  /** The changes of a debugger that no other debugger passed. */
  unchecked?: Unchecked[];
  /** Set for a reviewer that changed files itself, so that what it says about the others does not count. */
  discarded?: true;
  /** The files with a debugger's checks that a coder changed. */
  touched?: string[];
  /** What a coder changed whose check the commander has not decided about. */
  undecided?: Undecided;
  /** What a planner changed with calls that were allowed. */
  wrote?: Undecided;
}

/** How much of the work failed since the user last said something. */
export interface Failures {
  /** The failures of one work in a row: of the one that was asked about, else of the one with the most. */
  work: number;
  /** The task of that work; missing when nothing failed. */
  task?: string;
  /** Those of the whole space. */
  all: number;
}

/**
 * Tells whether a planner changes files at this moment, or is about to: from the answer that allows a call to the end of that call.
 *
 * @param folder - the folder of its task
 * @returns whether it does
 */
// TEST:crew.test.ts[planner writes]
function changesNow(folder: TaskFolder): boolean {
  // A call that was cut off when the agent was closed is over, although nobody noted its end.
  const notes = sinceOpened(folder.notes());
  const last = (kind: Note["kind"]) => notes.findLastIndex((note) => note.kind === kind);
  if (last("before") > last("after")) return true;
  const allowed = folder.answers().flatMap(({ id, allow }) => (allow ? [id] : []));
  return openQuestions(notes).some(({ id, writes }) => writes && allowed.includes(id));
}

export { processRuns };

/** What an instruction needs for itself. */
export interface Needs {
  /** The full names of the locks that the agent holds while it works on this instruction, see locks.ts. */
  locks?: string[];
  /**
   * Looks for agents of other commanders that change the folder and beside which the user did not allow to work. It is asked again once the
   * claim is written, because the other commander may have begun meanwhile. Not asked for an agent that only reads.
   */
  others?: () => Promise<string | undefined>;
}

/** What the commander asks for when it starts an agent. */
export interface StartWanted extends Needs {
  /** The role of the agent. */
  role: Role;
  /** A short name of the task. */
  title: string;
  /** What the agent is told to do. */
  instruction: string;
  /** The same in one sentence, for the user. */
  gist?: string;
  /** The folder it works in. */
  folder: string;
  /** The folder of the commander, when the other one is a submodule of it. */
  around?: string;
  /** The space of the worktree it works in; left out for the home space. */
  space?: string;
  /** The models of the role, the one to use first. */
  models: Choice[];
  /** What the user had set, from which `models` was made; left out when the user named a model for this task. */
  set?: Choice[];
  /** The limits of the user. */
  limits: Limits;
  /** The id of the task whose work it checks. */
  checks?: string;
  /** What the folder was like before the work. */
  git?: FolderFacts;
  /** The thread the instruction belongs to, if any. */
  thread?: string;
  /** For a debugger that checks a plan: how it may work. Left out, it only reads. */
  plan?: PlanMode;
}

/** What the commander asks for when it opens a closed agent again. */
export interface ReopenWanted extends Needs {
  /** The first instruction. */
  instruction: string;
  /** The same in one sentence, for the user. */
  gist?: string;
  /** The space of the worktree it works in; left out for the home space. */
  space?: string;
  /** The models of its task that can be used now, in their order; at least one. */
  models: Choice[];
  /** What the user has set by now, when `models` was made from it. */
  set?: Choice[];
  /** The limits of the user. */
  limits: Limits;
  /** A new name for its task, when this is another piece of work. */
  title?: string;
  /** The thread the instruction belongs to, if any. */
  thread?: string;
  /** For a debugger that checks a plan: how it may work. Left out, it only reads. */
  plan?: PlanMode;
  /** Set when its folder was made again, which the agent is told. */
  remade?: boolean;
}

/** What is needed to bring an agent back that gets no instruction. */
export type BackWanted = Pick<ReopenWanted, "space" | "models" | "set" | "limits" | "remade">;

/** An agent with what tells whether it is the right one for further work. */
export interface Experienced extends AgentFacts {
  /** The files it changed so far, from the top of the repository. */
  files: string[];
  /** Whether its prompt cache is still there; missing while it works. */
  cache?: CacheState;
}

/** An instruction with what plain code added to it. */
type Brief = Pick<Order, "reviews" | "holds"> & { text: string };

/** The agents of one space. */
export class Crew {
  /** The space. */
  readonly #scope: SpaceScope;
  /** What an agent is started with. */
  readonly #parts: CrewParts;
  /** The folder with the tasks of this space. */
  readonly #place: string;
  /** The ids of the tasks whose agent is being closed right now. That they go is wanted, so it is no news. */
  readonly #ending = new Set<string>();
  /** The ids of the tasks whose agent is coming up. `start` itself says how that went, so it is no news. */
  readonly #starting = new Set<string>();
  /** For each task how far the commander had got before each of its news that is not known to have reached the model, the oldest first. */
  readonly #untold = new Map<string, { from: Omit<Seen, "untold">; news?: News }[]>();
  /** Ends when no agent is being opened any more, see {@link #alone}. */
  #opening: Promise<unknown> = Promise.resolve();

  /**
   * @param scope - the space
   * @param parts - what an agent is started with
   */
  constructor(scope: SpaceScope, parts: CrewParts) {
    this.#scope = scope;
    this.#parts = parts;
    this.#place = tasksPlace(parts.env, scope.key);
  }

  /**
   * Lists what the agents of this space did in a folder and in the submodules in it.
   *
   * @param folder - the folder
   * @returns the tasks with their runs; the folder of each task tells where it was
   */
  // TEST:extension.test.ts[uncommitted, submodule]
  works(folder: string): Work[] {
    return this.#worksWhere((other) => within(other, folder));
  }

  /**
   * Finds what the debuggers changed that nobody passed, in a folder, in a submodule of it, and in the project around it.
   *
   * @param folder - the folder
   * @returns the changes, whose files count from the top of the repository their debugger worked in
   */
  // TEST:crew.test.ts[review, submodules]
  unchecked(folder: string): Unchecked[] {
    const all = this.#worksWhere((other) => overlap(folder, other));
    return all
      .filter(({ task }) => task.role === "debugger")
      .flatMap((author) => uncheckedOf(author, all.filter(({ task }) => task.reviewer && task.checks === author.task.id)));
  }

  /**
   * Remembers that the user wants some changes used although nobody checked them.
   *
   * @param changes - the changes
   */
  // TEST:crew.test.ts[review]
  accept(changes: Unchecked[]): void {
    for (const { task, key } of changes) {
      const folder = this.#find(task);
      const kept = folder.task();
      folder.save({ ...kept, accepted: [...(kept.accepted ?? []), key] });
    }
  }

  /**
   * Finds what a coder changed whose check the commander has not decided about yet.
   *
   * @param id - the id of its task
   * @param from - holds the thread of a check, if it has one: work for any other is named in `elsewhere`. Left out, the thread of the coder counts
   * @returns the change, or nothing when there is none or the task is no coder
   */
  // TEST:crew.test.ts[decide]
  undecided(id: string, from?: { thread?: string }): Undecided | undefined {
    const task = this.#find(id).task();
    return task.role === "coder" ? this.#undecided(task, this.#worksIn(task.folder), undefined, from) : undefined;
  }

  /**
   * Remembers that the commander leaves out the check of what a coder changed so far.
   *
   * @param id - the id of the coder's task
   * @returns what is left unchecked
   * @throws Error when no change of this task waits for a decision
   */
  // TEST:crew.test.ts[decide]
  skip(id: string): Undecided {
    const folder = this.#find(id);
    const found = this.undecided(id);
    if (!found) throw new Error(`Nothing to decide about ${id}: it is no coder with a finished change that waits.`);
    const [task, now] = [folder.task(), Date.now()];
    folder.save({ ...task, skipped: now, skips: [...skipsOf(task, folder.orders()).map(({ at }) => at), now] });
    return found;
  }

  /**
   * Starts an agent and gives it its first instruction.
   *
   * @param wanted - the role, the name of the task, the instruction, the folder, the space when the folder is a worktree, the project
   *   around it when it is a submodule, the models in their order (at least one), the limits, the task whose work is checked, and what git said
   * @returns the agent, which is working by then, and in `closed` the id of the one that was closed to make room for it
   * @throws Error when a limit is reached, when another agent is changing the folder, or when pi does not come up
   */
  // TEST:crew.test.ts[start, limit, one writer, planner, broken start]
  start(wanted: StartWanted): Promise<AgentFacts & { closed?: string }> {
    return this.#alone(() => this.#start(wanted));
  }

  /**
   * Opens one agent after the other. The user can bring one back while the commander opens another: both would count the same free place, or
   * close the same agent for it.
   *
   * @param open - opens an agent
   * @returns what it returned
   */
  // TEST:crew.test.ts[bring back]
  #alone<T>(open: () => Promise<T>): Promise<T> {
    const turn = this.#opening.then(open);
    this.#opening = turn.catch(() => undefined);
    return turn;
  }

  /** Does the work of `start`. */
  async #start(wanted: StartWanted): Promise<AgentFacts & { closed?: string }> {
    const { role, title, folder, around, models, set, limits, checks, git } = wanted;
    const author = checks ? this.#find(checks).task() : undefined;
    const planCheck = checksPlan(role, author);
    this.room(role, folder, limits, checks, planCheck && !holdsIn(wanted.plan));
    // A debugger that is asked about another one's changes judges them and writes nothing. Without git nobody can see what a
    // debugger wrote, so it writes nothing there either.
    const reviewer = role === "debugger" && this.unchecked(folder).some((change) => change.task === author?.id && change.after);
    const readOnly = role === "debugger" && (reviewer || planCheck === true || !git);
    const bridge = bridgeFor(models, this.#parts.env);
    const plugins = pluginsFor("agents", this.#parts.env).map((plugin) => plugin.folder);
    // Before the task is written: should git not answer, there is no half started agent.
    const instruction = around ? `${wanted.instruction}\n\n${aroundText(around)}` : wanted.instruction;
    const brief = await this.#brief({ role, folder, reviewer, readOnly, ...(planCheck ? { planCheck } : {}), ...(author ? { checks: author.id } : {}) }, instruction, wanted.thread, wanted.plan);
    const spare = this.#leaves(limits, checks);
    const plan = holdsIn(wanted.plan);
    const writes = !onlyReads({ role, ...(planCheck ? { planCheck } : {}), ...plan });
    const task = {
      ...{ role, title, folder, models, since: Date.now() },
      ...(set ? { set } : {}),
      ...(bridge ? { bridge: true as const } : {}),
      ...(around ? { around } : {}),
      ...(author ? { checks: author.id } : {}),
      ...(reviewer ? { reviewer } : {}),
      ...(readOnly ? { readOnly } : {}),
      ...(planCheck ? { planCheck } : {}),
      ...(git?.commit ? { startCommit: git.commit } : {}),
      settings: settingsFile(this.#parts.env),
      ...(wanted.locks?.length ? { locks: wanted.locks } : {}),
    };
    let made: TaskFolder | undefined;
    noteRoot(this.#parts.env, this.#place);
    await claim({
      look: () => this.#inTheWay(wanted.locks ?? [], wanted.thread, writes ? { folder, others: wanted.others } : undefined, made),
      take: () => void (made = TaskFolder.create(this.#place, { ...task, claiming: claimNow(plan) })),
      giveBack: () => {
        made!.remove();
        made = undefined;
      },
    });
    const kept = made!;
    const { id } = kept.task();
    this.#starting.add(id);
    try {
      try {
        await this.#close(spare);
      } catch (error) {
        kept.remove();
        throw error;
      }
      return { ...(await this.#bringUp(kept, wanted, brief, plugins, bridge)), ...(spare ? { closed: spare } : {}) };
    } finally {
      unclaim(kept);
      this.#starting.delete(id);
    }
  }

  /**
   * Says what is in the way of an instruction: somebody who holds one of its locks, or who changes the folder.
   *
   * @param locks - the full names of the locks
   * @param thread - the thread of the instruction, if any. What that holds itself is not in the way
   * @param writing - the folder, when the agent changes files there, and how to look for other commanders
   * @param self - the task that wants this
   * @returns what the model is told, or nothing
   * @throws Error when an agent of this commander is changing the folder
   */
  // TEST:locks.test.ts[declared, folder]
  async #inTheWay(locks: string[], thread: string | undefined, writing?: { folder: string } & Pick<Needs, "others">, self?: TaskFolder): Promise<string | undefined> {
    if (writing) this.oneWriter(writing.folder, self && basename(self.path));
    const holder = holderOf(locks, { env: this.#parts.env, place: this.#place, thread, ...(self ? { self: self.path } : {}) });
    return holder ? describeHolder(holder, this.#parts.releases?.()) : writing?.others?.();
  }

  /**
   * Makes sure that locks are free, so that nobody is asked anything about an instruction that cannot be given.
   *
   * @param locks - the full names
   * @param id - the task whose agent gets the instruction, when it is there already. While it works it keeps what it has
   * @param thread - the thread of the instruction, if any. What that holds itself is not in the way
   * @throws Taken that names the holder
   */
  // TEST:extension.test.ts[locks]
  unlocked(locks: string[], id?: string, thread?: string): void {
    const folder = id === undefined ? undefined : this.#find(id);
    const task = folder?.task();
    const has = folder && task && onInstruction(folder.notes(), folder.orders()) && locksCount(folder, task) ? (task.locks ?? []) : [];
    const holder = holderOf(locks.filter((lock) => !has.includes(lock)), { env: this.#parts.env, place: this.#place, thread, ...(folder ? { self: folder.path } : {}) });
    if (holder) throw new Taken(describeHolder(holder, this.#parts.releases?.()));
  }

  /**
   * Makes sure that a closed agent can be opened again, so that nobody is asked anything about one that cannot.
   *
   * @param id - the id of its task
   * @param limits - the limits of the user
   * @param how - `noFolder` is set when its folder may be missing, because the caller makes it again, and `rests` when it gets no
   *   instruction: then somebody else may be changing the folder, but it must have been at rest when it was closed
   * @returns who closed it: the commander, somebody else (the user, or whatever closed its terminal), or nobody, when its pi crashed
   * @throws Error when it is still there, when its conversation or folder is gone, when a limit is reached, or when another agent is
   *   changing the folder
   */
  // TEST:crew.test.ts[reopen]
  canReopen(id: string, limits: Limits, { noFolder = false, rests = false } = {}): "commander" | "user" | "nobody" {
    const kept = this.#find(id);
    const { role, folder, checks, planCheck } = kept.task();
    if (factsOfTask(kept).state !== "gone") throw new Error(`The agent of ${id} is still open. Use agent_send.`);
    const lost = lostOf(kept, noFolder);
    if (lost) throw new Error(`${lost} Start a new agent.`);
    const notes = kept.notes();
    if (rests && inWork(notes, kept.orders())) throw new Error(`${id} was closed in the middle of its work, so it needs an instruction. Ask the commander to open it again.`);
    this.room(role, folder, limits, checks, planCheck || rests);
    const from = notes.findLast((note) => note.kind === "reopened")?.orders ?? 0;
    if (kept.orders().slice(from).some((order) => order.kind === "end")) return "commander";
    return sinceOpened(notes).some((note) => note.kind === "ended") ? "user" : "nobody";
  }

  /**
   * Names the models of a task.
   *
   * @param id - its id
   * @returns the models in their order, what the user had set when they were chosen, and whether its pi can use those of Antigravity
   */
  modelsOf(id: string): Pick<Task, "models" | "set" | "bridge"> {
    return this.#find(id).task();
  }

  /**
   * Opens a closed agent again: the same task, with a new pi that goes on with the conversation.
   *
   * @param id - the id of its task
   * @param wanted - the instruction, the space when the folder is a worktree, the models, the limits, and a new name for the task if any
   * @returns the agent, which is working by then, and in `closed` the id of the one that was closed to make room for it
   * @throws Error when it cannot be opened (see `canReopen`) or when pi does not come up; the task counts as gone then, as before
   */
  // TEST:crew.test.ts[reopen]
  reopen(id: string, wanted: ReopenWanted): Promise<AgentFacts & { closed?: string }> {
    return this.#alone(() => this.#reopen(id, wanted));
  }

  /** Does the work of `reopen`. */
  async #reopen(id: string, wanted: ReopenWanted): Promise<AgentFacts & { closed?: string }> {
    this.canReopen(id, wanted.limits);
    const kept = this.#find(id);
    if (holdsIn(wanted.plan)) this.oneWriter(kept.task().folder, id);
    const closedAs = kept.task();
    const before = withoutPi(closedAs);
    const task = { ...before, title: wanted.title ?? before.title, ...(wanted.locks?.length ? { locks: wanted.locks } : {}) };
    // Everything that can fail comes before the first change.
    const bridge = bridgeFor(wanted.models, this.#parts.env);
    const plugins = pluginsFor("agents", this.#parts.env).map((plugin) => plugin.folder);
    const brief = await this.#brief(task, reopenedText(wanted.instruction, wanted.remade || closedAs.returned?.remade), wanted.thread, wanted.plan);
    const spare = this.#leaves(wanted.limits, task.checks);
    const plan = holdsIn(wanted.plan);
    const writes = !onlyReads({ role: task.role, ...(task.planCheck ? { planCheck: true } : {}), ...plan });
    const claiming = claimNow(plan);
    noteRoot(this.#parts.env, this.#place);
    // The files say that the agent is gone until it is opened, so the claim is what others see.
    await claim({
      look: () => this.#inTheWay(wanted.locks ?? [], wanted.thread, writes ? { folder: task.folder, others: wanted.others } : undefined, kept),
      take: () => kept.save({ ...closedAs, locks: wanted.locks ?? [], claiming }),
      giveBack: () => kept.save(closedAs),
    });
    return this.#comeBack(kept, closedAs, { ...task, claiming }, wanted, { plugins, bridge, spare, brief });
  }

  /**
   * Brings a closed agent back as it was: at rest, with its conversation and its last report, and without an instruction, so no model is
   * called. It writes nothing until it gets one, so it may come back beside somebody who changes its folder. It gets no locks.
   *
   * @param id - the id of its task
   * @param wanted - the space when the folder is a worktree, the models, the limits, and whether its folder was made again
   * @returns the agent, which rests, and in `closed` the id of the one that was closed to make room for it
   * @throws Error when it is there already, was at work when it was closed, cannot be opened (see `canReopen`), or when pi does not come up
   */
  // TEST:crew.test.ts[bring back], extension.test.ts[bring back]
  bringBack(id: string, wanted: BackWanted): Promise<AgentFacts & { closed?: string }> {
    return this.#alone(async () => {
      this.canBringBack(id, wanted.limits);
      const kept = this.#find(id);
      const closedAs = kept.task();
      const bridge = bridgeFor(wanted.models, this.#parts.env);
      const plugins = pluginsFor("agents", this.#parts.env).map((plugin) => plugin.folder);
      const remade = wanted.remade || closedAs.returned?.remade;
      const task = { ...withoutPi(closedAs), returned: remade ? { remade: true as const } : {} };
      noteRoot(this.#parts.env, this.#place);
      return this.#comeBack(kept, closedAs, task, wanted, { plugins, bridge, spare: this.#leaves(wanted.limits, task.checks) });
    });
  }

  /**
   * Makes sure that a closed agent can come back without an instruction.
   *
   * @param id - the id of its task
   * @param limits - the limits of the user
   * @param noFolder - whether its folder may be missing, because the caller makes it again
   * @throws Error that tells the user why not
   */
  // TEST:crew.test.ts[bring back]
  canBringBack(id: string, limits: Limits, noFolder = false): void {
    if (factsOfTask(this.#find(id)).state !== "gone") throw new Error(`${id} is open already.`);
    this.canReopen(id, limits, { noFolder, rests: true });
  }

  /**
   * Starts a new pi for a closed agent, once it is clear that it may come back.
   *
   * @param kept - the files of its task
   * @param closedAs - the task as it was before anything was claimed for it, which it is again when nothing was started
   * @param task - the task as it is from now on
   * @param wanted - the space, the models, and what stands beside the instruction
   * @param more - the plugins and the extension its models need, the agent to close for it, and the instruction; without one it rests
   * @returns the agent, and in `closed` the one that was closed for it
   * @throws Error when pi does not come up
   */
  async #comeBack(
    kept: TaskFolder,
    closedAs: Task,
    task: Task,
    wanted: Pick<ReopenWanted, "space" | "models" | "set" | "gist" | "thread">,
    { plugins, bridge, spare, brief }: { plugins: string[]; bridge?: Bridge; spare?: string; brief?: Brief },
  ): Promise<AgentFacts & { closed?: string }> {
    this.#starting.add(task.id);
    try {
      let session: string;
      try {
        await this.#close(spare);
        session = kept.bringBackSession();
      } catch (error) {
        kept.save(closedAs);
        throw error;
      }
      const seen = kept.seen();
      kept.save({ ...task, settings: settingsFile(this.#parts.env), models: wanted.models, ...(wanted.set ? { set: wanted.set } : {}), ...(bridge ? { bridge: true as const } : {}) });
      kept.note({ kind: "reopened", orders: kept.orders().length, at: Date.now() });
      // Without an instruction what the commander has not heard of its last one is still news. Nothing is, once it knew that it was gone.
      this.#mark(kept, { notes: brief || seen.gone ? kept.notes().length : seen.notes, gone: false });
      try {
        return { ...(await this.#bringUp(kept, { ...task, ...wanted }, brief, plugins, bridge, session)), ...(spare ? { closed: spare } : {}) };
      } catch (error) {
        // It is as closed as before, so its change that waits for a decision has to stay in sight.
        if (closedAs.madeRoom) kept.save({ ...kept.task(), madeRoom: true });
        throw error;
      }
    } finally {
      unclaim(kept);
      this.#starting.delete(task.id);
    }
  }

  /**
   * Starts the pi of a task that was just written or is opened again, and waits until it takes its instruction, or without one until it is
   * there.
   *
   * @param kept - the files of the task
   * @param wanted - where it works and with which models
   * @param brief - the first instruction with what plain code added to it; nothing for an agent that comes back at rest
   * @param plugins - the folders of the plugins that come along
   * @param bridge - the extension its models need, if any
   * @param session - the conversation to go on with, for an agent that is opened again
   * @returns the facts of the agent
   * @throws Error when pi does not come up; the task counts as gone then
   */
  // TEST:crew.test.ts[start, broken start, reopen, bring back]
  async #bringUp(
    kept: TaskFolder,
    wanted: Pick<StartWanted, "role" | "folder" | "space" | "models" | "gist" | "thread">,
    brief: Brief | undefined,
    plugins: string[],
    bridge?: Bridge,
    session?: string,
  ): Promise<AgentFacts> {
    const { role, folder, space, models, gist, thread } = wanted;
    const { id, reviewer, readOnly } = kept.task();
    // The plan lies with the task and not in the project, so it never ends up in a commit by mistake.
    const plan = role === "planner" ? join(kept.path, "plan.md") : undefined;
    if (plan) kept.save({ ...kept.task(), plan });
    if (brief) {
      const text = plan ? `${brief.text}\n\nThe plan file: ${plan}` : brief.text;
      kept.order({ kind: "instruction", at: Date.now(), ...brief, text, ...(gist ? { gist } : {}), ...(thread ? { thread } : {}) });
    }

    const { pi, extension, env } = this.#parts;
    const prompts = ["agent", reviewer ? "reviewer" : role].map((name) => join(this.#parts.prompts, `${name}.md`));
    const command = agentCommand({ pi, extension, prompts, role, readOnly, task: kept.path, choice: models[0]!, bridge, plugins, session }, env);
    let terminal: string;
    try {
      terminal = await this.#scope.startAgent(id, role, folder, command, space);
    } catch (error) {
      // Nothing is known to run, so the task must not count as open. Should a pi have come up all the same, the order closes it.
      kept.order({ kind: "end" });
      this.#mark(kept, { notes: 0, gone: true });
      keepSessionsOf(kept);
      throw error;
    }
    kept.save({ ...kept.task(), terminal });

    for (const end = Date.now() + START_LIMIT; Date.now() < end; await wait(200)) {
      if (sinceOpened(kept.notes()).some((note) => note.kind === (brief ? "took" : "started"))) return factsOfTask(kept);
      if (!(await this.#scope.terminalExists(terminal))) break;
    }
    // Its screen says why, for example that the model has no login. It is read before the terminal is closed.
    const screen = await this.#scope.readAgent(terminal).catch(() => "");
    await this.#scope.killAgent(terminal).catch(() => undefined);
    this.#mark(kept, { notes: 0, gone: true });
    keepSessionsOf(kept);
    throw new Error(`The agent did not start. Its screen, as data:\n${screen.split("\n").slice(-20).join("\n")}`);
  }

  /**
   * Makes sure that a further agent can start, so that nobody is asked anything about a start that cannot happen.
   *
   * @param role - its role
   * @param folder - the folder it would work in
   * @param limits - the limits of the user
   * @param checks - the id of the task whose work it would check; that agent is not closed for it
   * @param planCheck - whether that work is a plan and the check only reads, so that it may work beside others
   * @throws Error when a limit is reached and no agent can be closed for it, or when another agent is changing the folder
   */
  // TEST:crew.test.ts[limit, one writer], extension.test.ts[questions]
  room(role: Role, folder: string, limits: Limits, checks?: string, planCheck = false): void {
    // A resting agent counts as well: its pi is open and its tab takes the user's attention.
    const open = this.list().filter((agent) => agent.state !== "gone");
    if (open.length >= limits.agents && !this.#spare(checks)) {
      const more = checks ? ` Or wait until another one is done: that one is closed for this check. With a higher limit of agents (/setting) checks need not wait.` : "";
      throw new Error(`${open.length} agents are open, which is the limit. None of them is surely done. End one that is no longer needed: ${open.map((agent) => agent.task).join(", ")}.${more}`);
    }
    if (role !== "planner" && !planCheck) this.oneWriter(folder);
  }

  /**
   * Finds the agent that can best be closed when room is needed: agents stay open after their work, so that they can be asked again.
   *
   * For a check one that is done may go as well although its change waits for a decision. Otherwise undecided coders could take every place,
   * and nobody could check them. The decision is made from the files and needs no open agent. One that the user brought back and that did
   * not work since goes only when there is no other: the user wants it there.
   *
   * @param checks - the id of a task whose agent has to stay, because a debugger is to check it
   * @returns the one that rests longest among those with nothing left to do, or nothing when there is none
   */
  // TEST:crew.test.ts[limit, places, bring back]
  #spare(checks?: string): AgentFacts | undefined {
    const able = [...this.#done(checks), ...(checks ? this.#done(checks, true) : [])];
    return able.find(({ task }) => !onlyBack(this.#find(task).notes())) ?? able[0];
  }

  /**
   * Lists those that are done, except the task `checks`, the one that rests longest first; `waiting` allows a change that nobody decided
   * about.
   */
  #done(checks: string | undefined, waiting = false): AgentFacts[] {
    const all = TaskFolder.all(this.#place);
    /** The outcome of the last report of a task. */
    const outcome = (folder: TaskFolder) => folder.notes().findLast((note) => note.kind === "report")?.report.outcome;
    return this.#open()
      .filter((folder) => {
        const task = folder.task();
        const { state, userTyped } = factsOfTask(folder);
        // Only one that finished: a question, a failure and an error want an answer, and the user may still be at its pane.
        if (task.id === checks || state !== "report" || userTyped || outcome(folder) !== "done") return false;
        // What the commander has not heard yet would be lost with it.
        if (folder.seen().notes < folder.notes().length || neededSoon(folder)) return false;
        // A debugger found something in its work, which it did not correct yet.
        const wrong = all.some((other) => other.task().checks === task.id && isFailure(outcome(other)) && factsOfTask(other).state !== "gone");
        const { undecided, unchecked } = this.#told(task);
        return !wrong && (!undecided || waiting) && !unchecked;
      })
      .map(factsOfTask)
      .sort((a, b) => (a.rested ?? 0) - (b.rested ?? 0));
  }

  /**
   * Finds the agent that has to be closed for a further one. It is chosen before the new one is written down, which would count as open.
   *
   * @param limits - the limits of the user
   * @param checks - the id of a task whose agent has to stay
   * @returns its id, or nothing when there is room
   */
  // TEST:crew.test.ts[limit]
  #leaves(limits: Limits, checks?: string): string | undefined {
    if (this.list().filter((agent) => agent.state !== "gone").length < limits.agents) return undefined;
    return this.#spare(checks)?.task;
  }

  /**
   * Closes an agent to make room. Its conversation is kept, so it can be opened again.
   *
   * @param id - the id of its task; nothing when there is room
   * @throws Error when it began to work since it was chosen
   */
  // TEST:crew.test.ts[limit], locks.test.ts[nothing is left]
  async #close(id: string | undefined): Promise<void> {
    if (id === undefined) return;
    const { state, userTyped } = factsOfTask(this.#find(id));
    if (state === "gone") return;
    if (state !== "report" || userTyped) throw new Error(`${id} was to be closed to make room, but it is in use again. Try once more.`);
    await this.end(id);
    const kept = this.#find(id);
    if (this.undecided(id)) kept.save({ ...kept.task(), madeRoom: true });
  }

  /**
   * Finds the open agents that can be closed because nothing is left to do with them: their work is over by the rule that also decides whether
   * closing one is news, the commander heard of it, nobody who works now may come back to them, and the user neither typed there nor
   * brought them back since they worked last.
   *
   * @returns the agents, the oldest first
   */
  // TEST:crew.test.ts[finished], extension.test.ts[clean-up]
  finished(): AgentFacts[] {
    return this.#open().flatMap((folder) => {
      try {
        const [agent, task, seen, notes, orders] = [factsOfTask(folder), folder.task(), folder.seen(), folder.notes(), folder.orders()];
        if (agent.state === "working" || agent.state === "gone" || agent.userTyped || onlyBack(notes)) return [];
        if (seen.untold || seen.notes < notes.length) return [];
        // After the end of its goal nobody passes the work on any more; only who checks it now can still find something.
        const needed = this.#ended(agent.thread)
          ? TaskFolder.all(this.#place).some((other) => other.task().checks === task.id && factsOfTask(other).state === "working")
          : neededSoon(folder);
        return !needed && this.#isOver(folder, notes, orders) ? [agent] : [];
      } catch {
        // In doubt it stays open.
        return [];
      }
    });
  }

  /**
   * Lists the agents that were closed last and can come back, so that they are found in a new conversation as well.
   *
   * @returns at most five from the last two days, the one that was closed last first
   */
  // TEST:crew.test.ts[closed lately], extension.test.ts[clean-up]
  closedLately(): AgentFacts[] {
    return TaskFolder.all(this.#place)
      .flatMap((folder) => {
        const { gone, goneAt } = folder.seen();
        if (!gone) return [];
        const agent = factsOfTask(folder);
        const at = goneAt ?? agent.rested ?? 0;
        return Date.now() - at < CLOSED_WITHIN && folder.lastSession() ? [{ agent, at }] : [];
      })
      .sort((a, b) => b.at - a.at)
      .slice(0, CLOSED_LISTED)
      .map(({ agent }) => agent);
  }

  /** Tells whether a thread is over. Work without one has no such end. */
  #ended(thread: string | undefined): boolean {
    return thread !== undefined && this.#parts.ended?.(thread) === true;
  }

  /**
   * Finds the agents that could take further work of a kind because they know the folder: those that rest, and the last ones that were
   * closed and can be opened again.
   *
   * @param role - the role that is needed
   * @param folder - the folder of the work
   * @param limits - the limits of the user
   * @param checks - the id of the task whose work is to be checked. A debugger belongs to one task, so only its own debuggers fit then. Left
   *   out, only those fit that check nobody: what a checker says would count as a check, whatever it was asked
   * @returns the agents, those that rest first, then the closed ones with the latest first; none that the user typed to or closed, and
   *   no debugger that judges another one's changes
   */
  // TEST:crew.test.ts[free], extension.test.ts[reuse]
  free(role: Role, folder: string, limits: Limits, checks?: string): AgentFacts[] {
    const known = TaskFolder.all(this.#place)
      .map(factsOfTask)
      .filter(
        (agent) =>
          agent.role === role && agent.folder === folder && !agent.reviewer && !agent.userTyped && agent.state !== "working" &&
          agent.checks === checks,
      );
    /** Whether a closed agent can come back without a question to the user, who may have closed it on purpose. */
    const returns = ({ task }: AgentFacts) => {
      try {
        return this.canReopen(task, limits) !== "user";
      } catch {
        return false;
      }
    };
    const closed = known
      .filter((agent) => agent.state === "gone" && Date.now() - (agent.rested ?? 0) < CLOSED_WITHIN && returns(agent))
      .sort((a, b) => b.rested! - a.rested!)
      .slice(0, CLOSED_NAMED);
    return [...known.filter((agent) => agent.state !== "gone"), ...closed];
  }

  /**
   * Finds the debugger that alone may look at some work again, because it found problems there and nobody passed the work since.
   *
   * @param id - the id of the task whose work is to be checked
   * @param thread - the thread the check is for, if any. That of the author counts as well, so that naming another one changes nothing. A
   *   check without one settles nothing in a thread, so then only what was found without one counts
   * @returns the debugger, in `thread` the thread in which it found them, if any, and in `cannot` why it cannot do it at all, if so. Nothing
   *   when any debugger may check this work. That is always so for the change of a debugger, which is judged by somebody else, and for work
   *   whose files were removed
   */
  // TEST:crew.test.ts[finder]
  finder(id: string, thread?: string): { agent: AgentFacts; thread?: string; cannot?: string } | undefined {
    const author = TaskFolder.find(this.#place, id);
    const task = author?.task();
    if (!author || !task || task.role === "debugger") return undefined;
    const own = factsOfTask(author).thread;
    const found = findingOf(task, author.orders(), this.#checksOf(id), thread === undefined ? [] : [thread, ...(own === undefined ? [] : [own])]);
    if (!found) return undefined;
    const folder = this.#find(found.by);
    const agent = factsOfTask(folder);
    const gone = agent.state === "gone";
    const cannot = (gone ? lostOf(folder) : undefined) ?? (keepsFailing(folder.notes(), folder.orders(), gone) ? `${found.by} failed several times in a row.` : undefined);
    return { agent, ...(found.thread ? { thread: found.thread } : {}), ...(cannot ? { cannot } : {}) };
  }

  /**
   * Adds to an agent what tells whether it is the right one for further work.
   *
   * @param agent - the agent
   * @returns the agent with the files it changed, which tell best what it knows, and the state of its prompt cache
   */
  // TEST:extension.test.ts[reuse]
  experienced(agent: AgentFacts): Experienced {
    const kept = this.#find(agent.task);
    const files = [...new Set(runsOf(kept.notes(), kept.orders()).flatMap((run) => run.files))];
    const cache = cacheOf(kept);
    return { ...agent, files, ...(cache ? { cache } : {}) };
  }

  /** @returns every agent that is still there, and those that went without the commander knowing yet */
  // TEST:crew.test.ts[start]
  list(): AgentFacts[] {
    return this.#open().map(factsOfTask);
  }

  /**
   * Lists the coders that were closed to make room for a check while their own change waited for a decision. It still waits, although no pane
   * shows them any more.
   *
   * @returns those whose change was neither checked nor skipped since
   */
  // TEST:extension.test.ts[threads: closing an undecided, closed for a check]
  closedUndecided(): AgentFacts[] {
    return TaskFolder.all(this.#place).flatMap((folder) => {
      const task = folder.task();
      return task.madeRoom && folder.seen().gone && this.#told(task).undecided ? [factsOfTask(folder)] : [];
    });
  }

  /**
   * Finds the last word of a debugger about what the coders of a thread did in a folder. What a debugger says counts only when it was started
   * to check a coder that worked for this very thread: in any other case nobody asked it to look at that work.
   *
   * @param thread - the thread
   * @param folder - the folder
   * @returns the debugger with its result, the commit that was checked out when it was done, as far as known, and the tree of the files when
   *   that and the commit were the same before and after, with nothing uncommitted in a submodule; nothing when none looked
   */
  // TEST:land.test.ts[two threads, no check, passed]
  lastCheck(thread: string, folder: string): { task: string; outcome: Report["outcome"]; commit?: string; tree?: string } | undefined {
    /** Whether a task is a coder that had an instruction for the thread. */
    const builds = (id: string) => {
      const coder = TaskFolder.find(this.#place, id);
      return coder?.task().role === "coder" && coder.orders().some((order) => order.kind === "instruction" && order.thread === thread);
    };
    return this.#worksIn(folder)
      .filter(({ task }) => task.role === "debugger" && task.checks !== undefined && builds(task.checks))
      .flatMap(({ task, runs }) =>
        runs.flatMap(({ outcome, commit, before, after, inexact, to, from, thread: whose }) =>
          outcome && whose === thread ? [{ task: task.id, outcome, at: to ?? from, ...(commit ? { commit } : {}), ...(after && after === before && !inexact ? { tree: after } : {}) }] : [],
        ),
      )
      .sort((a, b) => b.at - a.at)
      .map(({ at: _, ...said }) => said)[0];
  }

  /** @returns the threads that have a coder or debugger at work, each once; the check of a plan counts only while it has the folder */
  // TEST:extension.test.ts[threads: no more than three]
  writing(): string[] {
    const working = this.list().filter((agent) => !onlyReads(agent) && agent.state === "working");
    return [...new Set(working.flatMap(({ thread }) => thread ?? []))];
  }

  /**
   * Lists what coders and debuggers changed for threads, gone agents included.
   *
   * @returns for each run its task, its thread, the folder and the files from the top of the repository; nothing when files of a task cannot
   *   be read, because this only serves a hint
   */
  // TEST:extension.test.ts[threads: files]
  changedFor(): { task: string; thread: string; folder: string; files: string[] }[] {
    try {
      return this.#worksWhere(() => true).flatMap(({ task, runs }) =>
        runs.flatMap(({ thread, files }) => (thread && files.length ? [{ task: task.id, thread, folder: task.folder, files }] : [])),
      );
    } catch {
      return [];
    }
  }

  /**
   * Gives an agent a further instruction.
   *
   * @param id - the id of its task
   * @param instruction - the text
   * @param more - what goes with it: `gist` says the same in one sentence for the user, `title` is a new name for its task when this is
   *   another piece of work, `thread` the thread it belongs to, `plan` how a check of a plan may work, and `others` has the models it uses from this instruction on and what the user set for them, when that is
   *   not what it has. `needs` are its locks and how to look for other commanders. An agent at work keeps the locks it has and gets these as well
   * @returns the locks it has now, and those of its last instruction that it has no more, because it had come to rest
   * @throws Error when the agent is gone, when somebody else changes its folder or has one of the locks. An agent that came to rest while
   *   this was on its way does not lose its locks unnoticed: they are claimed anew, and when somebody has them by now nothing is sent
   */
  // TEST:crew.test.ts[news, one writer, review], extension.test.ts[reuse, presets], locks.test.ts[send, steered]
  async send(id: string, instruction: string, more: { gist?: string; title?: string; thread?: string; plan?: PlanMode; others?: { models: Choice[]; set: Choice[] }; needs?: Needs } = {}): Promise<{ held: string[]; dropped: string[] }> {
    const { gist, title, thread, plan, others, needs } = more;
    this.canSend(id);
    const folder = this.#here(id);
    if (holdsIn(plan)) this.oneWriter(folder.task().folder, id);
    /** Whether it is in a run of the commander, into which this is steered. */
    const inRun = () => onInstruction(folder.notes(), folder.orders());
    // Before the first wait: this is what the commander goes by.
    const joined = inRun();
    const { returned } = folder.task();
    const brief = await this.#brief(folder.task(), returned ? reopenedText(instruction, returned.remade) : instruction, thread, plan);
    const before = folder.task();
    const { role, planCheck, locks: had = [], folder: place } = before;
    const holds = holdsIn(plan);
    const writes = !onlyReads({ role, ...(planCheck ? { planCheck } : {}), ...holds });
    /** What it needs as things stand: a run of the user that goes on with an instruction has the old locks only until it ends. */
    const needed = () => [...new Set([...(joined || locksCount(folder, before) ? had : []), ...(needs?.locks ?? [])])];
    let locks = needed();
    /** Whether they are written down. From then on they stay as they are, because others see them. */
    let written = false;
    noteRoot(this.#parts.env, this.#place);
    await claim({
      look: () => {
        // It may come to rest before the claim is written. Then what it had could be somebody else's by now, the folder as well.
        const steered = joined && inRun();
        if (!written) locks = needed();
        const wanted = steered ? locks.filter((lock) => !had.includes(lock)) : locks;
        return this.#inTheWay(wanted, thread, writes && !steered ? { folder: place, others: needs?.others } : undefined, folder);
      },
      take: () => {
        locks = needed();
        folder.save({ ...before, locks, claiming: claimNow(holds) });
        written = true;
      },
      giveBack: () => {
        folder.save(before);
        written = false;
      },
    });
    try {
      const { claiming } = folder.task();
      const { returned: _, ...told } = before;
      const now = { ...told, ...(title ? { title } : {}), ...(others ? { ...others, began: before.began ?? before.models[0]!.model } : {}) };
      folder.save({ ...now, locks, ...(claiming ? { claiming } : {}) });
      folder.order({ kind: "instruction", at: Date.now(), ...brief, ...(gist ? { gist } : {}), ...(thread ? { thread } : {}), ...(others ? { models: others.models } : {}) });
    } catch (error) {
      folder.save(before);
      throw error;
    }
    unclaim(folder);
    return { held: locks, dropped: had.filter((lock) => !locks.includes(lock)) };
  }

  /**
   * Decides about a tool call of an agent that waits.
   *
   * @param id - the id of its task
   * @param question - the number of the question
   * @param allow - whether this one call may run
   * @param reason - why not, for the agent
   * @param further - whether further calls like it may run as well until the next instruction; it counts only where the question offers that
   * @returns the numbers of its other questions that wait for an answer still
   * @throws Error when the agent is gone or does not wait for this question, or when it is a planner that would change files beside
   *   another agent
   */
  // TEST:crew.test.ts[question, several questions]
  answer(id: string, question: number, allow: boolean, reason?: string, further = false): number[] {
    const folder = this.#here(id);
    const waiting = openQuestions(folder.notes());
    const open = waiting.find(({ id }) => id === question);
    if (!open) {
      throw new Error(`${id} does not wait for an answer to question ${question}. Look with task_report.`);
    }
    if (allow && open.writes) this.oneWriter(folder.task().folder, id);
    folder.answer({ id: question, allow, ...(reason ? { reason } : {}), ...(allow && further && open.repeat ? { further: true } : {}) });
    // The agent notes an answer a moment later than it is given.
    const given = new Set(folder.answers().map((answer) => answer.id));
    return waiting.flatMap((each) => (given.has(each.id) ? [] : [each.id]));
  }

  /**
   * Lists the tool-call question numbers of an agent that have not been answered yet, checking `answers.jsonl` as well because the worker
   * logs an answer a moment later than the commander writes it.
   *
   * @param id - the id of its task
   * @returns the waiting question numbers, the oldest first; empty when the agent is gone or not working
   */
  // TEST:crew.test.ts[question], extension.test.ts[question reminder]
  unansweredAsks(id: string): number[] {
    const folder = this.#find(id);
    const agent = factsOfTask(folder);
    if (!agent.asks?.length) return [];
    const given = new Set(folder.answers().map((answer) => answer.id));
    return agent.asks.flatMap(({ id }) => (given.has(id) ? [] : [id]));
  }

  /**
   * Tells when the user last typed into the pane of an agent.
   *
   * @param id - the id of its task
   * @returns a number that grows each time; -1 when it never happened
   */
  // TEST:extension.test.ts[typed once]
  typedAt(id: string): number {
    return this.#find(id).notes().findLastIndex(({ kind }) => kind === "user");
  }

  /**
   * Makes sure that an agent can be given an instruction now, so that nobody is asked anything about one that cannot be given.
   *
   * @param id - the id of its task
   * @throws Error when the agent is gone or another agent is changing its folder
   */
  // TEST:crew.test.ts[one writer]
  canSend(id: string): void {
    const { role, folder, planCheck } = this.#here(id).task();
    if (role !== "planner" && !planCheck) this.oneWriter(folder, id);
  }

  /**
   * Interrupts what an agent is doing. It stays and can be given another instruction.
   *
   * @param id - the id of its task
   */
  // TEST:crew.test.ts[stop]
  interrupt(id: string): void {
    this.#here(id).order({ kind: "stop" });
  }

  /**
   * Closes an agent and its terminal.
   *
   * @param id - the id of its task
   */
  // TEST:crew.test.ts[end]
  async end(id: string): Promise<void> {
    const folder = this.#here(id);
    this.#ending.add(id);
    try {
      folder.order({ kind: "end" });
      for (const end = Date.now() + END_LIMIT; Date.now() < end; await wait(200)) {
        if (factsOfTask(folder).state === "gone") break;
      }
      const { terminal } = folder.task();
      if (factsOfTask(folder).state !== "gone" && terminal) await this.#scope.killAgent(terminal);
      this.#mark(folder, { notes: folder.notes().length, gone: true });
      keepSessionsOf(folder);
    } finally {
      this.#ending.delete(id);
    }
  }

  /**
   * Reads what an agent handed over last.
   *
   * @param id - the id of its task
   * @returns the agent, its last report, `earlier` when that report answers an instruction before the last one, the text of its plan, the
   *   tool calls that were refused since the last instruction, those that ran since then without a question because the user switched that
   *   on, with the number of older ones that are left out, what plain code saw of its changes, and what was kept before calls that threw
   *   something away
   */
  // TEST:crew.test.ts[report, review, passed], worker.test.ts[thrown away, let through]
  report(id: string): Changes & {
    agent: AgentFacts;
    report?: Report;
    earlier?: true;
    plan?: string;
    refused: { tool: string; reason: string }[];
    passed?: { tool: string; what: string; reason: string }[];
    passedBefore?: number;
    kept?: Omit<Kept, "call">[];
  } {
    const folder = this.#find(id);
    const notes = folder.notes();
    const orders = folder.orders();
    const round = notes.slice(lastInstruction(notes, orders) + 1);
    const report = notes.findLast((note) => note.kind === "report")?.report;
    const earlier = report !== undefined && (waits(notes, orders) || !round.some((note) => note.kind === "report"));
    const refused = round.flatMap((note) => (note.kind === "refused" ? [{ tool: note.tool, reason: note.reason }] : []));
    const passed = round.flatMap((note) => (note.kind === "passed" ? [{ tool: note.tool, what: note.what.slice(0, PASSED_WHAT), reason: note.reason.slice(0, PASSED_WHAT) }] : []));
    const older = passed.length - PASSED_CALLS;
    const { plan: file } = folder.task();
    const plan = file && existsSync(file) ? readFileSync(file, "utf8").slice(0, LONGEST_PLAN) : undefined;
    const facts = { agent: factsOfTask(folder), ...(report ? { report } : {}), ...(earlier ? { earlier } : {}), ...(plan ? { plan } : {}) };
    const kept = folder
      .kept()
      .slice(-KEPT_CALLS)
      .map(({ call: _call, what, refs, ...held }) => ({ ...held, what: what.slice(0, KEPT_WHAT), refs: refs.slice(0, KEPT_REFS) }));
    return { ...facts, ...this.#told(folder.task()), refused, ...(passed.length ? { passed: passed.slice(-PASSED_CALLS) } : {}), ...(older > 0 ? { passedBefore: older } : {}), ...(kept.length ? { kept } : {}) };
  }

  /**
   * Reads the screen of an agent.
   *
   * @param id - the id of its task
   * @returns the text
   */
  async read(id: string): Promise<string> {
    const { terminal } = this.#here(id).task();
    return this.#scope.readAgent(terminal ?? "");
  }

  /**
   * Collects what happened since the last call and remembers that it was told. The file of the task keeps from where on until `delivered`
   * says for each piece of news that it reached the model.
   *
   * @param minutes - how long an agent may work on one instruction
   * @returns the agents that came to rest, are gone, or take too long. A rest after a run the user began is not news: the user was there.
   */
  // TEST:crew.test.ts[news, look between, late], worker.test.ts[user first]
  news(minutes: number): News[] {
    return this.#open().flatMap((folder): News[] => {
      try {
        const found = this.#newsOf(folder, minutes);
        for (const news of found) this.#untold.get(news.agent.task)!.at(-1)!.news = news;
        return found;
      } catch {
        // One task that cannot be read must not take the news of the others with it, which count as told by then. `list` reads
        // the same files and says what is wrong.
        return [];
      }
    });
  }

  /**
   * News that was on its way stands in the conversation of the commander now. Older news of the same agent can still be on its way: what
   * wakes nobody overtakes what waits for the end of a turn. The file goes on from the oldest that is left.
   *
   * @param news - the news, as `news` returned it
   */
  // TEST:crew.test.ts[untold]
  delivered(news: News): void {
    const { task: id } = news.agent;
    const waiting = this.#untold.get(id) ?? [];
    const at = waiting.findIndex((each) => each.news === news);
    if (at < 0) return;
    waiting.splice(at, 1);
    try {
      const folder = this.#find(id);
      this.#mark(folder, folder.seen());
    } catch {
      // Its files are gone by now, or cannot be read. Then the news comes once more, which is better than never.
    }
  }

  /**
   * Goes back to before the news that a commander collected and that is not known to have reached its model, so that `news` finds it again.
   * It is for the beginning of a conversation: what is on its way to another one never arrives.
   */
  // TEST:crew.test.ts[untold], extension.test.ts[undelivered]
  takeBack(): void {
    this.#untold.clear();
    for (const folder of TaskFolder.all(this.#place)) {
      const { untold } = folder.seen();
      if (untold) folder.markSeen(untold);
    }
  }

  /**
   * Writes how far the commander got with a task.
   *
   * @param folder - the files of the task
   * @param seen - how far it got
   * @param before - given when this look found news: how far it had got before that
   */
  #mark(folder: TaskFolder, seen: Seen, before?: Seen): void {
    const id = basename(folder.path);
    const { untold: _, goneAt: __, ...now } = seen;
    if (before) {
      const { untold: _, goneAt: __, ...from } = before;
      this.#untold.set(id, [...(this.#untold.get(id) ?? []), { from }]);
    }
    const untold = this.#untold.get(id)?.[0]?.from;
    const goneAt = now.gone ? { goneAt: folder.seen().goneAt ?? Date.now() } : {};
    folder.markSeen({ ...now, ...goneAt, ...(untold ? { untold } : {}) });
  }

  /** Collects what happened in one task since the last call, see `news`. */
  #newsOf(folder: TaskFolder, minutes: number): News[] {
    const { id } = folder.task();
    if (this.#ending.has(id) || this.#starting.has(id)) return [];
    const seen = folder.seen();
    const notes = folder.notes();
    const fresh = notes.slice(seen.notes);
    const agent = factsOfTask(folder);
    const gone = agent.state === "gone";
    const orders = folder.orders();
    const began = lastInstruction(notes, orders);
    const taken = notes[began] as Extract<Note, { kind: "took" }> | undefined;
    // Only the commander's own instruction can be late: a run of the user after it has ended is not.
    const owed = began > notes.findLastIndex((note) => note.kind === "rest");
    if (agent.state === "working" && owed && taken && seen.late !== taken.order && Date.now() - taken.at > minutes * 60_000) {
      // Told once per instruction. The notes stay unread, so that what comes next is still news.
      this.#mark(folder, { ...seen, late: taken.order }, seen);
      return [{ agent, late: minutes }];
    }
    // Its commander died before it wrote the instruction, so no pi was started: with one the agent does not count as gone yet. It is told
    // only after a minute, because what is marked as gone never comes back.
    const { claiming } = folder.task();
    if (gone && !seen.gone && claiming && Date.now() - claiming.at < COMING_UP && !sinceOpened(notes).length) return [];
    if (fresh.length === 0 && !gone) return [];
    const questions = (agent.asks ?? []).flatMap(({ id }) => (fresh.some((note) => note.kind === "ask" && note.question.id === id) ? [id] : []));
    const restAt = notes.findLastIndex((note) => note.kind === "rest" && note.why !== "user");
    const rest = restAt >= seen.notes ? (notes[restAt] as Extract<Note, { kind: "rest" }>) : undefined;
    // With more work of the commander under way the agent comes to rest again. That the user took over in the meantime is no such
    // work: the result of the commander's instruction is told now, or it would never be.
    const nothing = !questions.length && !gone && (!rest || began > restAt || waits(notes, orders));
    // Written at once with the place to go back to, so that nothing can come in between.
    this.#mark(folder, { ...seen, notes: notes.length, gone }, nothing ? undefined : seen);
    if (gone) keepSessionsOf(folder);
    if (nothing) return [];
    if (questions.length) return [{ agent, questions }];
    // A worker writes its report, what it changed and its rest apart. A look in between saw the first of them and had nothing to tell
    // yet, so the part of this run that was seen before belongs to the news as well.
    const runs = Math.max(began, notes.slice(0, seen.notes).findLastIndex((note) => note.kind === "rest")) + 1;
    const untold = notes.slice(Math.min(seen.notes, runs));
    const report = untold.findLast((note) => note.kind === "report")?.report;
    if (gone && !rest && !report && this.#isOver(folder, notes, orders)) return [{ agent, finished: true }];
    // The news tells how the commander's own work ended, not what the user did there afterwards.
    const ended =
      gone || !rest
        ? agent
        : {
            ...agent,
            state: rest.why,
            ...(rest.why === "report" && report ? { outcome: report.outcome } : {}),
            ...(rest.error ? { error: rest.error } : {}),
          };
    const { unchecked, discarded, touched, undecided, wrote } = this.#told(folder.task());
    // A run that failed or was interrupted left no finished change to decide about.
    const finished = rest?.why === "report" || rest?.why === "silent";
    const seenBy = {
      ...(unchecked ? { unchecked: true } : {}),
      ...(discarded ? { discarded } : {}),
      ...(touched ? { touched: true } : {}),
      ...(undecided && finished ? { undecided } : {}),
      ...(wrote && untold.some((note) => note.kind === "after") ? { wrote } : {}),
    };
    return [{ agent: ended, ...(report ? { outcome: report.outcome } : {}), ...seenBy }];
  }

  /**
   * Tells whether the closing of an agent leaves nothing to do: it had come to rest with a report that is no failure and no question, and
   * nothing that it changed, found or has to mend waits for anybody. In doubt it does. Once the thread of a finding is over, nobody mends it any
   * more: then it waits only for a repair that was begun, and that of a reviewer as long as the change it rejected is not settled.
   *
   * @param folder - the files of its task
   * @param notes - its notes
   * @param orders - its orders
   * @returns whether nothing is left
   */
  // TEST:crew.test.ts[closed, finished]
  #isOver(folder: TaskFolder, notes: Note[], orders: Order[]): boolean {
    const task = folder.task();
    const last = (kind: Note["kind"]) => notes.findLastIndex((note) => note.kind === kind);
    const rest = notes[last("rest")] as Extract<Note, { kind: "rest" }> | undefined;
    if (claimRuns(task) || waits(notes, orders) || !rest || rest.error || (rest.why !== "report" && rest.why !== "user")) return false;
    if (Math.max(lastInstruction(notes, orders), last("busy"), last("ask")) > last("rest") || last("report") < lastInstruction(notes, orders)) return false;
    const outcome = (notes[last("report")] as Extract<Note, { kind: "report" }> | undefined)?.report.outcome;
    const debugs = task.role === "debugger";
    /** The one whose work may still have to be mended. What a reviewer finds is about a check of a debugger. */
    const author = debugs ? (task.reviewer ? undefined : task.checks) : task.id;
    if (outcome !== "done" && (outcome !== "rejected" || !debugs)) return false;
    try {
      if (outcome === "rejected" && !author) {
        const { thread } = factsOfTask(folder);
        if (!task.checks || !this.#ended(thread) || this.unchecked(task.folder).some((change) => change.task === task.checks)) return false;
      }
      const { unchecked, discarded, undecided } = this.#changes(task);
      return !unchecked && !discarded && !undecided && !(author && this.#toMend(author, debugs ? task.id : undefined));
    } catch {
      return false;
    }
  }

  /**
   * Tells whether a rejection of some work still stands (`standing`), and the work was not mended in its thread since or nobody decided about a
   * check of the repair. What was passed, mended or decided in one thread, or in none, says nothing about another. For the debugger
   * that found it, it stands no more once the thread is over, unless the work was changed since and nobody decided about that, or its author
   * is at work.
   *
   * @param id - the id of the task whose work was checked
   * @param by - the debugger whose rejections count; those of all when it is missing
   * @returns whether one stands
   */
  // TEST:crew.test.ts[closed, finished]
  #toMend(id: string, by?: string): boolean {
    const author = TaskFolder.find(this.#place, id);
    const found = standing(author?.task() ?? {}, author?.orders() ?? [], this.#checksOf(id));
    return found.some(({ by: whose, thread }) => {
      if (by && whose !== by) return false;
      if (!author) return true;
      /** When the work was last rejected there, by whomever. */
      const { at } = found.findLast((other) => other.thread === thread)!;
      const mended = saidBy(id, author.notes(), author.orders()).some((said) => said.outcome === "done" && said.asked > at && covers(said.thread, thread));
      if (!mended && !(by && this.#ended(thread) && factsOfTask(author).state !== "working")) return true;
      const task = author.task();
      return task.role === "coder" && this.#undecided(task, this.#worksIn(task.folder), thread) !== undefined;
    });
  }

  /** Lists what all debuggers said that were to check a task. */
  #checksOf(id: string): Said[] {
    return TaskFolder.all(this.#place).flatMap((folder): Said[] => {
      const { id: by, role, checks } = folder.task();
      return role === "debugger" && checks === id ? saidBy(by, folder.notes(), folder.orders()) : [];
    });
  }

  /**
   * Counts the reports that say `failed` or `rejected`, and the runs that ended without a report, that no check has cleared. A check
   * that passed clears the earlier ones of its own folder. They are counted for each work, which is the task of a coder or planner with
   * the debuggers that check it: two agents that each had to correct something are not one that goes round in circles. The count over
   * the whole space is there because a new task or a new worktree would start the other one again.
   *
   * What a reviewer finds is about a check that a debugger added and not about the work. It counts for that debugger alone, and not in
   * the space.
   *
   * A debugger says `done` also when it found the cause of a failure, and that mends nothing. So its `done` clears only when the work
   * it checks was reported as done, and a rejection only when that work was handed in again after it. Otherwise a commander could go
   * from a failure to its cause and back for ever without the user being asked. A plan that passes mends nothing either, so it clears only
   * the failures of its planner and those of the debuggers that looked at it. A coder's work that was handed in again and that the
   * commander then left unchecked has its earlier failures cleared as well: the commander judged the repair, and the user saw the reason.
   *
   * What passes in one thread says nothing about another one that goes on, so it does not clear that one's failures, and it is measured
   * against what the work reported in that same thread. A check without a thread clears none of a thread that goes on.
   *
   * @param since - the time from which on they count, in milliseconds: when the user last said something
   * @param about - the task whose work is to go on; without it the work with the most failures counts
   * @param live - the threads that are not over. The failures of any other one can be cleared by every check, because its own never come
   * @returns the numbers
   */
  // TEST:crew.test.ts[rounds, threads: a check]
  failedRounds(since: number, about?: string, live: string[] = []): Failures {
    const reports = TaskFolder.all(this.#place)
      .flatMap((task) => {
        const { id, role, folder, reviewer, checks, skipped } = task.task();
        const checked = role === "debugger" ? checks : undefined;
        const from = { id, role, checked, work: checked ?? id, reviewer: reviewer === true, folder };
        const orders = task.orders();
        /** The thread of the instruction it works on, while its notes are gone through. */
        let thread: string | undefined;
        const said = task.notes().flatMap((note) => {
          if (note.kind === "took" && orders[note.order]?.kind === "instruction") thread = orders[note.order]!.thread;
          if (note.kind === "report") return [{ ...from, thread, at: note.at, outcome: note.report.outcome }];
          // Stopping without a report, although it was asked for one, is no result: the task counts as failed.
          if (note.kind === "rest" && note.why === "silent") return [{ ...from, thread, at: note.at ?? 0, outcome: "failed" as const }];
          return [];
        });
        return [...said, ...(skipped === undefined ? [] : [{ ...from, thread: undefined, at: skipped, outcome: "skipped" as const }])];
      })
      .sort((a, b) => a.at - b.at);
    /** The reports so far, also from before `since`: work that was done then can be checked now. */
    const before: typeof reports = [];
    /** The failures of each folder that are still open. */
    const open = new Map<string, typeof reports>();
    for (const report of reports) {
      const { id, checked, folder, at, outcome, reviewer } = report;
      if (outcome !== "skipped") before.push(report);
      if (at <= since) continue;
      const failures = open.get(folder) ?? [];
      /** The last report of the work that this is about. One that was skipped has no thread of its own, so the last one of all counts. */
      const work = before.findLast((each) => each.id === (outcome === "skipped" ? id : checked) && sharesThread(each, report.thread));
      /** Whether a failure belongs to another thread that goes on. */
      const apart = (each: (typeof reports)[number]) =>
        !(outcome === "skipped" ? sharesThread(each, work?.thread) : covers(report.thread, each.thread)) && live.includes(each.thread!);
      if (outcome === "skipped") {
        if (work?.outcome === "done") open.set(folder, failures.filter((each) => each.work !== id || each.at > work.at || apart(each)));
      } else if (isFailure(outcome)) open.set(folder, [...failures, report]);
      else if (outcome === "done" && reviewer) open.set(folder, failures.filter((each) => !each.reviewer || each.work !== checked));
      else if (outcome === "done" && work?.outcome === "done") {
        /** Whether a failure is one that this check can clear. */
        const about = (each: (typeof reports)[number]) => work.role !== "planner" || each.id === work.id || each.checked === work.id;
        open.set(folder, failures.filter((each) => !about(each) || apart(each) || (each.outcome === "rejected" && each.at > work.at)));
      }
    }
    const failures = [...open.values()].flat();
    const counts = new Map<string, number>();
    for (const { work } of failures) counts.set(work, (counts.get(work) ?? 0) + 1);
    const [task, work] = about === undefined ? ([...counts].sort((a, b) => b[1] - a[1])[0] ?? []) : [about, counts.get(about)];
    return { work: work ?? 0, ...(work ? { task: task! } : {}), all: failures.filter(({ reviewer }) => !reviewer).length };
  }

  /**
   * Removes the files of agents that are gone for long. They are looked through every second, so they must not pile up. Their
   * conversations are kept: one that could not be moved when its agent ended is moved now.
   */
  // TEST:crew.test.ts[prune]
  prune(): void {
    for (const folder of TaskFolder.all(this.#place)) {
      if (!folder.seen().gone) continue;
      keepSessionsOf(folder);
      // Somebody may have gone on with an old task yesterday. Only one that never rested is as old as its beginning.
      if (Date.now() - (factsOfTask(folder).rested ?? folder.task().since) > KEEP) folder.remove();
    }
  }

  /**
   * Makes sure that only one agent at a time changes a folder, whatever the model decided. Whoever works in a submodule of it or in the
   * project around it is in the way as well, whoever works in another submodule beside it is not. One that rests is not in the way: a debugger
   * checks the work of a coder in the same folder while the coder waits. A planner is only while a call runs that was allowed to change
   * files, and a debugger that checks a plan only while it has the folder.
   *
   * @param folder - the folder
   * @param self - the id of a task that does not count
   * @throws Error when somebody is changing it
   */
  // TEST:crew.test.ts[one writer, submodules]
  oneWriter(folder: string, self?: string): void {
    const other = this.list().find(
      (agent) =>
        agent.state === "working" && agent.task !== self && overlap(agent.folder, folder) &&
        (!onlyReads(agent) || (agent.role === "planner" && changesNow(this.#find(agent.task)))),
    );
    if (other) throw new Error(`${other.task} (${other.title}) is working in ${other.folder}. Wait for its report, or interrupt it first.`);
  }

  /** Reads what was done in a folder, gone agents included: what a debugger wrote stays when it leaves. */
  #worksIn(folder: string): Work[] {
    return this.#worksWhere((other) => other === folder);
  }

  /** The same for every folder that fits. */
  #worksWhere(fits: (folder: string) => boolean): Work[] {
    return TaskFolder.all(this.#place).flatMap((each) => {
      const task = each.task();
      // What a planner was allowed to change is no work to check, so its files are not read: a broken one of them is not in the way.
      if (task.role === "planner" || !fits(task.folder)) return [];
      return [{ task, runs: runsOf(each.notes(), each.orders()), gone: factsOfTask(each).state === "gone" }];
    });
  }

  /**
   * The same as `#changes`, for telling: a task of the folder that cannot be read must not hide the news or the report of another
   * one. Nothing is let through by this, because the check before a coder reads the same files and fails with their error.
   */
  #told(task: Task): Changes {
    try {
      return this.#changes(task);
    } catch {
      return {};
    }
  }

  /**
   * Finds what a coder changed that waits for the commander's decision, among what was done in its folder.
   *
   * @param task - the task of the coder
   * @param all - what was done in its folder
   * @param only - a thread, when only what was changed and decided in that one counts
   * @param from - holds the thread from which the work for others is named; that of the coder when it is left out
   * @returns the change, or nothing when nothing waits
   */
  #undecided(task: Task, all: Work[], only?: string, from?: { thread?: string }): Undecided | undefined {
    const work = all.find((each) => each.task.id === task.id);
    if (!work) return undefined;
    const author = only ? { ...work, runs: work.runs.filter((run) => sharesThread(run, only)) } : work;
    const kept = this.#find(task.id);
    const orders = kept.orders();
    const given = orders.filter((order) => order.kind === "instruction");
    /** The thread of the instruction it works on, while its notes are gone through. */
    let thread: string | undefined;
    const finished = kept.notes().flatMap((note) => {
      const order = note.kind === "took" ? orders[note.order] : undefined;
      if (order?.kind === "instruction") thread = order.thread;
      return note.kind === "rest" && (note.why === "report" || note.why === "silent") && sharesThread({ thread }, only) ? [{ at: note.at ?? 0, thread }] : [];
    });
    const skips = skipsOf(task, given);
    /** When a debugger was asked to look at this work, each with the thread of that instruction. */
    const looks: { at: number; thread?: string }[] = [];
    /** The thread the coder is in. What a debugger found in another one is no judgement about the work in this one. */
    const current = given.at(-1)?.thread;
    /** The thread the coder was in at a time, if any. */
    const coderIn = (time: number) => given.findLast(({ at = 0 }) => at <= time)?.thread;
    /** Whether an instruction to a debugger was about this work: it may have been sent on to another thread than the coder was in then. */
    const about = ({ at = 0, thread }: Order) => covers(thread, only) && covers(thread, coderIn(at));
    /** What a debugger said last about this work in the present thread. */
    let said: { by: string; at: number; outcome: Report["outcome"] } | undefined;
    /** The debugger that judged this work last in the present thread, among those that are still open. */
    let open: { by: string; at: number } | undefined;
    for (const other of TaskFolder.all(this.#place)) {
      const { id, role, checks } = other.task();
      if (role !== "debugger" || checks !== task.id) continue;
      const orders = other.orders();
      /** The instruction it works on, while its notes are gone through. */
      let on: Order | undefined;
      const notes = other.notes();
      const reports = notes.flatMap((note) => {
        if (note.kind === "took" && orders[note.order]?.kind === "instruction") on = orders[note.order];
        return note.kind === "report" && (!on || about(on)) ? [{ ...note, asked: on?.at ?? note.at, thread: on?.thread, here: covers(on?.thread, current) }] : [];
      });
      const report = reports.findLast(({ here }) => here);
      if (report && report.at > (said?.at ?? 0)) said = { by: id, at: report.at, outcome: report.report.outcome };
      const { state } = factsOfTask(other);
      const judged = reports.findLast(({ here, report: { outcome } }) => here && (outcome === "done" || outcome === "rejected"));
      if (state !== "gone" && judged && judged.at > (open?.at ?? 0)) open = { by: id, at: judged.at };
      // A debugger counts for what it reported on, as it was when it was asked. While it works, also when it waits for an answer or
      // changes its model, it counts as well for what it was asked since it last came to rest or was opened again. For a check that
      // was cut off before nobody looked, whatever it does now.
      const cut = notes.findLastIndex((note) => note.kind === "rest" || note.kind === "reopened");
      const now = state === "working" ? orders.slice(nextOrder(notes.slice(0, cut + 1))) : [];
      const asked = now.flatMap((order) => (order.kind === "instruction" && about(order) ? [{ at: order.at ?? 0, thread: order.thread }] : []));
      looks.push(...reports.map(({ asked: at, thread }) => ({ at, thread })), ...asked);
    }
    /**
     * Whether a look decides about what was done in a thread, or in none: when it was for that thread, or for the one the coder was in then,
     * because what the coder left elsewhere goes along with it. One for any other thread, or for none, says nothing about a thread.
     */
    const settles = (look: { at: number; thread?: string }, thread?: string) => !thread || look.thread === thread || (look.thread !== undefined && look.thread === coderIn(look.at));
    /** When the commander last decided about what was done in a thread, or in none. */
    const decided = (thread?: string) =>
      Math.max(0, ...skips.filter((skip) => covers(skip.thread, only)).map(({ at }) => at), ...looks.filter((look) => settles(look, thread)).map(({ at }) => at));
    const ends = finished.filter((end) => end.at > decided(end.thread)).map(({ at }) => at);
    const left = undecidedOf(author, ends, author.runs.length ? decided : 0);
    const own = from ? from.thread : current;
    const others = new Set([...author.runs, ...finished].flatMap(({ thread }) => (thread && thread !== own ? [thread] : [])));
    const elsewhere = [...others].flatMap((thread) => {
      const runs = author.runs.filter((run) => run.thread === thread);
      // Only without git, where there are no runs at all, does the end of one stand for a change.
      const stops = author.runs.length ? [] : finished.filter((end) => end.thread === thread && end.at > decided(thread)).map(({ at }) => at);
      const part = undecidedOf({ ...author, runs, gone: true }, stops, runs.length ? decided : 0);
      return part ? [{ thread, files: part.files }] : [];
    });
    const change = left && { ...left, ...(elsewhere.length ? { elsewhere, ...(current ? {} : { apart: true as const }) } : {}) };
    // After a decision to leave the check out the coder went on to something else.
    const repairs = said?.outcome === "rejected" && !skips.some((skip) => skip.at >= said!.at && covers(skip.thread, current));
    const askIn = current && !this.#parts.only?.(current) ? { askIn: current } : {};
    if (change && repairs) return { ...change, rejectedBy: said!.by, ...askIn };
    return change && open ? { ...change, checkedBy: open.by, ...askIn } : change;
  }

  /** Finds what plain code saw of the changes of a task that somebody has to act on. */
  #changes(task: Task): Changes {
    const { id, role, folder, reviewer } = task;
    if (role === "planner") {
      const kept = this.#find(id);
      const wrote = undecidedOf({ task, runs: runsOf(kept.notes(), kept.orders()), gone: factsOfTask(kept).state === "gone" }, [], 0);
      return wrote ? { wrote } : {};
    }
    const all = this.#worksIn(folder);
    const runs = all.find(({ task }) => task.id === id)?.runs ?? [];
    if (role === "coder") {
      const touched = touchedChecks(runs, all.filter(({ task }) => task.role === "debugger" && !task.reviewer));
      const undecided = this.#undecided(task, all);
      return { ...(touched.length ? { touched } : {}), ...(undecided ? { undecided } : {}) };
    }
    const unchecked = this.unchecked(folder).filter((change) => change.task === id);
    const last = runs.at(-1);
    const discarded = reviewer && last?.after !== undefined && last.before !== last.after;
    return { ...(unchecked.length ? { unchecked } : {}), ...(discarded ? { discarded } : {}) };
  }

  /**
   * Adds to an instruction what plain code knows: a debugger that checks a plan learns where it is, a reviewer what to judge, and a coder
   * which checks of a debugger it must leave as they are.
   *
   * @param task - the task of the agent
   * @param instruction - the text of the commander
   * @param thread - the thread the instruction belongs to, if any
   * @param plan - for a debugger that checks a plan, how it may work
   * @returns the text; for a reviewer the changes its report is about, and whether the folder is held for the run
   */
  async #brief(
    { role, folder, checks, reviewer, readOnly, planCheck }: Pick<Task, "role" | "folder" | "checks" | "reviewer" | "readOnly" | "planCheck">,
    instruction: string,
    thread?: string,
    plan?: PlanMode,
  ): Promise<Brief> {
    // The author may be gone for so long that its files were removed.
    const author = checks ? TaskFolder.find(this.#place, checks)?.task() : undefined;
    if (author?.role === "planner" && author.plan) {
      const text = `The plan to check is in ${author.plan}. Its planner corrects it: change neither the plan nor the project, and add no test.${planCheck ? ` ${modeText(plan)}` : ""}`;
      return { text: `${instruction}\n\n${text}`, ...holdsIn(plan) };
    }
    // The planner and its plan are gone, and the rule is the same.
    if (planCheck) return { text: `${instruction}\n\n${modeText(plan)}`, ...holdsIn(plan) };
    if (reviewer) {
      const changes = this.unchecked(folder).filter((change) => change.task === checks && change.after);
      const commands = changes.map(commandFor);
      const text = changes.length ? `${instruction}\n\nThe changes to judge, as git shows them:\n${commands.join("\n")}` : instruction;
      return { text, reviews: changes.map(({ key }) => key) };
    }
    if (readOnly) {
      return { text: `${instruction}\n\nThis folder is not under git, so nobody could check a change: you have no tool to edit files. Change none by other means.` };
    }
    if (role !== "coder") return { text: instruction };
    const made = this.#worksIn(folder)
      .filter(({ task }) => task.role === "debugger" && !task.reviewer)
      // The checks of another thread are not for this coder to commit.
      .flatMap(({ runs }) => runs.filter((run) => sharesThread(run, thread)).flatMap((run) => run.files));
    const open = await this.#scope.uncommitted(folder, [...new Set(made)]);
    if (!open.length) return { text: instruction };
    const note =
      "A debugger added or changed checks in these files, which are not committed yet (paths from the top of the repository): " +
      `${open.map((file) => JSON.stringify(file)).join(", ")}. Make the checks pass without changing or removing them; when one is ` +
      "wrong, report a question. Commit them with your change.";
    return { text: `${instruction}\n\n${note}` };
  }

  /** The tasks whose agent is not known to be gone. */
  #open(): TaskFolder[] {
    return TaskFolder.open(this.#place);
  }

  /** Finds a task by its id. */
  #find(id: string): TaskFolder {
    const folder = TaskFolder.find(this.#place, id);
    if (!folder) throw new Error(`There is no task ${id}.`);
    return folder;
  }

  /** Finds a task whose agent is still there. */
  #here(id: string): TaskFolder {
    const folder = this.#find(id);
    if (factsOfTask(folder).state === "gone") throw new Error(`The agent of ${id} is gone. Open it again with agent_reopen, or start a new one.`);
    return folder;
  }
}

/**
 * Reads what the files of a task say about its agent. They are enough: no backend is asked, so this works for the tasks of every space.
 *
 * @param folder - the files of the task
 * @returns the facts of the agent
 */
// TEST:crew.test.ts[news], neighbors.test.ts[neighbors]
export function factsOfTask(folder: TaskFolder): AgentFacts {
  const task = folder.task();
  const notes = folder.notes();
  const last = <K extends Note["kind"]>(kind: K) => notes.findLast((note) => note.kind === kind) as Extract<Note, { kind: K }> | undefined;
  const lastAt = (kind: Note["kind"]) => notes.findLastIndex((note) => note.kind === kind);
  const failedModels = notes.flatMap((note) => (note.kind === "model" && !note.back ? [note.after] : []));
  const orders = folder.orders();
  const thread = orders.findLast((order) => order.kind === "instruction")?.thread;
  const rest = last("rest");
  // Whether it is there is told only by what was noted since it was last opened.
  const now = sinceOpened(notes);
  const nowAt = (kind: Note["kind"]) => now.findLastIndex((note) => note.kind === kind);
  // An instruction that is about to be given counts as work: whoever looks must not begin beside it.
  const claimed = claimRuns(task);
  const gone = isGone(folder, task, notes);
  const working = claimed || !rest || inWork(notes, orders);
  const state = gone ? "gone" : working ? "working" : rest.why;
  const report = last("report")?.report;
  const asks = openQuestions(notes);
  // An agent that was opened again began with the first model once more.
  const model = (now[nowAt("model")] as Extract<Note, { kind: "model" }> | undefined)?.model ?? task.began ?? task.models[0]!.model;
  const level = levelOf(folder, model, last("reopened")?.at);
  return {
    task: task.id,
    role: task.role,
    title: task.title,
    ...(thread ? { thread } : {}),
    terminal: task.terminal ?? "",
    folder: task.folder,
    model,
    ...(level ? { level } : {}),
    failedModels,
    ...(task.plan ? { plan: task.plan } : {}),
    ...(task.checks ? { checks: task.checks } : {}),
    ...(task.reviewer ? { reviewer: true } : {}),
    ...(task.planCheck ? { planCheck: true, ...(working && !gone && (claimed && task.claiming?.holds ? true : holdsFolder(notes, orders)) ? { holds: true } : {}) } : {}),
    ...(task.startCommit ? { startCommit: task.startCommit } : {}),
    state,
    ...(state === "report" && report ? { outcome: report.outcome } : {}),
    // An agent whose guard failed closes itself right after this rest, so the reason has to be told of one that is gone as well.
    ...((state === "error" || (gone && nowAt("rest") > nowAt("busy"))) && rest?.error ? { error: rest.error } : {}),
    ...(state !== "working" && rest?.at ? { rested: rest.at } : {}),
    ...(rest?.context ? { context: rest.context } : {}),
    // Only a new instruction makes the pane the commander's again; an interrupt does not.
    userTyped: lastAt("user") > lastInstruction(notes, orders),
    ...(state === "working" && asks.length ? { asks } : {}),
  };
}

/** Tells the thinking level an agent wrote down, when it is that of this model and not from before the agent was opened again. */
// TEST:crew.test.ts[level]
function levelOf(folder: TaskFolder, model: string, opened = 0): string | undefined {
  const told = folder.level();
  return told?.model === model && told.at >= opened ? told.level : undefined;
}

/**
 * Says what is missing for ever to open a closed agent again; nothing when it is all there. A limit or a busy folder passes. With
 * `noFolder` its folder may be missing.
 */
function lostOf(kept: TaskFolder, noFolder = false): string | undefined {
  const { id, folder } = kept.task();
  if (!kept.lastSession()) return `The conversation of ${id} is not there any more.`;
  return noFolder || existsSync(folder) ? undefined : `The folder ${id} worked in is not there any more: ${folder}.`;
}

/**
 * Moves the conversations of an agent that is gone to where they are kept. The worker extension does it itself when pi closes; this is
 * for a pi that crashed or was killed. One that is still on its way out is left alone, because it may write once more.
 *
 * @param folder - the files of its task
 */
// TEST:crew.test.ts[crashed]
function keepSessionsOf(folder: TaskFolder): void {
  const started = folder.notes().findLast((note) => note.kind === "started");
  if (started && !processRuns(started.pid, started.at)) folder.keepSessions();
}

/**
 * Tells whether the folder is held for a debugger that checks a plan and is at work: its last instruction says so, and it did not come to
 * rest since. What the user begins in its pane afterwards is no part of that.
 */
// TEST:extension.test.ts[plan check]
function holdsFolder(notes: Note[], orders: Order[]): boolean {
  if (!orders.findLast((order) => order.kind === "instruction")?.holds) return false;
  return onInstruction(notes, orders);
}

/** A task without what belonged to the pi that was closed. */
function withoutPi(closed: Task): Task {
  const { terminal: _, bridge: __, began: ___, madeRoom: ____, locks: _____, claiming: ______, returned: _______, ...task } = closed;
  return task;
}

/**
 * Tells whether an agent works, or was at work when it was closed: an instruction waits for it or was taken, or a run began, and it did not
 * come to rest since.
 */
// TEST:crew.test.ts[bring back]
function inWork(notes: Note[], orders: Order[]): boolean {
  const lastAt = (kind: Note["kind"]) => notes.findLastIndex((note) => note.kind === kind);
  // An instruction that was taken after the last rest means that the run is about to begin.
  return waits(notes, orders) || lastAt("rest") < 0 || Math.max(lastAt("busy"), lastInstruction(notes, orders)) > lastAt("rest");
}

/** Tells whether an agent was opened again and did not work since: the user brought it back, and it still waits there for what comes. */
// TEST:crew.test.ts[bring back, finished]
const onlyBack = (notes: Note[]): boolean =>
  notes.findLastIndex(({ kind }) => kind === "reopened") > notes.findLastIndex(({ kind }) => kind === "rest");

/** The mark of this process on a task for which it claims something. */
const claimNow = (plan: { holds: true } | undefined): NonNullable<Task["claiming"]> => ({ pid: process.pid, at: Date.now(), ...plan });

/** Takes the mark away once the instruction is written: from then on the agent itself holds what it needs. */
function unclaim(folder: TaskFolder): void {
  // A start that failed early left no task.
  if (!existsSync(join(folder.path, "task.json"))) return;
  const { claiming: _, ...task } = folder.task();
  folder.save(task);
}

/** The part of an order that says that the folder is held. */
const holdsIn = (plan: PlanMode | undefined): { holds: true } | undefined => (plan && "holds" in plan ? { holds: true } : undefined);

/** Tells a debugger that checks a plan what it may run. */
const modeText = (plan: PlanMode | undefined): string =>
  holdsIn(plan)
    ? "Tests and builds may run: nobody else writes in this folder until you are done. Tries belong below /tmp."
    : `Only what reads runs here this time, no tests and no builds${plan && "because" in plan ? `: ${plan.because}` : ""}. Say in the report what could not be tried.`;
