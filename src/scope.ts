// The only module that builds `dgrs` calls. `dgrs` knows nothing about spaces and would act on the whole backend, so everything
// the commander sees or does goes through a SpaceScope, which is bound to one space.

import { createHash } from "node:crypto";
import { DgrsError, type Env, type RunDgrs, dgrsRunner, findDgrs, locate } from "./backend.ts";
import type { ClaimDoc } from "./claim.ts";
import { REPORT_ARGS, type ResumeReport } from "./conversation.ts";
import { busyElsewhere, type Home, type PaneFacts, type World, factsOf, findHome, hasTerminal } from "./world.ts";
import { DIRECTED_LABEL, ROLE_LABEL, TASK_LABEL, homeOf, oneLine } from "./world.ts";

/** What git says about a folder. */
export interface FolderFacts {
  /** The commit that is checked out; missing in a repository without one. */
  commit?: string;
  /** The branch that is checked out; missing when there is none. */
  branch?: string;
  /** How many files have changes that are not committed. */
  changed: number;
}

/** The longest time a command that changes a repository may take, in seconds. A large one needs time to check out its files. */
const LONG = 120;

/** The document with the claims of all spaces of a machine. Dogr Desktop follows it by this name. */
const CLAIMS = "dogr-pi-commander";

/** The most lines of one answer of git that reach the model: a long list of files or commits would fill its context. */
const MOST_LINES = 300;
/** The most characters of it, for lines that are very long. */
const MOST_CHARACTERS = 20_000;

/**
 * Cuts a long text at the end of a line and says how much is left out.
 *
 * @param text - the text
 * @returns the text, or its beginning with a last line that says how many lines are missing
 */
// TEST:scope.test.ts[a part that is very long]
function shorten(text: string): string {
  const lines = text.split("\n");
  let kept = 0;
  for (let length = 0; kept < Math.min(lines.length, MOST_LINES); kept += 1) {
    length += lines[kept]!.length + 1;
    if (length > MOST_CHARACTERS) break;
  }
  return kept === lines.length ? text : [...lines.slice(0, kept), `[cut: ${lines.length - kept} more lines]`].join("\n");
}

/**
 * Makes sure that a name can only be a branch, a tag or a commit. Whatever stands here goes to git, where a word like --force is an
 * option and `@{-1}` another branch. Everything else about names git checks itself.
 *
 * @param name - the name
 * @returns the name
 * @throws Error when it could be something else
 */
