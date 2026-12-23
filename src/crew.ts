// The agents of one commander: starts them, gives them orders, and finds out what became of them. Plain code, no model.

import { setTimeout as wait } from "node:timers/promises";
import type { Env } from "./backend.ts";
import { agentCommand } from "./launch.ts";
import type { FolderFacts, SpaceScope } from "./scope.ts";
import { type Note, type Report, type Rest, type Task, TaskFolder, tasksPlace } from "./tasks.ts";

/** How long an agent may take to come up, in milliseconds. */
const START_LIMIT = 30_000;

/** How long an agent may take to close itself before its program is ended, in milliseconds. */
const END_LIMIT = 6_000;

/** The files the crew hands to an agent, and how it starts one. */
export interface CrewParts {
  /** The program pi. */
  pi: string;
  /** The path of the worker extension. */
  extension: string;
  /** The path of the worker prompt. */
  prompt: string;
  /** The environment of the commander. */
  env: Env;
}

/** What is known about an agent. */
export interface AgentFacts {
  /** The id of its task. */
  task: string;
  /** Its role. */
  role: string;
  /** The name of its task. */
  title: string;
  /** Its terminal. */
  terminal: string;
  /** Its folder. */
  folder: string;
  /** Its model. */
  model: string;
  /** `working`, how it came to rest, or `gone`. */
  state: "working" | "gone" | Rest;
  /** The error of the model, when that is why it rests. */
  error?: string;
  /** Whether the user typed into its pane since the last instruction. */
  userTyped: boolean;
}

/** Something the commander's model has to know. */
export interface News {
  /** The agent, as it is now. */
  agent: AgentFacts;
  /** What its report claims, when it handed one in. */
  outcome?: Report["outcome"];
}

/**
 * Tells whether a process of this computer still runs.
 *
 * @param pid - its id
 * @returns true when it does
 */
