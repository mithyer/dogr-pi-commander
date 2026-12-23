// Decides which tool calls of an agent are refused. This catches mistakes. It is NOT a sandbox: a shell command can hide what it does,
// and a script the agent wrote is not looked into.

import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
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

/** Words of the shell that stand in front of a command and are not one. */
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "time", "coproc", "!"]);

/** Programs that start another one. The command they start is looked for among their words. */
const WRAPPERS = new Set([
  ...["command", "exec", "nohup", "time", "env", "builtin", "timeout", "xargs", "nice", "ionice", "stdbuf", "setsid", "caffeinate"],
  "chronic",
]);

/** Shells whose `-c` text is checked like a command of its own. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);

/** Package managers, and the words with which they change what is public. */
const MANAGERS = new Set(["npm", "pnpm", "yarn", "bun", "cargo"]);
const PUBLIC_WORDS = new Set(["publish", "unpublish", "yank"]);

/** Every program that is looked at, so that it is also found behind a wrapper. */
const CHECKED = new Set([...STEERING, ...SHELLS, ...MANAGERS, "git", "gh", "rm", "rmdir", "sudo", "doas", "eval"]);

/** Git commands that only read, so they may look into another repository. */
const READING = new Set([
  ...["log", "show", "diff", "status", "rev-parse", "ls-files", "ls-tree", "blame", "grep", "cat-file", "describe", "rev-list"],
  ...["shortlog", "merge-base", "name-rev", "for-each-ref", "var", "version", "help"],
]);

/** How many links in a row are followed. */
const LONGEST_CHAIN = 32;

/**
 * Follows links as far as a path exists, so that a link inside the folder cannot lead out of it unnoticed. The system says how a name
 * is really written, which matters where `.GIT` and `.git` are one file.
 *
 * @param path - an absolute path; its last parts may not exist yet
 * @param links - how many links were followed to get here
 * @returns the real path
 */
function real(path: string, links = 0): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    if (parent === path) return path;
    try {
      // A link to something that is not there yet: writing follows it.
      if (links < LONGEST_CHAIN && lstatSync(path).isSymbolicLink()) {
        return real(resolve(real(parent, links), readlinkSync(path)), links + 1);
      }
    } catch {
      // There is nothing at this path at all.
    }
    return join(real(parent, links), basename(path));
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
 * Tells whether a path is a folder itself or lies below it.
 *
 * @param path - an absolute path
 * @param folder - the folder
 * @returns true when it does
 */
export function within(path: string, folder: string): boolean {
  return real(path) === real(folder) || below(path, folder);
}

/**
 * Tells whether a path below the work folder is git data: that of the folder or of a repository inside it, however `.git` is written.
 *
 * @param path - an absolute path below the folder
 * @param folder - the work folder
 * @returns true when it is
 */
function gitData(path: string, folder: string): boolean {
  return relative(real(folder), real(path))
    .split("/")
    .some((part) => part.toLowerCase() === ".git");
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
 * Finds the commands that a text in double quotes runs: `$(...)` and the older form between backticks.
 *
 * @param text - the text between the quotes
 * @returns the commands of each, one after the other
 */
function substitutions(text: string): string[][] {
  const found: string[][] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      found.push(...splitCommands(text.slice(i + 1, end < 0 ? text.length : end)));
      i = end < 0 ? text.length : end;
    } else if (text[i] === "$" && text[i + 1] === "(") {
      let end = i + 2;
      for (let open = 1; end < text.length; end++) {
        if (text[end] === "(") open++;
        else if (text[end] === ")" && --open === 0) break;
      }
      found.push(...splitCommands(text.slice(i + 2, end)));
      i = end;
    }
  }
  return found;
}

/**
 * Splits a shell text into its commands and their words. Quotes and backslashes are understood; brackets, pipes and `$(` end a
 * command, so that the one inside is seen as well. Redirections and their targets are left out.
 *
 * @param text - the text
 * @returns the commands; one that stands in double quotes comes before the command that holds it
 */
