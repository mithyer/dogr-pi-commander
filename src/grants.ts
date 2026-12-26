// What the user can allow the commander for good: a tool of a plugin, a command, or reading a folder. A command is remembered word by word,
// because one word more can turn reading into writing. Only paths, numbers and variables may be others the next time.

import { homedir } from "node:os";
import { isAbsolute } from "node:path";

/** One thing that is allowed for good. */
export type Grant = { plugin: string; tool: string } | { command: string } | { folder: string };

/** One thing that is allowed until the commander restarts: also a program, whatever code it is given. */
export type Passing = Grant | { program: string };

/** Everything that is allowed. */
export interface Allowed {
  /** Tools by the plugin they belong to, whatever they are called with. */
  tools: Record<string, string[]>;
  /** Commands, as {@link commandGrant} writes them. */
  commands: string[];
  /** Folders that may be read with everything in them. */
  folders: string[];
  /** Programs that may run any code, as {@link codeProgram} names them. A running commander remembers them; they are never saved. */
  programs?: string[];
}

/** What stands in a command for a path, a number or a variable. */
export const ANY = "<any>";

/**
 * Languages, package managers, builders and test runners. They run what they are given or what a file of the project tells them, so
 * allowing one of them for good would allow everything. The user can allow it until the commander restarts.
 */
const CODE = new Set([
  ...["node", "deno", "bun", "tsx", "ts-node", "swift", "java", "go", "Rscript"],
  ...["npm", "pnpm", "yarn", "cargo", "npx", "uvx", "uv", "pipx", "poetry", "bundle", "rake", "mix", "gem"],
  ...["make", "gmake", "cmake", "ninja", "just", "gradle", "mvn", "bazel", "xcodebuild", "fastlane", "pod"],
  ...["pytest", "jest", "vitest", "mocha", "playwright"],
  ...["sh", "bash", "zsh", "dash", "fish", "ksh"],
]);

/**
 * Programs that run code or other programs as well, and reach further than the project: other apps, containers, data bases, terminals.
 * They are looked at every time. The list cannot be complete; the user reads the command before allowing it.
 */
const REACHES_FURTHER = new Set([
  ...["osascript", "docker", "podman", "kubectl", "lldb", "gdb", "expect", "tmux", "screen", "open", "sqlite3", "psql", "mysql"],
  ...["vi", "vim", "nvim", "ed", "ex", "emacs"],
  ...["source", ".", "eval", "exec", "trap", "alias", "builtin"],
  ...["arch", "script", "sandbox-exec", "taskpolicy", "unbuffer", "flock", "watch", "parallel", "entr", "caffeinate", "stdbuf", "setsid", "chronic"],
]);

/** Languages whose programs often carry a version, such as `python3.12`. */
const VERSIONED = /^(python|pypy|ruby|perl|php|lua|tclsh|pip)[\d.]*$/;

/** What runs the code of a language, where the language has another name than its program. */
const LANGUAGES = new Map([["javascript", "node"], ["typescript", "node"], ["r", "Rscript"]]);

/** Words that say that a program changes something. The list cannot be complete either. */
const CHANGES = new Set([
  ...["add", "apply", "boot", "clean", "clear", "commit", "convert", "copy", "create", "delete", "deploy", "destroy", "disable", "drop"],
  ...["edit", "enable", "erase", "exec", "format", "import", "init", "install", "kill", "launch", "load", "login", "logout", "merge", "move"],
  ...["patch", "publish", "purge", "push", "put", "remove", "rename", "replace", "reset", "restart", "restore", "rm", "run", "send", "set"],
  ...["shutdown", "sign", "spawn", "start", "stop", "terminate", "uninstall", "unload", "update", "upgrade", "upload", "write"],
]);

/** Options that name a file to write or a program to run, or that make a command do more than show something. */
const GOES_FURTHER = /^(-o|--?([\w-]+-)?(out(put|file|dir)?|write|save|exec|eval|command|script|delete|force|fix)([-=]|$))/;

/**
 * Tells whether a text can name a tool that is allowed for good. A model may have written it, and the user reads it in a list.
 *
 * @param tool - the text
 * @returns true for one short line without special characters
 */
