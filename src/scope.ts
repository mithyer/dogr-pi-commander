// The only module that builds `dgrs` calls. `dgrs` knows nothing about spaces and would act on the whole backend, so everything
// the commander sees or does goes through a SpaceScope, which is bound to one space.

import { createHash } from "node:crypto";
import { type Env, type RunDgrs, dgrsRunner, findDgrs, locate } from "./backend.ts";
import type { ClaimDoc } from "./claim.ts";
import { type Home, type PaneFacts, type World, factsOf, findHome, hasTerminal } from "./world.ts";
import { DIRECTED_LABEL, ROLE_LABEL, TASK_LABEL } from "./world.ts";

/** What git says about a folder. */
export interface FolderFacts {
  /** The commit that is checked out; missing in a repository without one. */
  commit?: string;
  /** The branch that is checked out; missing when there is none. */
  branch?: string;
  /** How many files have changes that are not committed. */
  changed: number;
}

/** One space, as its commander may use it. */
export class SpaceScope {
  /** The space. */
  readonly home: Home;
  /** The id of the commander's own terminal. */
  readonly terminal: string;
  /** Names this space among those of every backend of this computer: two backends can use the same ids. */
  readonly key: string;
  /** Runs `dgrs`. Private, so that nothing can go around the checks of this class. */
  readonly #run: RunDgrs;
  /** The terminals this process started. One that ended is no longer in the picture, but its last screen can still be read. */
  readonly #started = new Set<string>();

  /**
   * @param run - runs `dgrs shell` commands
   * @param home - the space
   * @param terminal - the id of the commander's own terminal
   * @param backend - a text that names the backend, such as the path of its socket
   */
  constructor(run: RunDgrs, home: Home, terminal: string, backend: string) {
    // The id becomes part of a document name. Dogr makes ids of this form; anything else is refused instead of escaped.
    if (!/^[A-Za-z0-9._-]+$/.test(home.space)) throw new Error("The id of this space has characters that are not supported.");
    this.#run = run;
    this.home = home;
    this.terminal = terminal;
    this.key = createHash("sha256").update(JSON.stringify([backend, home.machine, home.space])).digest("hex").slice(0, 16);
  }