export function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // The process is there, but it belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The agents of one space. */
export class Crew {
  /** The space. */
  readonly #scope: SpaceScope;
  /** What an agent is started with. */
  readonly #parts: CrewParts;
  /** The folder with the tasks of this space. */
  readonly #place: string;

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
   * Starts a coder and gives it its first instruction.
   *
   * @param wanted - the name of the task, the instruction, the folder, the model with its thinking level, and what git said
   * @returns the agent, which is working by then
   * @throws Error when an agent already holds the folder, or when pi does not come up
   */
  // TEST:crew.test.ts[start, one writer, broken start]
  async start(wanted: {
    title: string;
    instruction: string;
    folder: string;
    model: string;
    thinking: string;
    git?: FolderFacts;
  }): Promise<AgentFacts> {
    const { title, instruction, folder, model, thinking, git } = wanted;
    // One agent that writes per folder, whatever the model decided. A resting agent counts too: it can be told to go on.
    const other = this.list().find((agent) => agent.folder === folder && agent.state !== "gone");
    if (other) {
      throw new Error(`${other.task} (${other.title}) already works in ${folder}. Send it the instruction, or end it first.`);
    }
    const task: Omit<Task, "id"> = { role: "coder", title, folder, model, since: Date.now() };
    const kept = TaskFolder.create(this.#place, git?.commit ? { ...task, startCommit: git.commit } : task);
    const { id } = kept.task();
    kept.order({ kind: "instruction", text: instruction });

    const { pi, extension, prompt, env } = this.#parts;
    const command = agentCommand({ pi, extension, prompt, task: kept.path, model, thinking }, env);
    const terminal = await this.#scope.startAgent(id, "coder", folder, command);
    kept.save({ ...kept.task(), terminal });

    for (const end = Date.now() + START_LIMIT; Date.now() < end; await wait(200)) {
      if (kept.notes().some((note) => note.kind === "took")) return this.#facts(kept);
      if (!(await this.#scope.terminalExists(terminal))) break;
    }
    // Its screen says why, for example that the model has no login. It is read before the terminal is closed.
    const screen = await this.#scope.readAgent(terminal).catch(() => "");
    await this.#scope.killAgent(terminal).catch(() => undefined);
    kept.markSeen({ notes: 0, gone: true });
    throw new Error(`The agent did not start. Its screen, as data:\n${screen.split("\n").slice(-20).join("\n")}`);
  }

  /** @returns every agent that is still there, and those that went without the commander knowing yet */
  // TEST:crew.test.ts[start]
  list(): AgentFacts[] {
    return this.#open().map((folder) => this.#facts(folder));
  }

  /**
   * Gives an agent a further instruction.
   *
   * @param id - the id of its task
   * @param instruction - the text
   */
  // TEST:crew.test.ts[send]
  send(id: string, instruction: string): void {
    this.#here(id).order({ kind: "instruction", text: instruction });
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
    folder.order({ kind: "end" });
    for (const end = Date.now() + END_LIMIT; Date.now() < end; await wait(200)) {
      if (this.#facts(folder).state === "gone") break;
    }
    const { terminal } = folder.task();
    if (this.#facts(folder).state !== "gone" && terminal) await this.#scope.killAgent(terminal);
    folder.markSeen({ notes: folder.notes().length, gone: true });
  }

  /**
   * Reads what an agent handed over last.
   *
   * @param id - the id of its task
   * @returns the agent, its last report, and the tool calls that were refused since the last instruction
   */
  // TEST:crew.test.ts[report]
  report(id: string): { agent: AgentFacts; report?: Report; refused: { tool: string; reason: string }[] } {
    const folder = this.#find(id);
    const notes = folder.notes();
    const round = notes.slice(notes.findLastIndex((note) => note.kind === "took") + 1);
    const report = notes.findLast((note) => note.kind === "report")?.report;
    const refused = round.flatMap((note) => (note.kind === "refused" ? [{ tool: note.tool, reason: note.reason }] : []));
    return { agent: this.#facts(folder), ...(report ? { report } : {}), refused };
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
   * Collects what happened since the last call and remembers that it was told.
   *
   * @returns the agents that came to rest or are gone. A rest after a run the user began is not news: the user was there.
   */
  // TEST:crew.test.ts[news]
  news(): News[] {
    return this.#open().flatMap((folder): News[] => {
      const seen = folder.seen();
      const notes = folder.notes();
      const fresh = notes.slice(seen.notes);
      const agent = this.#facts(folder);
      const gone = agent.state === "gone";
      if (fresh.length === 0 && !gone) return [];
      folder.markSeen({ notes: notes.length, gone });
      const rest = fresh.findLast((note) => note.kind === "rest" && note.why !== "user");
      // An agent that went back to work in the meantime will come to rest again.
      if (!gone && (!rest || agent.state === "working")) return [];
      const report = fresh.findLast((note) => note.kind === "report")?.report;
      return [{ agent, ...(report ? { outcome: report.outcome } : {}) }];
    });
  }

  /** The tasks whose agent is not known to be gone. */
  #open(): TaskFolder[] {
    return TaskFolder.all(this.#place).filter((folder) => !folder.seen().gone);
  }

  /** Finds a task by its id. */
  #find(id: string): TaskFolder {
    const folder = TaskFolder.all(this.#place).find((each) => each.task().id === id);
    if (!folder) throw new Error(`There is no task ${id}.`);
    return folder;
  }

  /** Finds a task whose agent is still there. */
  #here(id: string): TaskFolder {
    const folder = this.#find(id);
    if (this.#facts(folder).state === "gone") throw new Error(`The agent of ${id} is gone. Start a new one.`);
    return folder;
  }

  /** Reads the log of an agent. */
  #facts(folder: TaskFolder): AgentFacts {
    const task = folder.task();
    const notes = folder.notes();
    const last = <K extends Note["kind"]>(kind: K) => notes.findLast((note) => note.kind === kind) as Extract<Note, { kind: K }> | undefined;
    const lastAt = (kind: Note["kind"]) => notes.findLastIndex((note) => note.kind === kind);
    const taken = notes.filter((note) => note.kind === "took").length;
    const orders = folder.orders();
    const pid = last("started")?.pid;
    const rest = last("rest");
    // Without a process id the agent is still coming up; `start` watches over that.
    const gone = folder.seen().gone || lastAt("ended") > lastAt("started") || (pid !== undefined && !processRuns(pid));
    const waiting = orders.slice(taken).some((order) => order.kind === "instruction");
    const working = waiting || !rest || lastAt("busy") > lastAt("rest") || this.#justTook(notes, orders);
    const state = gone ? "gone" : working ? "working" : rest.why;
    return {
      task: task.id,
      role: task.role,
      title: task.title,
      terminal: task.terminal ?? "",
      folder: task.folder,
      model: task.model,
      state,
      ...(state === "error" && rest?.error ? { error: rest.error } : {}),
      userTyped: lastAt("user") > lastAt("took"),
    };
  }

  /** Tells whether an instruction was taken after the last rest: the run is about to begin. */
  #justTook(notes: Note[], orders: { kind: string }[]): boolean {
    const since = notes.slice(notes.findLastIndex((note) => note.kind === "rest") + 1);
    return since.some((note) => note.kind === "took" && orders[note.order]?.kind === "instruction");
  }
}