export function isToolName(tool: unknown): tool is string {
  return typeof tool === "string" && /^[\w.:/@ -]{1,120}$/.test(tool);
}

/**
 * Tells whether a text can be a command that is allowed for good.
 *
 * @param command - the text
 * @returns true for words with one space between them, without a path and without anything that means something to a shell
 */
export function isCommand(command: unknown): command is string {
  return typeof command === "string" && command.length <= 200 && command.split(" ").every((word) => /^([\w.:,@%+=-]+|([\w-]+=)?<any>)$/.test(word));
}

/**
 * Tells whether a text can be a folder that may be read for good.
 *
 * @param folder - the text
 * @returns true for an absolute path on one line
 */
export function isFolder(folder: unknown): folder is string {
  return typeof folder === "string" && isAbsolute(folder) && folder.length <= 1000 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(folder);
}

/**
 * Tells whether a value is something that can be allowed for good.
 *
 * @param grant - the value
 * @returns true when it is
 */
export function isGrant(grant: unknown): grant is Grant {
  if (typeof grant !== "object" || grant === null) return false;
  const { plugin, tool, command, folder } = grant as Record<string, unknown>;
  if (tool !== undefined) return typeof plugin === "string" && plugin !== "" && isToolName(tool);
  return command !== undefined ? isCommand(command) : isFolder(folder);
}

/**
 * Names a program that runs any code, the way the user can allow it until the commander restarts.
 *
 * @param name - the program as the command names it, or a language
 * @returns the name without a version, or undefined when it is no such program. One with a path in front can be any file.
 */
// TEST:grants.test.ts[codeProgram]
export function codeProgram(name: string): string | undefined {
  const versioned = VERSIONED.exec(name)?.[1];
  const program = versioned ?? LANGUAGES.get(name) ?? name;
  return versioned !== undefined || CODE.has(program) ? program : undefined;
}

/**
 * Writes a command the way it is allowed for good: every word as it is, and {@link ANY} for each path, number and variable.
 *
 * @param words - the program and its words
 * @param exists - tells whether a word names a file or folder that is there
 * @returns the command, or undefined when it has to be looked at every time
 */
// TEST:grants.test.ts[command]
export function commandGrant(words: string[], exists: (word: string) => boolean): string | undefined {
  const [program = "", ...rest] = words;
  if (codeProgram(program) !== undefined || REACHES_FURTHER.has(program)) return undefined;
  // Such a word could be the one that says what the program does.
  if (rest[0]?.includes("$")) return undefined;
  const parts = [program];
  for (const word of rest) {
    // Another address is another computer that hears of it.
    if (word.includes("://") || GOES_FURTHER.test(word)) return undefined;
    if (!word.startsWith("-") && word.split(/[:_-]/).some((part) => CHANGES.has(part))) return undefined;
    const [, name = "", value = ""] = /^(-{0,2}[\w-]+=)?(.*)$/s.exec(word)!;
    // An option stays as it is, and so does a word that may be a command of the program, such as `db:drop` or `show`, even when a file
    // has that name: only an ending makes it a file. One with spaces can be a program of its own, unless it is a file that is there.
    const free = /\s/.test(value) ? exists(value) : /^\d+(\.\d+)?$|^~|[/$]/.test(value) || (value.includes(".") && exists(value));
    parts.push(name + (free && !value.startsWith("-") ? ANY : value));
  }
  const command = parts.join(" ");
  return isCommand(command) ? command : undefined;
}

/**
 * Says for the user what is allowed.
 *
 * @param grant - what is allowed
 * @returns a few words that go on after "it may"
 */
export function grantText(grant: Passing): string {
  if ("program" in grant) return `run ${grant.program} with any code`;
  if ("tool" in grant) return `call ${grant.tool}, whatever it is called with`;
  return "command" in grant ? `run ${grant.command}` : `read everything in ${shortFolder(grant.folder)}`;
}

/**
 * Writes a folder with `~` for the home folder.
 *
 * @param folder - the absolute path
 * @returns the shorter form
 */
export function shortFolder(folder: string): string {
  return folder.startsWith(`${homedir()}/`) ? `~${folder.slice(homedir().length)}` : folder;
}