  /**
   * Lists the panes of the space.
   *
   * @returns the name of the space and its panes
   */
  // TEST:scope.test.ts[status]
  async status(): Promise<{ name: string; panes: PaneFacts[] }> {
    return factsOf(await this.#world(), this.home, this.terminal);
  }

  /**
   * Tells whether a terminal still exists. Used only to find out whether the holder of an old claim is gone.
   *
   * @param terminal - the id of the terminal
   * @returns true when it is there
   */
  async terminalExists(terminal: string): Promise<boolean> {
    return hasTerminal(await this.#world(), terminal);
  }

  /**
   * Starts an agent in a new tab of the space.
   *
   * @param task - the id of its task
   * @param role - its role
   * @param folder - the folder it works in
   * @param command - the program and its arguments
   * @returns the id of its terminal
   */
  // TEST:scope.test.ts[startAgent]
  async startAgent(task: string, role: string, folder: string, command: string[]): Promise<string> {
    const labels = {
      "herdr.space": this.home.space,
      // The same form as the ids Dogr Desktop makes for a new tab.
      "herdr.tab": `tb-${Date.now().toString(16)}-${task}`,
      [DIRECTED_LABEL]: this.home.space,
      [ROLE_LABEL]: role,
      [TASK_LABEL]: task,
    };
    const named = Object.entries(labels).flatMap(([name, value]) => ["--label", `${name}=${value}`]);
    const answer = (await this.#run(["run", ...named, "--cwd", folder, "--", ...command])) as any;
    // The answer names the backend: { herdr: { machine, native } }.
    const terminal = Object.values(answer.result ?? {}).map((address: any) => address?.native)[0];
    if (typeof terminal !== "string") throw new Error("dgrs did not say which terminal it started.");
    this.#started.add(terminal);
    return terminal;
  }

  /**
   * Reads the screen of an agent.
   *
   * @param terminal - the id of its terminal
   * @returns the text without empty lines
   * @throws Error for a terminal the commander did not start
   */
  // TEST:scope.test.ts[directed]
  async readAgent(terminal: string): Promise<string> {
    if (!this.#started.has(terminal)) await this.#directed(terminal);
    const text = String(((await this.#run(["read", terminal])) as any).result?.text ?? "");
    return text
      .split("\n")
      .map((line) => line.trimEnd())
      .filter((line) => line)
      .join("\n");
  }

  /**
   * Ends the program of an agent.
   *
   * @param terminal - the id of its terminal
   * @throws Error for a terminal the commander did not start
   */
  // TEST:scope.test.ts[directed]
  async killAgent(terminal: string): Promise<void> {
    await this.#directed(terminal);
    await this.#run(["kill", terminal]);
  }

  /**
   * Asks git about a folder. The command is fixed and only reads.
   *
   * @param folder - the folder
   * @returns what git says, or undefined when the folder is in no repository
   */
  // TEST:scope.test.ts[folderFacts]
  async folderFacts(folder: string): Promise<FolderFacts | undefined> {
    const { code, stdout } = await this.#git(folder, ["status", "--porcelain=v2", "--branch"]);
    if (code !== 0) return undefined;
    const lines = stdout.split("\n").filter((line) => line);
    const head = (name: string) => lines.find((line) => line.startsWith(`# branch.${name} `))?.split(" ")[2];
    const [commit, branch] = [head("oid"), head("head")];
    return {
      ...(commit && commit !== "(initial)" ? { commit } : {}),
      ...(branch && branch !== "(detached)" ? { branch } : {}),
      changed: lines.filter((line) => !line.startsWith("#")).length,
    };
  }

  /**
   * Lists the commits and the changed files of a folder. The commands are fixed and only read.
   *
   * @param folder - the folder
   * @param from - the commit to start after; without it the last ten commits are listed
   * @returns the text git printed
   */
  // TEST:scope.test.ts[projectFacts]
  async projectFacts(folder: string, from?: string): Promise<string> {
    // Whatever stands here goes to git, where a word like --output=x writes a file.
    if (from !== undefined && !/^[0-9a-f]{7,64}$/.test(from)) throw new Error("This is not the id of a commit.");
    const range = from ? [`${from}..HEAD`] : ["-n", "10"];
    const parts = [
      ["status", "--short", "--branch"],
      ["log", "--no-color", "--no-ext-diff", "--no-textconv", "--stat", "--format=%h %an: %s", ...range],
    ];
    const answers = await Promise.all(parts.map((words) => this.#git(folder, words)));
    return answers.map(({ code, stdout, stderr }) => (code === 0 ? stdout : stderr).trim()).join("\n\n");
  }

  /**
   * The document with the claim of this space. It is the only document the commander writes.
   *
   * @returns the document
   */
  // TEST:scope.test.ts[claimDoc]
  claimDoc(): ClaimDoc {
    const name = `dogr-pi-commander.${this.home.space}`;
    return {
      get: async () => ((await this.#run(["doc", "get", name])) as any).result,
      set: async (version, value) => {
        await this.#run(["doc", "set", name, "--version", String(version), "--value", JSON.stringify(value)]);
      },
    };
  }

  /** Runs git in a folder. Settings of the repository that would start another program are switched off. */
  async #git(folder: string, words: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    const command = ["git", "--no-optional-locks", "--no-pager", "-c", "core.fsmonitor=false", ...words];
    const { code, stdout, stderr } = ((await this.#run(["exec", "--cwd", folder, "--", ...command])) as any).result;
    return { code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") };
  }

  /** Makes sure that a terminal is in this space and was started by its commander. Every command to an agent passes here. */
  async #directed(terminal: string): Promise<void> {
    const { panes } = await this.status();
    if (panes.find((pane) => pane.terminal === terminal)?.owner !== "directed") {
      throw new Error(`Terminal ${terminal} is not an agent of this commander.`);
    }
  }

  /** Reads the picture of the backend. */
  async #world(): Promise<World> {
    return (await this.#run(["world"])) as World;
  }
}

/**
 * Opens the space that this process's terminal is in.
 *
 * @param env - the environment of the process
 * @param known - the space, when it was found out before; a commander stays with its space even when its pane is moved
 * @returns the space
 */
// TEST:scope.test.ts[openScope]
export async function openScope(env: Env, known?: Home): Promise<SpaceScope> {
  const location = locate(env);
  const run = dgrsRunner(findDgrs(env), location, env);
  const home = known ?? findHome((await run(["world"])) as World, location.terminal);
  return new SpaceScope(run, home, location.terminal, JSON.stringify(location.env));
}