// TEST:guard.test.ts[split]
export function splitCommands(text: string): string[][] {
  const commands: string[][] = [[]];
  let word: string | undefined;
  /** Whether the next word is the target of a redirection. */
  let target = false;
  const endWord = () => {
    if (word === undefined) return;
    if (!target) commands.at(-1)!.push(word);
    target = false;
    word = undefined;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === "\\") {
      // A backslash before a line break only continues the line.
      if (text[++i] !== "\n") word = (word ?? "") + (text[i] ?? "");
    } else if (char === "'" || char === '"') {
      word ??= "";
      let quoted = "";
      for (i++; i < text.length && text[i] !== char; i++) {
        if (char === '"' && text[i] === "\\") {
          quoted += text[i]!;
          i++;
        }
        quoted += text[i] ?? "";
      }
      if (char === '"') {
        commands.splice(commands.length - 1, 0, ...substitutions(quoted));
        quoted = quoted.replace(/\\(.)/gs, "$1");
      }
      word += quoted;
    } else if (char === "#" && word === undefined) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (char === "<" || char === ">") {
      // A number right before it names the stream and is no word of the command.
      if (/^\d+$/.test(word ?? "")) word = undefined;
      endWord();
      while (i + 1 < text.length && "<>&|".includes(text[i + 1]!)) i++;
      target = true;
    } else if (";|&\n(){}`".includes(char)) {
      endWord();
      target = false;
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
 * Checks a change of git's settings.
 *
 * @param words - the words after `config`
 * @returns why it is refused, or undefined
 */
function refuseConfig(words: string[]): string | undefined {
  const plain = words.filter((word) => !word.startsWith("-"));
  const reads = words.some((word) => /^(--get.*|--list|-l)$/.test(word)) || ["get", "list"].includes(plain[0] ?? "");
  const edits = words.some((word) => /^(--unset.*|--add|--replace-all|--remove-section|--rename-section|--edit|-e)$/.test(word));
  // Without a word for it, a name alone reads and a name with a value writes.
  if (reads || (!edits && plain.length < 2)) return undefined;
  if (words.includes("--global") || words.includes("--system")) return "The settings of the user are not part of a task.";
  if (plain.some((word) => word.startsWith("alias."))) return "An alias would hide what a later command does.";
  return undefined;
}

/**
 * Tells whether a word of `git checkout` can only be a path: no branch or commit is written like this.
 *
 * @param word - the word
 * @returns true when it can
 */
function onlyPath(word: string): boolean {
  return /^(\.\.?(\/.*)?|:.*|.*\*.*|.*\/)$/.test(word);
}

/**
 * Checks a git command.
 *
 * @param words - its words after `git`
 * @param folder - the work folder
 * @param at - the folder the command runs in, or undefined when that is not known
 * @returns why it is refused, or undefined
 */
function refuseGit(words: string[], folder: string, at: string | undefined): string | undefined {
  let i = 0;
  /** The folder git works in, when it is known. */
  let place = at;
  /** The folders named by options; `$` in one of them hides which it is. */
  const named: string[] = [];
  // Options before the subcommand; some take a value as the next word.
  while (words[i]?.startsWith("-")) {
    const [option = "", joined] = words[i]!.split(/=(.*)/s);
    const takes = ["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"].includes(option);
    const value = joined ?? (takes ? (words[i + 1] ?? "") : "");
    if ((option === "-c" || option === "--config-env") && value.startsWith("alias.")) return "An alias on the command line hides what git does.";
    if (option === "-C" || option === "--git-dir" || option === "--work-tree") {
      named.push(value);
      if (option === "-C") place = value.includes("$") || place === undefined ? undefined : absolute(value, place);
    }
    i += takes && joined === undefined ? 2 : 1;
  }
  const [name = "", ...rest] = words.slice(i);
  const has = (long: string, short: RegExp) => rest.some((word) => word === long || short.test(word));
  const sub = rest.find((word) => !word.startsWith("-")) ?? "";
  if (!READING.has(name)) {
    const outside = (path: string) => !within(path, folder) && !within(path, tmpdir()) && !within(path, "/tmp");
    const away = named.some((value) => value.includes("$") || outside(absolute(value, at ?? folder)));
    if (away || (place !== undefined && outside(place))) return "Git changes only the repository of the work folder.";
  }
  if (name === "push" || name === "send-pack") return "Pushing is not part of a task. Only the user decides about it.";
  if (name === "config") return refuseConfig(rest);
  if (name === "reset" && has("--hard", /^$/)) return "git reset --hard throws changes away.";
  if (name === "clean" && !has("--dry-run", /^-[a-zA-Z]*n/)) return "git clean removes files that nobody can bring back.";
  if (name === "restore" && (!has("--staged", /^-[a-zA-Z]*S/) || has("--worktree", /^-[a-zA-Z]*W/))) {
    return "git restore throws changes away. Only --staged alone is safe.";
  }
  if (name === "checkout") {
    if (has("--force", /^-[a-zA-Z]*[fpB]/) || (rest.includes("--") && !has("--ours", /^$/) && !has("--theirs", /^$/))) {
      return "This form of git checkout throws changes away.";
    }
    // A word that can only be a path, or that names a file or folder that exists: its changes are lost.
    const paths = rest.filter((word) => !word.startsWith("-"));
    if (!rest.includes("-b") && paths.some((word) => onlyPath(word) || existsSync(resolve(place ?? folder, word)))) {
      return "git checkout of a file or folder throws its changes away.";
    }
  }
  if (name === "switch" && (has("--force", /^-[a-zA-Z]*[fC]/) || has("--discard-changes", /^--force-create/))) {
    return "This form of git switch throws changes or commits away.";
  }
  if (name === "branch" && has("--force", /^-[a-zA-Z]*[DfM]/)) return "Forced changes of a branch are not part of a task.";
  if (name === "worktree" && sub !== "list") return "Only the commander makes and removes worktrees.";
  if (name === "stash" && ["drop", "clear", "pop"].includes(sub)) return "A stash may hold work of the user. Use git stash apply.";
  return undefined;
}

/**
 * Checks a command of the tool of GitHub.
 *
 * @param words - the words after `gh`
 * @returns why it is refused, or undefined
 */
function refuseGithub(words: string[]): string | undefined {
  const reason = "Changing something on GitHub is not part of a task. Only the user decides about it.";
  const plain: string[] = [];
  for (let i = 0; i < words.length; i++) {
    if (["-R", "--repo", "--hostname"].includes(words[i]!)) i++;
    else if (!words[i]!.startsWith("-")) plain.push(words[i]!);
  }
  const [group, action = ""] = plain;
  if (group === "api") {
    const method = words.find((_word, i) => ["-X", "--method"].includes(words[i - 1] ?? ""))?.toUpperCase() ?? words.join(" ").match(/(?:-X|--method=)([A-Za-z]+)/)?.[1]?.toUpperCase();
    // Fields make it send data, unless the method is said to be GET.
    const sends = words.some((word) => /^(-f|-F|--field|--raw-field|--input)($|=)/.test(word));
    return (method && method !== "GET") || (sends && method !== "GET") ? reason : undefined;
  }
  const changes = /^(create|merge|delete|close|edit|comment|review|upload|archive|unarchive|rename|transfer|run|rerun|cancel|enable|disable|reopen|ready|lock|unlock|sync|fork|set)$/;
  return changes.test(action) ? reason : undefined;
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
    if (below(path, folder) && gitData(path, folder)) return "The git data may not be removed.";
    if (within(folder, path)) return `${target} holds the whole work folder.`;
    if (below(path, folder)) continue;
    const temporary = [tmpdir(), "/tmp"].find((root) => below(path, root));
    if (!temporary) return `${target} is not inside the work folder.`;
    // A pattern right below the folder for temporary files also takes what others put there.
    if (/[*?[]/.test(relative(real(temporary), real(path)).split("/")[0]!)) return `${target} removes more than what the task made.`;
  }
  return undefined;
}

/**
 * Finds where the command really begins, behind variables, words of the shell and programs that start another one.
 *
 * @param words - the words of one command
 * @returns the position of the program, and whether it gets further words from `xargs`
 */
function program(words: string[]): { from: number; piped: boolean } {
  let from = 0;
  let piped = false;
  while (from < words.length) {
    const word = words[from]!;
    if (/^\w+=/.test(word) || KEYWORDS.has(word)) {
      from++;
    } else if (WRAPPERS.has(basename(word))) {
      piped ||= basename(word) === "xargs";
      // Options of these programs differ too much to be read, so the first program that is looked at counts.
      const next = words.findIndex((each, i) => i > from && CHECKED.has(basename(each)));
      if (next < 0) break;
      from = next;
    } else {
      break;
    }
  }
  return { from, piped };
}

/**
 * Checks a shell text. This is a best effort against mistakes: a script file or another language can do anything.
 *
 * @param text - the text
 * @param folder - the work folder
 * @param start - the folder the text runs in, or undefined when that is not known
 * @returns why it is refused, or undefined
 */
// TEST:guard.test.ts[commands]
function refuseShell(text: string, folder: string, start: string | undefined = folder): string | undefined {
  let at: string | undefined = start;
  /** The folders that `pushd` remembered. */
  const stack: (string | undefined)[] = [];
  for (const words of splitCommands(text)) {
    const { from, piped } = program(words);
    const name = basename(words[from] ?? "");
    const rest = words.slice(from + 1);
    let reason: string | undefined;
    if (name === "cd" || name === "pushd") {
      const target = rest.find((word) => !word.startsWith("-")) ?? "~";
      if (name === "pushd") stack.push(at);
      at = at === undefined || target.includes("$") || rest.includes("-") ? undefined : absolute(target, at);
    } else if (name === "popd") {
      at = stack.pop();
    } else if (name === "sudo" || name === "doas") {
      reason = "Commands with other rights are not part of a task.";
    } else if (STEERING.has(name)) {
      reason = "Only the commander steers terminals and agents.";
    } else if (name === "git") {
      reason = refuseGit(rest, folder, at);
    } else if (name === "rm" || name === "rmdir") {
      reason = piped ? "It is not clear what xargs hands to rm. Name the paths." : refuseRemoval(rest, folder, at);
    } else if (MANAGERS.has(name)) {
      // Words behind `--` belong to a script, for example the name of a test.
      const end = rest.indexOf("--");
      if (rest.slice(0, end < 0 ? rest.length : end).some((word) => PUBLIC_WORDS.has(word))) {
        reason = "Publishing is not part of a task. Only the user decides about it.";
      }
    } else if (name === "gh") {
      reason = refuseGithub(rest);
    } else if (name === "eval") {
      reason = refuseShell(rest.join(" "), folder, at);
    } else if (SHELLS.has(name)) {
      const option = rest.findIndex((word) => /^-[a-z]*c[a-z]*$/.test(word));
      if (option >= 0) reason = refuseShell(rest.slice(option + 1).find((word) => !/^[-+]/.test(word)) ?? "", folder, at);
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
// TEST:guard.test.ts[tools, planner, files, commands, git data, removal]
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
    if (gitData(path, folder)) return "The git data may only be changed by git itself.";
  }
  if (tool === "bash") return refuseShell(String(input.command ?? ""), folder);
  return undefined;
}