// TEST:scope.test.ts[names]
function refName(name: string): string {
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._/-]{0,199}$/u.test(name)) throw new Error(`${JSON.stringify(name)} cannot be used as the name of a branch.`);
  return name;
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
    // The id becomes a key in a document and the beginning of other ids. Dogr makes ids of this form; anything else is refused.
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
   * Lists the folders in which agents of the user work in other spaces, to warn about them.
   *
   * @returns the folders
   */
  // TEST:world.test.ts[busyElsewhere], extension.test.ts[other spaces]
  async elsewhere(): Promise<string[]> {
    return busyElsewhere(await this.#world(), this.home);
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
   * Starts an agent in a new tab of the space, or of the space of one of its worktrees.
   *
   * @param task - the id of its task
   * @param role - its role
   * @param folder - the folder it works in
   * @param command - the program and its arguments
   * @param space - the space of the worktree it works in; left out for the home space
   * @returns the id of its terminal
   */
  // TEST:scope.test.ts[startAgent]
  async startAgent(task: string, role: string, folder: string, command: string[], space = this.home.space): Promise<string> {
    if (space !== this.home.space && homeOf(space) !== this.home.space) throw new Error("This space does not belong to the commander.");
    const labels = {
      "herdr.space": space,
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
    return this.#screen(terminal);
  }

  /**
   * Finds a pane that the user opened, in this space or one of its worktrees.
   *
   * @param terminal - the id of its terminal
   * @returns what is known about the pane
   * @throws Error for a pane of the commander or of an agent, and for a terminal that is not in this space
   */
  // TEST:scope.test.ts[user panes]
  async userPane(terminal: string): Promise<PaneFacts> {
    const { panes } = await this.status();
    const pane = panes.find((one) => one.terminal === terminal);
    if (pane?.owner !== "user") throw new Error(`Terminal ${terminal} is not a pane of the user in this space.`);
    return pane;
  }

  /**
   * Finds a pane that the user opened and that runs pi.
   *
   * @param terminal - the id of its terminal
   * @returns what is known about the pane
   * @throws Error when it is no pane of the user in this space, or another program is in front
   */
  // TEST:scope.test.ts[user panes]
  async userPi(terminal: string): Promise<PaneFacts> {
    const pane = await this.userPane(terminal);
    if (pane.program === "pi") return pane;
    throw new Error(`Only the conversation of a pi can be read, and ${pane.program} is in front of ${terminal}. Ask the user for what you need.`);
  }

  /**
   * Asks the backend for the command that pi reported for starting again what runs in a pane of the user.
   *
   * @param terminal - the id of the terminal
   * @returns the report, or nothing when there is none or the backend or `dgrs` cannot tell
   * @throws Error when it is no pane of a pi of the user
   */
  // TEST:scope.test.ts[user panes]
  async resumeReport(terminal: string): Promise<ResumeReport | undefined> {
    await this.userPi(terminal);
    try {
      const answer = (await this.#run(["resume-args", terminal, ...REPORT_ARGS.flatMap((name) => ["--name", name])])) as any;
      return answer.result?.resume ?? undefined;
    } catch (error) {
      // herdr-core keeps no such command, and an older dgrs does not know the question: the user says which session it is.
      if (error instanceof DgrsError) return undefined;
      throw error;
    }
  }

  /** The text on the screen of a terminal, without empty lines. Who may see it is checked by the caller. */
  async #screen(terminal: string): Promise<string> {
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
   * Tells which of some files are not committed. The command is fixed and only reads.
   *
   * @param folder - a folder of the repository
   * @param paths - files, from the top of the repository
   * @returns those that differ from the checked out commit or are not tracked; all of them when git cannot tell
   */
  // TEST:scope.test.ts[uncommitted]
  async uncommitted(folder: string, paths: string[]): Promise<string[]> {
    if (paths.length === 0) return [];
    const only = paths.map((path) => `:(top,literal)${path}`);
    const words = ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", ...only];
    const { code, stdout } = await this.#git(folder, words);
    if (code !== 0) return paths;
    // Each entry is two letters of state, a space and the path.
    const dirty = new Set(stdout.split("\0").map((entry) => entry.slice(3)));
    return paths.filter((path) => dirty.has(path));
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
    return answers.map(({ code, stdout, stderr }) => shorten((code === 0 ? stdout : stderr).trim())).join("\n\n");
  }

  /**
   * Finds the repository of a folder.
   *
   * @param folder - the folder
   * @returns the top folder of its checkout and the folder with the git data that all checkouts share, or undefined without a repository
   */
  // TEST:worktrees.test.ts[add]
  async repository(folder: string): Promise<{ top: string; data: string } | undefined> {
    const { code, stdout } = await this.#git(folder, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
    const [top, data] = stdout.split("\n");
    return code === 0 && top && data ? { top, data } : undefined;
  }

  /**
   * Makes a branch and a folder in which it is checked out. Folders above it are made as well.
   *
   * @param from - a folder in the repository; its commit is where the branch starts when there is no base
   * @param folder - the new folder
   * @param branch - the name of the new branch
   * @param base - the branch or commit to start from
   * @throws Error with the words of git, for example when the branch is there already
   */
  // TEST:worktrees.test.ts[add]
  async addWorktree(from: string, folder: string, branch: string, base?: string): Promise<void> {
    // The same options as in Dogr Desktop: a new branch never follows a remote one by itself.
    const start = base === undefined ? [] : [refName(base)];
    await this.#change(from, ["worktree", "add", "--quiet", "--no-track", "-b", refName(branch), "--", folder, ...start]);
  }

  /**
   * Removes the folder of a worktree. The branch stays. Git refuses when files in it are changed or new, and it is never forced.
   *
   * @param data - the folder with the git data of the repository
   * @param folder - the folder of the worktree
   * @throws Error with the words of git
   */
  // TEST:worktrees.test.ts[remove]
  async removeWorktree(data: string, folder: string): Promise<void> {
    await this.#change(data, ["worktree", "remove", "--", folder]);
  }

  /**
   * Makes a new branch in a folder and switches to it. Changes that are not committed stay in the files.
   *
   * @param folder - the folder
   * @param branch - the name of the new branch
   * @param base - the branch or commit to start from; the current commit when left out
   * @throws Error with the words of git, for example when the branch is there already
   */
  // TEST:extension.test.ts[branch]
  async addBranch(folder: string, branch: string, base?: string): Promise<void> {
    const start = base === undefined ? [] : [refName(base)];
    await this.#change(folder, ["switch", "--quiet", "--no-track", "-c", refName(branch), ...start]);
  }

  /**
   * Commits whole files and nothing else; what is staged of other files stays staged. The hooks of the repository run.
   *
   * @param folder - a folder in the checkout
   * @param files - the files, from the top of the repository
   * @param message - the message of the commit
   * @throws Error with the words of git, for example when a hook refuses. Nothing is staged then that was not before.
   */
  // TEST:extension.test.ts[uncommitted]
  async commitFiles(folder: string, files: string[], message: string): Promise<void> {
    const only = (paths: string[]) => ["--", ...paths.map((path) => `:(top,literal)${path}`)];
    const { code, stdout } = await this.#git(folder, ["ls-files", "--others", "--full-name", "-z", ...only(files)]);
    if (code !== 0) throw new Error("Git could not tell which files are new.");
    const fresh = stdout.split("\0").filter(Boolean);
    // git commits a new file by its name only when the index knows of it.
    if (fresh.length) await this.#change(folder, ["add", "--intent-to-add", ...only(fresh)]);
    try {
      await this.#change(folder, ["commit", "--quiet", "--only", "-m", message, ...only(files)]);
    } catch (error) {
      if (fresh.length) await this.#git(folder, ["rm", "--cached", "--quiet", "--force", ...only(fresh)]);
      throw error;
    }
  }

  /**
   * The document with the claims of the spaces of this machine. It is the only document the commander writes.
   *
   * @returns the document
   */
  // TEST:scope.test.ts[claimDoc]
  claimDoc(): ClaimDoc {
    return {
      space: this.home.space,
      get: async () => ((await this.#run(["doc", "get", CLAIMS])) as any).result,
      set: async (version, value) => {
        await this.#run(["doc", "set", CLAIMS, "--version", String(version), "--value", JSON.stringify(value)]);
      },
    };
  }

  /** Runs git in a folder. The file watcher that a repository can name in its settings is not started. */
  async #git(folder: string, words: string[], limit?: number): Promise<{ code: number; stdout: string; stderr: string }> {
    const command = ["git", "--no-optional-locks", "--no-pager", "-c", "core.fsmonitor=false", ...words];
    const longer = limit ? ["--timeout", String(limit)] : [];
    // dgrs gets a little more time than git, so that it can still say how git ended.
    const answer = await this.#run(["exec", "--cwd", folder, ...longer, "--", ...command], limit && limit + 10);
    const { code, stdout, stderr } = (answer as any).result;
    return { code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") };
  }

  /** Runs one of the few git commands that change something. */
  async #change(folder: string, words: string[]): Promise<void> {
    const { code, stderr } = await this.#git(folder, words, LONG);
    if (code !== 0) throw new Error(`Git refused: ${oneLine(stderr) || `it ended with ${code}`}`);
  }

  /** Makes sure that a terminal is in this space or one of its worktrees and was started by its commander. Every command to an agent passes here. */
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
