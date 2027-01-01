// The only module that builds `dgrs` calls. `dgrs` knows nothing about spaces and would act on the whole backend, so everything
// the commander sees or does goes through a SpaceScope, which is bound to one space.

import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { DgrsError, type Env, type RunDgrs, dgrsRunner, findDgrs, locate } from "./backend.ts";
import { type GoneCard, LAYOUT, textsIn, withoutCards } from "./cards.ts";
import type { ClaimDoc } from "./claim.ts";
import { REPORT_ARGS, type ResumeReport } from "./conversation.ts";
import { below } from "./guard.ts";
import { busyElsewhere, type Home, type PaneFacts, type World, factsOf, findHome, hasTerminal } from "./world.ts";
import { DIRECTED_LABEL, ROLE_LABEL, TASK_LABEL, homeOf, numberOf, oneLine } from "./world.ts";

/** A submodule that is checked out. */
export interface Submodule {
  /** Its path from the folder that was asked about. The project chose it, so it is data. */
  path: string;
  /** Its folder. */
  folder: string;
}

/** What git says about a folder. */
export interface FolderFacts {
  /** The commit that is checked out; missing in a repository without one. */
  commit?: string;
  /** The branch that is checked out; missing when there is none. */
  branch?: string;
  /** How many files have changes that are not committed. */
  changed: number;
}

/** What a push would send. The commit is fixed here, so that what the user agreed to is what goes out. */
export interface PushPlan {
  /** The name of the remote. */
  remote: string;
  /** Its addresses, without a login that stands in them. */
  addresses: string[];
  /** The full name of the branch or tag, here and there. */
  ref: string;
  /** The id of what is sent: a commit, or the object of a tag. */
  id: string;
  /** The commits the remote does not have yet, as far as this repository knows, the newest first. */
  commits: string[];
  /** Whether the remote has the branch already. */
  known: boolean;
  /** Whether the remote has exactly this, so that nothing is left to send. */
  done: boolean;
}

/** How a branch stands to the one it follows, after a fetch. */
export interface Behind {
  /** The remote that was asked. */
  remote: string;
  /** The branch it follows; missing when it follows none. */
  upstream?: string;
  /** The commit that one is at. */
  tip?: string;
  /** How many commits only the own branch has. */
  ahead: number;
  /** The commits only the other one has, the newest first. */
  commits: string[];
}

/** The longest time a command that changes a repository may take, in seconds. A large one needs time to check out its files. */
const LONG = 120;
/** The longest time a push or fetch may take, in seconds. The hook before a push may run the tests of the project. */
const NETWORK = 600;

/** Takes the login out of the addresses in a text: it would reach the model and the screen. */
const withoutLogin = (text: string) => text.replace(/(\w:\/\/)[^/\s@]*@/g, "$1");

/** The document with the claims of all spaces of a machine. Dogr Desktop follows it by this name. */
const CLAIMS = "dogr-pi-commander";

/** How often the cards are written again after a window of Dogr Desktop wrote them in between. */
const CARD_ROUNDS = 5;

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

/**
 * Makes sure that a text is the whole id of a commit, because it goes to git.
 *
 * @param id - the text
 * @returns the id
 * @throws Error when it is something else
 */
