// Decides which tool calls of an agent are refused. This catches mistakes. It is NOT a sandbox: a shell command can hide what it does,
// and a script the agent wrote is not looked into.

import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Role } from "./roles.ts";
import type { Task } from "./tasks.ts";

/** The tools an agent can have: those of pi for files and commands, and `report` of the worker extension. */
const TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls", "report"];

/**
 * Names the tools of a role. A planner has no shell, so that it really cannot change anything but its plan.
 *
 * @param role - the role
 * @returns the names
 */
// TEST:guard.test.ts[planner]
export function agentTools(role: Role): string[] {
  return role === "planner" ? TOOLS.filter((tool) => tool !== "bash") : TOOLS;
}

/** Programs that steer terminals or other agents. Only the commander and the user do that. */
const STEERING = new Set(["dgrs", "dgrn", "dgrm", "hc", "herdr"]);

/** Programs that start another one with the same arguments. */
const WRAPPERS = new Set(["command", "exec", "nohup", "time", "env", "builtin"]);

/** Shells whose `-c` text is checked like a command of its own. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);

/**
 * Follows links as far as a path exists, so that a link inside the folder cannot lead out of it unnoticed.
 *
 * @param path - an absolute path; its last parts may not exist yet
 * @returns the real path
 */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(real(parent), basename(path));
  }
}

/**
 * Tells whether a path lies below a folder. The folder itself does not count.
 *
 * @param path - an absolute path
 * @param folder - the folder
 * @returns true when it does
 */
export function below(path: string, folder: string): boolean {
  const way = relative(real(folder), real(path));
  return way !== "" && way !== ".." && !way.startsWith("../") && !isAbsolute(way);
}

/**
 * Makes a path absolute the way pi's own tools do.
 *
 * @param path - the path as the model wrote it
 * @param base - the folder a relative path starts from
 * @returns the absolute path
 */
function absolute(path: string, base: string): string {
  if (path.startsWith("file://")) return fileURLToPath(path);
  if (path === "~" || path.startsWith("~/")) return join(homedir(), path.slice(1));
  return resolve(base, path);
}

/**
 * Splits a shell text into its commands and their words. Quotes and backslashes are understood; brackets, pipes and `$(` end a
 * command, so that the one inside is seen as well.
 *
 * @param text - the text
 * @returns the commands
 */
// TEST:guard.test.ts[split]
export function splitCommands(text: string): string[][] {
  const commands: string[][] = [[]];
  let word: string | undefined;
  const endWord = () => {
    if (word !== undefined) commands.at(-1)!.push(word);
    word = undefined;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === "\\") {
      // A backslash before a line break only continues the line.
      if (text[++i] !== "\n") word = (word ?? "") + (text[i] ?? "");
    } else if (char === "'" || char === '"') {
      word ??= "";
      for (i++; i < text.length && text[i] !== char; i++) {
        if (char === '"' && text[i] === "\\") i++;
        word += text[i] ?? "";
      }
    } else if (char === "#" && word === undefined) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (";|&\n(){}`".includes(char)) {
      endWord();
      commands.push([]);
    } else if (/\s/.test(char)) {
      endWord();
    } else {
      word = (word ?? "") + char;
    }
  }
  endWord();
  return commands.filter((words) => words.length > 0);
}

/**
 * Checks a git command.
 *
 * @param words - its words after `git`
 * @returns why it is refused, or undefined
 */
function refuseGit(words: string[]): string | undefined {
  let at = 0;
  // Options before the subcommand; these take a value as the next word.
  while (words[at]?.startsWith("-")) at += ["-C", "-c", "--git-dir", "--work-tree", "--namespace"].includes(words[at]!) ? 2 : 1;
  const [name, ...rest] = words.slice(at);
  const has = (long: string, short: RegExp) => rest.some((word) => word === long || short.test(word));
  if (name === "push") return "Pushing is not part of a task. Only the user decides about it.";
  if (name === "reset" && has("--hard", /^$/)) return "git reset --hard throws changes away.";
  if (name === "clean" && has("--force", /^-[a-zA-Z]*f/)) return "git clean removes files that nobody can bring back.";
  if (name === "branch" && has("--force", /^-[a-zA-Z]*[DfM]/)) return "Forced changes of a branch are not part of a task.";
  if (name === "worktree" && rest[0] !== "list") return "Only the commander makes and removes worktrees.";
  if (name === "stash" && ["drop", "clear"].includes(rest[0] ?? "")) return "A stash may hold work of the user.";
  return undefined;
}