function commitId(id: string): string {
  if (!/^[0-9a-f]{40,64}$/.test(id)) throw new Error("This is not the id of a commit.");
  return id;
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
   * Finds the local branch from which a new branch starts. The command is fixed and only reads.
   *
   * @param folder - a folder in the repository
   * @param base - what the new branch starts from; what is checked out when left out
   * @returns the name of the branch, or undefined for a commit, a tag, a remote branch, or when no branch is checked out
   */
  // TEST:git.test.ts[local branch]
  async localBranch(folder: string, base?: string): Promise<string | undefined> {
    const { code, stdout } = await this.#git(folder, ["rev-parse", "--symbolic-full-name", base === undefined ? "HEAD" : refName(base)]);
    return code === 0 ? /^refs\/heads\/(\S+)$/.exec(stdout.trim())?.[1] : undefined;
  }

  /**
   * Finds the submodules in a folder that are checked out. The command is fixed and only reads.
   *
   * @param folder - the folder
   * @returns each with its path from the folder, which the project chose, and its own folder; none without a repository
   */
  // TEST:submodules.test.ts[found]
  async submodules(folder: string): Promise<Submodule[]> {
    const top = (await this.repository(folder))?.top;
    if (!top || !existsSync(join(top, ".gitmodules"))) return [];
    const { stdout } = await this.#git(top, ["config", "--file", ".gitmodules", "-z", "--get-regexp", "^submodule\\..*\\.path$"]);
    const paths = stdout.split("\0").flatMap((entry) => (entry.includes("\n") ? [entry.slice(entry.indexOf("\n") + 1)] : []));
    return paths.flatMap((path) => {
      const place = join(top, path);
      // The file can name any path, also one that leads out of the folder. Without `.git` nothing is checked out there.
      if (!below(place, folder) || !existsSync(join(place, ".git"))) return [];
      const way = relative(realpathSync(folder), realpathSync(place));
      return [{ path: way, folder: join(folder, way) }];
    });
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
   * Makes the folder of a worktree again, with a branch that is there already. The branch stays as it is.
   *
   * @param data - the folder with the git data of the repository
   * @param folder - the folder; nothing is there
   * @param branch - the name of the local branch
   * @throws Error when there is no such branch, or with the words of git, for example when the branch is checked out somewhere else
   */
  // TEST:worktrees.test.ts[again]
  async restoreWorktree(data: string, folder: string, branch: string): Promise<void> {
    // Git would take a branch of a remote with this name instead, and make a new one here.
    if (!(await this.tipOf(data, branch))) throw new Error(`The branch ${JSON.stringify(branch)} is not there any more.`);
    await this.#change(data, ["worktree", "add", "--quiet", "--", folder, refName(branch)]);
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
   * Switches a folder to a branch that exists here, or to one that only a remote has, which then gets a branch here that follows it.
   *
   * @param folder - the folder
   * @param branch - the name of the branch
   * @throws Error with the words of git, for example when another worktree has the branch
   */
  // TEST:git.test.ts[switch]
  async switchBranch(folder: string, branch: string): Promise<void> {
    await this.#change(folder, ["switch", "--quiet", refName(branch)]);
  }

  /**
   * Makes a tag with a message. One that is there already is never moved.
   *
   * @param folder - a folder in the repository
   * @param name - the name of the tag
   * @param message - its message
   * @param commit - the branch or commit it names; the current commit when left out
   * @returns the id of the commit it names
   * @throws Error with the words of git, for example when the tag is there already
   */
  // TEST:git.test.ts[tag]
  async addTag(folder: string, name: string, message: string, commit?: string): Promise<string> {
    const at = await this.#idOf(folder, `${commit === undefined ? "HEAD" : refName(commit)}^{commit}`);
    if (!at) throw new Error("There is no such commit to tag.");
    await this.#change(folder, ["tag", "-a", "-m", message, refName(name), at]);
    return at;
  }

  /**
   * Finds out what a push would send, and asks the remote what it has. Nothing is changed.
   *
   * @param folder - a folder in the checkout
   * @param tag - the tag to send; the branch that is checked out when left out
   * @returns what would be sent
   * @throws Error when there is nothing to name, or when only a forced push could send it
   */
  // TEST:git.test.ts[push]
  async pushPlan(folder: string, tag?: string): Promise<PushPlan> {
    const branch = (await this.folderFacts(folder))?.branch;
    if (tag === undefined && !branch) throw new Error("No branch is checked out there, so there is none to push.");
    const ref = tag === undefined ? `refs/heads/${branch}` : `refs/tags/${refName(tag)}`;
    const id = await this.#idOf(folder, ref);
    if (!id) throw new Error(tag === undefined ? "The branch has no commit yet." : `There is no tag ${tag} here.`);
    const remote = await this.#remoteOf(folder, branch);
    const urls = await this.#git(folder, ["remote", "get-url", "--push", "--all", remote]);
    const addresses = withoutLogin(urls.stdout).split("\n").filter(Boolean);

    const listed = await this.#change(folder, ["ls-remote", "--", remote, ref], NETWORK);
    // git also lists names that only end like this one.
    const there = listed.split("\n").map((line) => line.split("\t")).find(([, name]) => name === ref)?.[0];
    const plan = { remote, addresses, ref, id, known: there !== undefined };
    if (there === id) return { ...plan, commits: [], done: true };
    if (there && tag !== undefined) throw new Error(`${remote} has another tag ${tag} already. A tag is never moved.`);
    if (there && (await this.#git(folder, ["merge-base", "--is-ancestor", there, id])).code !== 0) {
      throw new Error(`${remote} has commits on ${branch} that are not in your branch. Get them first (git_pull); a push is never forced.`);
    }
    const range = there ? [`${there}..${id}`] : [id, "--not", `--remotes=${remote}`];
    return { ...plan, commits: await this.#commits(folder, range), done: false };
  }

  /**
   * Sends what a plan names, and nothing else. It is never forced: git refuses when the remote changed in between.
   *
   * @param folder - the folder the plan was made for
   * @param plan - the plan
   * @throws Error with the words of git, for example when a hook refuses
   */
  // TEST:git.test.ts[push]
  async push(folder: string, plan: PushPlan): Promise<void> {
    // The settings of the user could add tags or push submodules, which nobody was asked about.
    const only = ["--no-follow-tags", "--recurse-submodules=check"];
    await this.#change(folder, ["push", "--quiet", ...only, "--", plan.remote, `${plan.id}:${plan.ref}`], NETWORK);
    const branch = /^refs\/heads\/(.+)$/.exec(plan.ref)?.[1];
    if (!branch || (await this.#upstream(folder, branch)).ref) return;
    // Like `git push -u`, which does not take the id of a commit. The push itself went well, so a failure here does not count.
    await this.#git(folder, ["branch", "--quiet", `--set-upstream-to=${plan.remote}/${branch}`, branch]);
  }

  /**
   * Gets the news of the remote and compares the branch with the one it follows. No file and no branch of the user changes.
   *
   * @param folder - a folder in the checkout
   * @returns how the two stand
   * @throws Error with the words of git, for example without a network
   */
  // TEST:git.test.ts[pull]
  async fetch(folder: string): Promise<Behind> {
    const branch = (await this.folderFacts(folder))?.branch;
    const follows = branch ? await this.#upstream(folder, branch) : {};
    const remote = follows.remote ?? (await this.#remoteOf(folder, branch));
    // A branch can follow another one of this repository; git names that remote with a dot.
    if (remote !== ".") await this.#change(folder, ["fetch", "--quiet", "--no-recurse-submodules", "--", refName(remote)], NETWORK);
    if (!follows.ref) return { remote, ahead: 0, commits: [] };
    const upstream = follows.ref.replace(/^refs\/(heads|remotes)\//, "");
    const tip = await this.#idOf(folder, follows.ref);
    if (!tip) throw new Error(`${branch} follows ${upstream}, which is not there any more.`);
    const ahead = (await this.#commits(folder, [`${tip}..HEAD`])).length;
    return { remote, upstream, tip, ahead, commits: await this.#commits(folder, [`HEAD..${tip}`]) };
  }

  /**
   * Moves the branch of a folder forward to a commit. Git refuses when that needs a merge or would write over a changed file.
   *
   * @param folder - the folder
   * @param tip - the id of the commit
   * @throws Error with the words of git
   */
  // TEST:git.test.ts[pull]
  async forward(folder: string, tip: string): Promise<void> {
    await this.#change(folder, ["merge", "--quiet", "--ff-only", "--no-autostash", tip]);
  }

  /**
   * Finds the commit a local branch is at. The command is fixed and only reads.
   *
   * @param folder - a folder in the repository
   * @param branch - the name of the branch
   * @returns the id of the commit, or undefined when there is no local branch of this name
   */
  // TEST:land.test.ts[git]
  async tipOf(folder: string, branch: string): Promise<string | undefined> {
    return this.#idOf(folder, `refs/heads/${refName(branch)}`);
  }

  /**
   * Lists the commits that one commit has and another one lacks. The command is fixed and only reads.
   *
   * @param folder - a folder in the repository
   * @param from - the id of the commit that lacks them
   * @param to - the id of the commit that has them
   * @returns the commits, the newest first, each as its short id and its first line
   */
  // TEST:land.test.ts[git]
  async commitsBetween(folder: string, from: string, to: string): Promise<string[]> {
    return this.#commits(folder, [`${commitId(from)}..${commitId(to)}`]);
  }

  /**
   * Lists the files that changed on the way to a commit since it parted from another one. The command is fixed and only reads.
   *
   * @param folder - a folder in the repository
   * @param from - the id of the other commit
   * @param to - the id of the commit
   * @returns the files, from the top of the repository
   * @throws Error with the words of git, for example when the two have nothing in common
   */
  // TEST:land.test.ts[git]
  async changedSince(folder: string, from: string, to: string): Promise<string[]> {
    const words = ["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", `${commitId(from)}...${commitId(to)}`];
    return (await this.#change(folder, words)).split("\0").filter(Boolean);
  }

  /**
   * Asks git in which files merging two commits would conflict. It writes no file, no index and no branch, only objects that nothing names.
   *
   * @param folder - a folder in the repository
   * @param one - the id of the one commit
   * @param other - the id of the other one
   * @returns the files, none when they merge cleanly; undefined when git cannot tell, as one older than 2.38
   */
  // TEST:land.test.ts[git]
  async conflicts(folder: string, one: string, other: string): Promise<string[] | undefined> {
    const words = ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", commitId(one), commitId(other)];
    const { code, stdout } = await this.#git(folder, words);
    const [tree, ...files] = stdout.split("\0");
    // It ends with 1 for a conflict and for some errors as well. Only after a real look does it name the tree first.
    if ((code !== 0 && code !== 1) || !/^[0-9a-f]{40,64}$/.test(tree!.trim())) return undefined;
    return code === 0 ? [] : [...new Set(files.filter(Boolean))];
  }

  /**
   * Tells whether a branch is checked out in any checkout of its repository. The command is fixed and only reads.
   *
   * @param folder - a folder in the repository
   * @param branch - the name of the branch
   * @returns whether it is. Where is not said: for a submodule git names the folder with its data instead of the checkout
   */
  // TEST:land.test.ts[git]
  async checkedOut(folder: string, branch: string): Promise<boolean> {
    const words = ["for-each-ref", "--format=%(worktreepath)", `refs/heads/${refName(branch)}`];
    return (await this.#change(folder, words)).trim() !== "";
  }

  /**
   * Moves a branch that is checked out nowhere to another commit. No file changes. Git refuses when the branch is not where it was.
   *
   * @param folder - a folder in the repository
   * @param branch - the name of the branch
   * @param tip - the id of the commit it goes to; the caller made sure that this only moves it forward
   * @param old - the id of the commit it was seen at
   * @throws Error with the words of git
   */
  // TEST:land.test.ts[git]
  async moveBranch(folder: string, branch: string, tip: string, old: string): Promise<void> {
    await this.#change(folder, ["update-ref", "-m", "dgrm: landed", `refs/heads/${refName(branch)}`, commitId(tip), commitId(old)]);
  }

  /** The id a name stands for, or nothing when there is no such thing. */
  async #idOf(folder: string, name: string): Promise<string | undefined> {
    const { code, stdout } = await this.#git(folder, ["rev-parse", "--verify", "--quiet", "--end-of-options", name]);
    return code === 0 ? stdout.trim() : undefined;
  }

  /** Lists commits, each as its short id and its first line. */
  async #commits(folder: string, range: string[]): Promise<string[]> {
    const words = ["log", "--no-color", "--no-show-signature", "--format=%h %s", ...range];
    return (await this.#change(folder, words)).split("\n").filter(Boolean).map(oneLine);
  }

  /** Finds the branch that a branch follows. */
  async #upstream(folder: string, branch: string): Promise<{ remote?: string; ref?: string }> {
    const words = ["for-each-ref", "--format=%(upstream:remotename)%09%(upstream)", `refs/heads/${branch}`];
    const [remote, ref] = (await this.#git(folder, words)).stdout.split("\n")[0]!.split("\t");
    return remote && ref ? { remote, ref } : {};
  }

  /** Finds the remote a branch is pushed to: the one that is set for it, else the only one, else `origin`. */
  async #remoteOf(folder: string, branch?: string): Promise<string> {
    const words = ["for-each-ref", "--format=%(push:remotename)", `refs/heads/${branch}`];
    const set = branch ? (await this.#git(folder, words)).stdout.split("\n")[0] : "";
    if (set && set !== ".") return refName(set);
    const all = (await this.#git(folder, ["remote"])).stdout.split("\n").filter(Boolean);
    const remote = all.length === 1 ? all[0] : all.find((each) => each === "origin");
    if (!remote) throw new Error(all.length ? `It is not set which remote is meant: ${all.join(", ")}.` : "This repository has no remote.");
    return refName(remote);
  }

  /**
   * Lists the numbers of worktree spaces that the backend or Dogr Desktop knows: of open panes, and of cards. A worktree that the user
   * restored can have a pane and no card yet. Without a document of the desktop that can be read only the panes count.
   *
   * @returns the numbers
   * @throws Error when the backend does not tell its spaces
   */
  // TEST:cards.test.ts[reused]
  async usedNumbers(): Promise<number[]> {
    const spaces = (await this.#world()).machines.flatMap(({ workspaces }) => workspaces.map(({ id }) => id.native));
    const shown = await this.#run(["doc", "get", LAYOUT]).then((answer) => textsIn((answer as any).result?.value), () => []);
    return [...spaces, ...shown].flatMap((space) => (homeOf(space) === this.home.space ? (numberOf(space) ?? []) : []));
  }

  /**
   * Takes the cards of removed worktrees out of the document in which Dogr Desktop keeps them. A card of another space, one with a pane
   * open there, and one whose folder is there again, stays.
   *
   * @param gone - the worktrees; the caller knows that this commander removed them
   * @param taken - is told of those that have a pane open or their folder back, so that the caller can forget them
   * @returns the spaces whose cards were there and are gone now
   */
  // TEST:cards.test.ts[removed, others]
  async removeCards(gone: GoneCard[], taken: (each: GoneCard) => void = () => {}): Promise<string[]> {
    let left = gone.filter(({ space }) => homeOf(space) === this.home.space);
    for (let round = 0; round < CARD_ROUNDS; round++) {
      const { version, value } = ((await this.#run(["doc", "get", LAYOUT])) as any).result;
      // Looked at after the document was read: whoever opens a pane there later has the desktop write the card anew.
      const { panes } = await this.status();
      const theirs = left.filter(({ space, folder }) => existsSync(folder) || panes.some((pane) => pane.space === space));
      theirs.forEach(taken);
      // Also in the next round, when the pane may be closed again.
      left = left.filter((each) => !theirs.includes(each));
      const next = withoutCards(value, left);
      if (!next) return [];
      try {
        await this.#run(["doc", "set", LAYOUT, "--version", String(version), "--value", JSON.stringify(next.value)]);
        return next.spaces;
      } catch (error) {
        if (!(error instanceof DgrsError && error.kind === "conflict")) throw error;
      }
    }
    return [];
  }

  /**
   * The document with the claims of the spaces of this machine. Beside it the commander writes only the one in {@link removeCards}.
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
    // Nobody could answer when git asks for a login, so it fails at once instead.
    if (limit === NETWORK) longer.push("--env", "GIT_TERMINAL_PROMPT=0");
    // dgrs gets a little more time than git, so that it can still say how git ended.
    const answer = await this.#run(["exec", "--cwd", folder, ...longer, "--", ...command], limit && limit + 10);
    const { code, stdout, stderr } = (answer as any).result;
    return { code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") };
  }

  /** Runs a git command that has to work, such as the few that change something, and returns what it printed. */
  async #change(folder: string, words: string[], limit = LONG): Promise<string> {
    const { code, stdout, stderr } = await this.#git(folder, words, limit);
    if (code !== 0) throw new Error(`Git refused: ${oneLine(withoutLogin(stderr)) || `it ended with ${code}`}`);
    return stdout;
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