/**
 * Checks what `rm` would remove.
 *
 * @param words - the words after `rm`
 * @param folder - the work folder
 * @param at - the folder the command runs in, or undefined when that is not known
 * @returns why it is refused, or undefined
 */
function refuseRemoval(words: string[], folder: string, at: string | undefined): string | undefined {
  for (const target of words.filter((word) => !word.startsWith("-"))) {
    const fixed = isAbsolute(target) || target.startsWith("~");
    if (target.includes("$") || (!fixed && at === undefined)) return `It is not clear what "rm ${target}" removes. Name the path.`;
    const path = absolute(target, at ?? folder);
    if (below(path, join(folder, ".git")) || real(path) === real(join(folder, ".git"))) return "The git data may not be removed.";
    if (!below(path, folder) && !below(path, tmpdir()) && !below(path, "/tmp")) return `${target} is not inside the work folder.`;
  }
  return undefined;
}

/**
 * Checks a shell text.
 *
 * @param text - the text
 * @param folder - the work folder; the command starts there
 * @returns why it is refused, or undefined
 */
// TEST:guard.test.ts[commands]
function refuseShell(text: string, folder: string): string | undefined {
  let at: string | undefined = folder;
  for (const words of splitCommands(text)) {
    let from = 0;
    while (from < words.length && (/^\w+=/.test(words[from]!) || WRAPPERS.has(words[from]!))) from++;
    const name = basename(words[from] ?? "");
    const rest = words.slice(from + 1);
    let reason: string | undefined;
    if (name === "cd") {
      const target = rest.find((word) => !word.startsWith("-")) ?? "~";
      at = at === undefined || target.includes("$") || rest.includes("-") ? undefined : absolute(target, at);
    } else if (name === "sudo" || name === "doas") {
      reason = "Commands with other rights are not part of a task.";
    } else if (STEERING.has(name)) {
      reason = "Only the commander steers terminals and agents.";
    } else if (name === "git") {
      reason = refuseGit(rest);
    } else if (name === "rm" || name === "rmdir") {
      reason = refuseRemoval(rest, folder, at);
    } else if (["npm", "pnpm", "yarn", "bun", "cargo"].includes(name) && rest.find((word) => !word.startsWith("-")) === "publish") {
      reason = "Publishing is not part of a task. Only the user decides about it.";
    } else if (name === "gh" && /^(create|merge|delete|close|edit|comment|review|upload)$/.test(rest[1] ?? "")) {
      reason = "Changing something on GitHub is not part of a task. Only the user decides about it.";
    } else if (SHELLS.has(name)) {
      const option = rest.findIndex((word) => /^-[a-z]*c$/.test(word));
      if (option >= 0) reason = refuseShell(rest[option + 1] ?? "", folder);
    }
    if (reason) return reason;
  }
  return undefined;
}

/**
 * Checks a tool call of an agent.
 *
 * @param tool - the name of the tool
 * @param input - its parameters
 * @param task - the role, the work folder and the plan file of the task
 * @returns why the call is refused, or undefined when it may run
 */
// TEST:guard.test.ts[tools, planner, files, commands]
export function refuse(tool: string, input: Record<string, unknown>, task: Pick<Task, "role" | "folder" | "plan">): string | undefined {
  const { role, folder, plan } = task;
  if (!agentTools(role).includes(tool)) return `This tool is not available to a ${role}.`;
  if (tool === "edit" || tool === "write") {
    const path = absolute(String(input.path ?? ""), folder);
    if (role === "planner") {
      return plan && real(path) === real(plan) ? undefined : `A planner writes only its plan file, ${plan}.`;
    }
    if (!below(path, folder)) return `${input.path} is not inside the work folder ${folder}.`;
    // In a worktree .git is a file that names the place of the git data.
    const data = join(folder, ".git");
    if (below(path, data) || real(path) === real(data)) return "The git data may only be changed by git itself.";
  }
  if (tool === "bash") return refuseShell(String(input.command ?? ""), folder);
  return undefined;
}
