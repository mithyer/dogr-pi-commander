// Decides which tool calls of an agent run, which are refused, and which somebody has to allow first. This catches mistakes. It is NOT a
// sandbox: a shell command can hide what it does, and a script the agent wrote is not looked into.

import { type Dirent, existsSync, lstatSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Language, languageOf, startedCommands } from "./code.ts";
import { type Allowed, type Grant, type Passing, codeProgram, commandGrant, isFolder } from "./grants.ts";
import type { Role } from "./roles.ts";
import { TASK_VAR, type Task } from "./tasks.ts";
import { installedIn } from "./version.ts";

/** The tools an agent can have: those of pi for files and commands, and `report` of the worker extension. */
const TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls", "report"];

/**
 * Names the tools of a role. What a planner may do with its shell is decided command by command, see {@link judgeLook}.
 *
 * @param role - the role
 * @param readOnly - whether the agent may not edit files
 * @returns the names
 */
// TEST:guard.test.ts[planner, read only]
export function agentTools(role: Role, readOnly = false): string[] {
  // A planner keeps `edit` and `write` for its plan; without a plan file they are refused.
  return readOnly && role !== "planner" ? TOOLS.filter((tool) => tool !== "edit" && tool !== "write") : TOOLS;
}

/** Programs that steer terminals or other agents. Only the commander and the user do that. */
const STEERING = new Set(["dgrs", "dgrn", "dgrm", "hc", "herdr"]);

/** Words of the shell that stand in front of a command and are not one. */
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "time", "coproc", "!"]);

/** Programs that start another one. The command they start is looked for among their words. */
const WRAPPERS = new Set([
  ...["command", "exec", "nohup", "time", "env", "builtin", "timeout", "xargs", "nice", "ionice", "stdbuf", "setsid", "caffeinate"],
  ...["chronic", "gtimeout", "xcrun", "arch", "script", "sandbox-exec", "taskpolicy", "unbuffer", "flock", "watch"],
]);

/**
 * Commands of `rtk` that run what is named behind them. Its other ones are named after the program they run, as in `rtk git push`.
 * Those of the second list may put the words together again and give them to a shell.
 */
const RTK_RUNS = new Set(["run", "bypass", "proxy"]);
const RTK_SHELLS = new Set(["err", "test", "summary"]);

/** Shells whose `-c` text is checked like a command of its own. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);

/** Programs that may run the text of a here-document as commands, also when it reaches them through a pipe. */
const RUNS_TEXT = new Set([...SHELLS, "fish", "ksh", "eval", "source", ".", "xargs", "ssh"]);

/** The beginning of a here-document: whether tabs before its lines are dropped, and the word that ends it, with or without quotes. */
const HERE = /<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|(\\?)([\w.+-]+))(?=[\s;|&<>()]|$)/y;

/** Package managers, and the words with which they change what is public. */
const MANAGERS = new Set(["npm", "pnpm", "yarn", "bun", "cargo"]);
const PUBLIC_WORDS = new Set(["publish", "unpublish", "yank"]);

/** Programs that talk to other computers. */
const NETWORK = new Set(["curl", "wget", "nc", "ncat", "socat", "ssh", "scp", "sftp", "telnet", "ftp"]);

/** An address of this computer, which `curl` and `wget` may ask without anybody allowing it. */
const LOCAL = /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?]|$)/;

/** Commands of git that talk to another computer. */
const REMOTE = new Set(["fetch", "pull", "clone", "ls-remote"]);

/** Programs with which a planner may make and remove temporary files. */
const SCRATCH_TOOLS = new Set(["mkdir", "touch", "tee", "cp", "mv", "rm", "rmdir"]);

/** Programs that only read, whatever their options are, and words of the shell that do no harm. A planner runs them. */
const READERS = new Set([
  ...["ls", "cat", "head", "tail", "wc", "nl", "tac", "rev", "cut", "tr", "paste", "join", "comm", "column", "fold", "expand"],
  ...["grep", "egrep", "fgrep", "zgrep", "zcat", "strings", "od", "diff", "cmp", "file", "stat", "du", "df", "jq"],
  ...["md5", "md5sum", "shasum", "sha256sum", "cksum"],
  ...["basename", "dirname", "realpath", "readlink", "pwd", "which", "type", "whoami", "id", "uname", "sw_vers", "date"],
  ...["ps", "sleep", "seq", "expr"],
  ...["echo", "printf", "true", "false", ":", "test", "[", "[["],
  ...["for", "case", "select", "done", "fi", "esac", "function", "break", "continue"],
  ...["return", "exit", "shift", "read", "wait", "unset", "cd", "pushd", "popd", "dirs"],
]);

/** Programs that read as well, unless one of these options makes them write a file or start another program. */
const READERS_BUT: Record<string, RegExp> = {
  sort: /^(-[a-zA-Z]*o|--output|--compress-program)/,
  rg: /^--(pre|hostname-bin)(=|$)/,
  tree: /^(-o|--output)/,
  fd: /^(-[a-zA-Z]*[xX]|--exec)/,
  // `set -a` hands every later variable to the programs.
  set: /^[-+][a-z]*[^-+euxo]|^allexport$/,
};

/** Programs that read one file and write to a second one when it is named. */
const SECOND_WRITES = new Set(["uniq", "xxd"]);

/** Programs that are there to change something. */
const CHANGERS = new Set([
  ...["rm", "rmdir", "mv", "cp", "ln", "mkdir", "touch", "tee", "truncate", "chmod", "chown", "install", "dd", "patch", "rsync", "unzip"],
  ...["kill", "pkill", "killall"],
]);

/** Words with which a package manager changes what is installed. */
const INSTALLS = new Set([
  ...["install", "i", "ci", "add", "remove", "rm", "uninstall", "update", "upgrade", "link", "unlink", "dedupe", "tap"],
]);

/** Programs that start another one, as a planner may use them: which of their options take the next word. */
const STARTERS: Record<string, RegExp> = {
  xargs: /^-[nIPLsdEJRSa]$/,
  timeout: /^-[ks]$/,
  nice: /^-n$/,
  env: /^-[uC]$/,
  command: /^(?!)/,
  nohup: /^(?!)/,
  xcrun: /^--?(sdk|toolchain)$/,
};

/** Variables that change how a program writes its text and nothing else. */
const PLAIN_VARIABLES = /^((LC_\w+|LANG|LANGUAGE|TZ|COLUMNS|IFS|NO_COLOR|CLICOLOR|FORCE_COLOR)=|(GIT_)?PAGER=(cat)?$)/;

/**
 * What the plugin pi-rtk-optimizer puts in front of every command: the file in which `rtk` keeps its statistics. Without it here no command
 * would count as reading. Any other file is asked about, because `rtk` writes to it.
 */
const RTK_HISTORY = `RTK_DB_PATH=${join(tmpdir(), "pi-rtk-optimizer", "history.db")}`;

/** Settings of git on its command line that change how it writes its text and nothing else. */
const PLAIN_SETTINGS =
  /^((color|log)\.[\w.]+|core\.(quotepath|abbrev)|diff\.(renames|renamelimit|algorithm|context))=|^core\.pager=(cat)?$/i;

/** A word that sets a variable: its name, whether the value is added to the old one, and the value. */
const SETS = /^(\w+)(\+?)=([^]*)$/;

/** A value that is nothing but words, without anything that means something to a shell. */
const PLAIN_VALUE = /^[\w.,:=@%+\/-]+( +[\w.,:=@%+\/-]+)*$/;

/** Every program that is looked at, so that it is also found behind a wrapper. */
const CHECKED = new Set([
  ...[...STEERING, ...SHELLS, ...MANAGERS, ...NETWORK],
  ...["rtk", "git", "gh", "rm", "rmdir", "sudo", "doas", "eval", "rsync", "brew", "security", "crontab", "launchctl"],
]);

/** Folders in which browsers keep cookies, stored passwords and the history, below the home folder. */
const BROWSERS = [
  ...["Google/Chrome", "Chromium", "BraveSoftware", "Microsoft Edge", "Arc", "Vivaldi", "com.operasoftware.Opera", "Firefox"].map((name) => `Library/Application Support/${name}`),
  ...["Library/Safari", "Library/Containers/com.apple.Safari", "Library/Cookies"],
  ...[".config/google-chrome", ".config/chromium", ".config/BraveSoftware", ".config/microsoft-edge", ".mozilla"],
];

/**
 * Known places with passwords, keys and logins, below the home folder. No agent reads or writes them, and nobody can allow it. So the list has
 * only what holds a login or a history that can show one, and never the whole folder with the settings of a program. It is not complete.
 */
// TEST:guard.test.ts[protected], worker.test.ts[place of keys]
const SECRETS = [
  ...[".ssh", ".aws", ".gnupg", ".kube", ".netrc", ".npmrc", ".docker/config.json", ".config/gh", ".config/dogr", "Library/Keychains"],
  ...[".pi/agent/auth.json", ".pi/agent/models.json", ".pi/agent/mcp.json", ".codex/auth.json", ".claude/.credentials.json"],
  ...[".git-credentials", ".config/git/credentials", ".config/gcloud", ".azure", ".cargo/credentials", ".cargo/credentials.toml", ".pypirc"],
  ...[".config/op", ".config/rclone", ".password-store", ".zsh_history", ".bash_history"],
  ...BROWSERS,
];

/** Places below the home folder that decide what runs later. `edit` and `write` never change them. */
const STARTUP = [
  ...[".zshrc", ".zshenv", ".zprofile", ".zlogin", ".bashrc", ".bash_profile", ".profile", ".gitconfig", ".config/git", ".pi", ".config/dogr-pi-commander"],
  "Library/LaunchAgents",
];

/** Words of `security` that hand out what the keychain holds. */
const KEYCHAIN_SECRETS = /^(find-(generic|internet)-password|dump-keychain|export)$/;

/** Options with which `find` runs a command. */
const FIND_RUNS = /^-(exec|execdir|ok|okdir)$/;

/** Devices that only take or give a stream. */
const DEVICES = /^\/dev\/(null|stdin|stdout|stderr|fd\/\d+)$/;

/** What the guard needs to know about the work of an agent. */
export interface Work extends Pick<Task, "role" | "folder" | "around" | "plan" | "readOnly" | "planCheck"> {
  /** The folder with the files of the commander for all spaces; no agent changes anything there. */
  state?: string;
  /** The folder of pi's settings and logins, when it is not the usual one. */
  pi?: string;
  /**
   * What belongs to dgrm itself, see {@link ownPlaces}: an agent may read it, and nobody can allow it to change anything there. Only agents
   * have it. The commander has no tool that writes, and the user judges its calls.
   */
  own?: string[];
  /** What the user allowed for good. Only the commander has it: for its agents the commander decides, call by call. */
  allowed?: Allowed;
}

/** Something that somebody has to allow first. */
export interface Ask {
  /** Why. */
  ask: string;
  /** Set for a planner when the call changes files or may do so. Everybody else changes files anyway. */
  writes?: true;
  /** What the user can allow the commander for good, so that such a call runs by itself. Without it every call has to be looked at. */
  always?: Grant[];
  /** What the user can allow until the commander restarts, when a part of the call runs any code and nothing can be allowed for good. */
  session?: Passing[];
  /** Further reasons, when more than one thing has to be allowed. */
  also?: string[];
  /**
   * The folders in which git throws something away: changes that are not committed, or where a branch, a tag or a stash points. Whoever
   * lets the call run has to keep before what they hold, see `hold` in `src/snapshot.ts`.
   */
  loses?: string[];
  /** The folders outside of the work folder, when reading them is all that has to be allowed. */
  reads?: string[];
  /**
   * Set when the call may change something in a folder that holds files of dgrm, in the one of pi, whose plugins run inside of dgrm, or a file
   * that decides what runs later. Plain code cannot tell what it does there, so such a call waits for the commander also when the user lets
   * the others through.
   */
  near?: true;
}

/** Why a tool call does not simply run: it is refused for good, or somebody has to allow it first. */
export type Verdict = { refuse: string } | Ask;

/** Why a command of a planner is not known to only read; `changes` is set when it is known to change something. */
interface Look {
  reason: string;
  changes?: true;
  /** The program and its words, when nothing is wrong but that nobody knows the program. The user may know it. */
  unknown?: string[];
  /** The program, when it is known but its script can do more than read. It then counts like one that runs any code. */
  code?: string;
}

/** One command of a shell text. */
interface Command {
  /** The program and its parameters, as written. */
  words: string[];
  /** Those of its words and targets in which a `*`, `?` or `[` stands outside of quotes. In all others these are plain text. */
  patterns: Set<string>;
  /** The targets of its redirections. */
  targets: { word: string; writes: boolean }[];
  /** The name of the function that begins here. The commands of its body follow. */
  defines?: string;
  /** Set when lists in braces stand for more than {@link MOST_WORDS}. Then a word is not written out, and nobody knows what it names. */
  tooMany?: true;
  /** Set when it stands between backquotes or beside them, so that what it prints is run or handed on. */
  ticks?: true;
  /** What stands in its here-documents, and whether the shell leaves it as it is, because the word that ends it has quotes. */
  texts?: { text: string; quoted: boolean }[];
}

/** Git commands that only read, so they may look into another repository. */
const READING = new Set([
  ...["log", "show", "diff", "status", "rev-parse", "ls-files", "ls-tree", "blame", "grep", "cat-file", "describe", "rev-list"],
  ...["shortlog", "merge-base", "name-rev", "for-each-ref", "var", "version", "help", "diff-tree", "diff-index", "diff-files"],
  ...["show-ref", "show-branch", "check-ignore", "check-attr", "count-objects", "cherry", "range-diff", "whatchanged", "annotate"],
  // It tries a merge in the store of git: no branch, no file and no index changes.
  "merge-tree",
]);

/**
 * Git commands with which a coder does its usual work and which change something. Every other command that does not only read waits
 * until it is allowed: a list of what is forbidden is never complete. `branch`, `commit` and `stash` are looked at further.
 */
const USUAL = new Set(["add", "apply", "branch", "commit", "config", "init", "mv", "restore", "revert", "rm", "stash"]);

/** Git commands that make or move commits, which is not what a debugger is for. */
const COMMITTING = new Set(["am", "cherry-pick", "commit", "merge", "pull", "rebase", "revert"]);

/** Options with which `git branch` changes a branch that is there, also in the short forms that git takes, such as `--del`. */
const BRANCH_CHANGES = /^(-u.*|-[a-zA-Z]*[cdm][a-zA-Z]*|--(cop|d|mo|set-u|un|e)[\w-]*(=.*)?)$/;

/** Options with which `git branch` only lists, also when a name or a commit follows. */
const BRANCH_LISTS = /^(-[alrv]+|--(list|all|remotes|verbose|show-current|contains|no-contains|merged|no-merged|points-at|format|sort)(=.*)?)$/;

/** Options with which `git tag` only lists or verifies. */
const TAG_LISTS = /^(-[lv]|-n\d*|--(list|verify|contains|no-contains|merged|no-merged|points-at|format|sort)(=.*)?)$/;

/** What a shell writes the names of files in the place of: `*`, `?` and `[...]`. Lists in braces are written out before, see `writtenOut`. */
const WILD = /\*|\?|\[[^\]]*\]/;

/** The most words that are written out of lists in braces that multiply, as in `{a..z}{a..z}`, for all of one text together. */
const MOST_WORDS = 1_000;

/** The most paths that a word with such a pattern is looked at for. */
const MOST_MATCHES = 5_000;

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
 * Tells whether two folders are the same or one of them holds the other. Who works in one of them can change files of the other then: a
 * project and its submodule overlap, two submodules do not.
 *
 * @param one - the one folder
 * @param other - the other one
 * @returns true when they do
 */
// TEST:guard.test.ts[overlap]
export function overlap(one: string, other: string): boolean {
  return within(one, other) || within(other, one);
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
export function absolute(path: string, base: string): string {
  return resolve(whole(path, base));
}

/** The spaces beside the plain one that pi's own tools take for one. */
const SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/**
 * Finds how a path may be read: when there is no file of that name, pi looks for the one with plain spaces (`readCandidates` of pi 1.11.0),
 * and a plugin can do the same. The other names that pi tries differ in no place that is refused.
 *
 * @param path - the path as the model wrote it
 * @returns the path, and the one with plain spaces when that is another one
 */
// TEST:guard.test.ts[spaces]
function spellings(path: string): string[] {
  const text = path.startsWith("file://") ? fileURLToPath(path) : path;
  const plain = text.replace(SPACES, " ");
  return plain === text ? [path] : [path, plain];
}

/** The same with every `..` left in, because what `link/..` means depends on who reads it, see {@link readings}. */
function whole(path: string, base: string): string {
  if (path.startsWith("file://")) return fileURLToPath(path);
  if (path === "~" || path.startsWith("~/")) return `${homedir()}${path.slice(1)}`;
  return isAbsolute(path) ? path : `${base}/${path}`;
}

/**
 * Finds both ways to read a path. The shell itself and pi's own tools take the part before a `..` off the text (tried with pi 1.12.0 on
 * 2026-12-27), while the system, and with it every program, follows a link there first.
 *
 * @param path - the path from {@link whole}
 * @returns the path as text, and as the system reads it when that can be something else
 */
// TEST:guard.test.ts[links]
const readings = (path: string): string[] => (/\/\.\.(\/|$)/.test(path) ? [resolve(path), path] : [path]);

/**
 * Finds the bracket that closes a `$(`. Brackets inside of quotes and of here-documents do not count, and neither do quotes in a document:
 * an apostrophe in a commit message would hide everything behind it. In a comment or a calculation `<<` begins no document. Where that is
 * not certain it is taken for none, because a document that is none would hide commands.
 *
 * @param text - the text
 * @param from - the position behind the opening bracket
 * @returns the position of the closing one, or the end of the text
 */
// TEST:guard.test.ts[message]
function closing(text: string, from: number): number {
  let open = 1;
  let quote = "";
  /** The here-documents that begin behind this line. */
  const awaited: { end: string; tabs: boolean }[] = [];
  for (let i = from; i < text.length; i++) {
    const char = text[i]!;
    if (char === "\\" && quote !== "'") i++;
    else if (quote) {
      if (char === quote) quote = "";
      else if (quote === '"' && char === "$" && text[i + 1] === "(") i = closing(text, i + 2);
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "<" && text[i - 1] !== "<") {
      HERE.lastIndex = i;
      const [mark, dash, single, double, , bare] = HERE.exec(text) ?? [];
      const line = text.slice(text.lastIndexOf("\n", i) + 1, i);
      if (mark === undefined || /(^|[\s;|&()])#/.test(line) || /\(\(|[\w$]\[/.test(text.slice(from - 1, i))) continue;
      awaited.push({ end: (single ?? double ?? bare)!, tabs: dash === "-" });
      i += mark.length - 1;
    } else if (char === "\n") {
      for (const { end, tabs } of awaited.splice(0)) i = hereDocument(text, i + 1, end, tabs)?.next ?? i;
    } else if (char === "(") open++;
    else if (char === ")" && --open === 0) return i;
  }
  return text.length;
}

/**
 * Writes a number in the place of each `$(...)` that is known to give one.
 *
 * @param text - the text
 * @param counts - tells whether what stands between `$(` and `)` gives a number
 * @returns the text with `1` in these places
 */
function countedOut(text: string, counts: (inner: string) => boolean): string {
  let found = "";
  for (let i = 0; i < text.length; i++) {
    const end = text.startsWith("$(", i) ? closing(text, i + 2) : -1;
    if (end >= 0 && counts(text.slice(i + 2, end))) {
      found += "1";
      i = end;
    } else found += text[i];
  }
  return found;
}

/**
 * Splits what stands between `$(` and `)`.
 *
 * @param text - the text between them
 * @returns its commands; for `$((...))`, which only calculates, those in a `$(...)` of the calculation
 */
function inside(text: string): Command[] {
  return /^\([^()`]*\)$/.test(countedOut(text, () => true)) ? substitutions(text) : splitShell(text);
}

/**
 * Finds the commands that a text in double quotes runs: `$(...)` and the older form between backticks.
 *
 * @param text - the text between the quotes
 * @returns the commands of each, one after the other
 */
function substitutions(text: string): Command[] {
  const found: Command[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      found.push(...splitShell(text.slice(i + 1, end < 0 ? text.length : end)).map((command) => ({ ...command, ticks: true as const })));
      i = end < 0 ? text.length : end;
    } else if (text[i] === "$" && text[i + 1] === "(") {
      const end = closing(text, i + 2);
      found.push(...inside(text.slice(i + 2, end)));
      i = end;
    }
  }
  return found;
}

/**
 * Writes out a list in braces: `src/{a,b}.ts` stands for two words, and `{a..c}` for three. A range of longer numbers stays as it is.
 *
 * @param word - the word; a zero character stands for each brace, which tells them from braces in quotes
 * @param most - how many words lists that multiply may give. One list alone gives no more than its text is long, or a few dozen
 * @returns the words, and whether lists multiplied; undefined when they would be more, which is known before any of them is made
 */
// TEST:guard.test.ts[split]
function writtenOut(word: string, most: number): { words: string[]; multiplied: boolean } | undefined {
  // Every second part is a list.
  const parts = word.split("\0").map((part, i) => {
    if (i % 2 === 0) return [part];
    if (part.includes(",")) return part.split(",");
    if (!/^\w\.\.\w$/.test(part)) return [`{${part}}`];
    const [from, to] = [part.charCodeAt(0), part.charCodeAt(3)];
    return Array.from({ length: Math.abs(to - from) + 1 }, (_each, at) => String.fromCharCode(Math.min(from, to) + at));
  });
  const multiplied = parts.filter((each) => each.length > 1).length > 1;
  if (multiplied && parts.reduce((count, each) => count * each.length, 1) > most) return undefined;
  return { words: parts.reduce((words, each) => words.flatMap((start) => each.map((part) => start + part)), [""]), multiplied };
}

/**
 * Finds the text of a here-document.
 *
 * @param text - the whole text
 * @param from - the position where the first line of the document begins
 * @param end - the word that ends it, alone on its line
 * @param tabs - whether tabs may stand before that word
 * @returns the document and the position behind the line that ends it, or undefined when nothing does
 */
function hereDocument(text: string, from: number, end: string, tabs: boolean): { body: string; next: number } | undefined {
  for (let at = from; ; ) {
    const stop = text.indexOf("\n", at);
    const line = text.slice(at, stop < 0 ? text.length : stop);
    if ((tabs ? line.replace(/^\t+/, "") : line) === end) return { body: text.slice(from, at), next: stop < 0 ? text.length : stop };
    if (stop < 0) return undefined;
    at = stop + 1;
  }
}

/**
 * Splits a shell text into its commands. Quotes and backslashes are understood; brackets and pipes end a command, so that the one
 * inside is seen as well.
 *
 * @param text - the text
 * @returns the commands; one that stands in `$(...)` comes before the command that holds it
 */
function splitShell(text: string): Command[] {
  const next = (): Command => ({ words: [], targets: [], patterns: new Set() });
  const commands: Command[] = [next()];
  let word: string | undefined;
  /** How many words lists that multiply may still give. */
  let room = MOST_WORDS;
  /** Whether the word has a sign of a pattern outside of quotes. */
  let wild = false;
  /** Set when the next word is the target of a redirection: whether it is written. */
  let target: boolean | undefined;
  /** The here-documents that begin behind this line. */
  const awaited: { end: string; tabs: boolean; quoted: boolean; command: Command }[] = [];
  const endWord = () => {
    if (word === undefined) return;
    const written = writtenOut(word, room);
    if (!written) commands.at(-1)!.tooMany = true;
    if (written?.multiplied) room -= written.words.length;
    for (const each of written?.words ?? [word.replaceAll("\0", " ")]) {
      if (wild) commands.at(-1)!.patterns.add(each);
      if (target === undefined) commands.at(-1)!.words.push(each);
      else commands.at(-1)!.targets.push({ word: each, writes: target });
    }
    target = undefined;
    word = undefined;
    wild = false;
  };
  /** Reads the mark of a here-document. One that nothing ends is none, so that what follows is not taken for harmless text. */
  const here = (at: number): RegExpExecArray | undefined => {
    HERE.lastIndex = at;
    const found = HERE.exec(text);
    const line = text.indexOf("\n", at);
    return found && line >= 0 && hereDocument(text, line + 1, (found[2] ?? found[3] ?? found[5])!, found[1] === "-") ? found : undefined;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (char === "\\") {
      // A backslash before a line break only continues the line.
      if (text[++i] !== "\n") word = (word ?? "") + (text[i] ?? "");
    } else if (char === "'" || char === '"') {
      word ??= "";
      let quoted = "";
      /** The same without the backslashes, except in `$(...)`: there they belong to the commands. */
      let plain = "";
      for (i++; i < text.length && text[i] !== char; i++) {
        if (char === '"' && text[i] === "\\") {
          quoted += text[i]!;
          i++;
          plain += text[i] ?? "";
          quoted += text[i] ?? "";
          continue;
        } else if (char === '"' && text[i] === "$" && text[i + 1] === "(") {
          // Quotes in there do not end this one.
          const end = closing(text, i + 2);
          quoted += text.slice(i, end + 1);
          plain += text.slice(i, end + 1);
          i = end;
          continue;
        }
        quoted += text[i] ?? "";
        plain += text[i] ?? "";
      }
      if (char === '"') commands.splice(commands.length - 1, 0, ...substitutions(quoted));
      word += plain;
    } else if (char === "#" && word === undefined) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (char === "<" && here(i)) {
      const [mark, dash, single, double, slash, bare] = here(i)!;
      if (/^\d+$/.test(word ?? "")) word = undefined;
      endWord();
      awaited.push({ end: (single ?? double ?? bare)!, tabs: dash === "-", quoted: !bare || slash !== "", command: commands.at(-1)! });
      i += mark.length - 1;
    } else if (char === "<" || char === ">") {
      // A number right before it names the stream and is no word of the command.
      if (/^\d+$/.test(word ?? "")) word = undefined;
      endWord();
      let writes = char === ">";
      while (i + 1 < text.length && "<>&|".includes(text[i + 1]!)) writes = text[++i] === ">" || writes;
      // `2>&1` names a stream and no file.
      const stream = text[i] === "&" ? /^(\d+-?|-)(?=[\s;|&<>()]|$)/.exec(text.slice(i + 1)) : null;
      if (stream) i += stream[0].length;
      else target = writes;
    } else if (char === "$" && text[i + 1] === "(") {
      const end = closing(text, i + 2);
      commands.splice(commands.length - 1, 0, ...inside(text.slice(i + 2, end)));
      word = (word ?? "") + text.slice(i, end + 1);
      i = end;
    } else if (char === "{" && word?.endsWith("$") && /^\{[^{}()`'"\\]*\}/.test(text.slice(i))) {
      // `${HOME}` and `${name%%|*}` are one word. Braces that can hold a command are taken apart below.
      const end = text.indexOf("}", i);
      word += text.slice(i, end + 1);
      i = end;
    } else if (char === "{" && /^\{[^\s{}()`'"\\;|&<>]*(,|\.\.)[^\s{}()`'"\\;|&<>]*\}/.test(text.slice(i))) {
      const end = text.indexOf("}", i);
      word = `${word ?? ""}\0${text.slice(i + 1, end)}\0`;
      wild ||= WILD.test(text.slice(i, end));
      i = end;
    } else if (char === "{" && text[i + 1] === "}") {
      // `find` puts a path in its place.
      word = `${word ?? ""}{}`;
      i++;
    } else if (char === "(" && word !== undefined && !commands.at(-1)!.words.length && /^\(\s*\)/.test(text.slice(i))) {
      commands.at(-1)!.defines = word;
      word = undefined;
      commands.push(next());
      i = text.indexOf(")", i);
    } else if (";|&\n(){}`".includes(char)) {
      endWord();
      target = undefined;
      if (char === "`") commands.at(-1)!.ticks = true;
      commands.push(next());
      if (char === "`") commands.at(-1)!.ticks = true;
      if (char !== "\n") continue;
      for (const { end, tabs, quoted, command } of awaited.splice(0)) {
        const found = hereDocument(text, i + 1, end, tabs);
        // Then it is read as commands, which asks more and not less.
        if (!found) break;
        (command.texts ??= []).push({ text: found.body, quoted });
        // Without quotes around the word the shell fills in the document, and runs what stands in `$(...)`.
        if (!quoted) commands.splice(commands.length - 1, 0, ...substitutions(found.body));
        i = found.next;
      }
    } else if (/\s/.test(char)) {
      endWord();
    } else {
      word = (word ?? "") + char;
      wild ||= "*?[".includes(char);
    }
  }
  endWord();
  return commands.filter(({ words, targets, defines }) => words.length > 0 || targets.length > 0 || defines !== undefined);
}

/**
 * Puts the value in the place of a variable that stands where a program is named, as in `G="git --no-pager"; $G log`, so that the
 * command is judged by what it runs. Only a value that is certain counts: the text sets it before, on its own, and nowhere to anything
 * else. Variables among the parameters stay as they are. Whether the line that sets it is reached is not looked at.
 *
 * @param commands - the commands of one text
 * @returns the same commands with those programs written out
 */
// TEST:guard.test.ts[variable]
function spelledOut(commands: Command[]): Command[] {
  const values = new Map<string, string | undefined>();
  for (const { words } of commands) {
    const alone = words.every((word) => SETS.test(word));
    for (const word of words) {
      const [, name, more, value = ""] = SETS.exec(word) ?? [];
      // `for G in`, `read G` and `unset G` change it as well, and there its name is a word of its own.
      if (name === undefined) values.set(word, undefined);
      else {
        const certain = alone && !more && PLAIN_VALUE.test(value) && (!values.has(name) || values.get(name) === value);
        values.set(name, certain ? value : undefined);
      }
    }
  }
  /** The variables that are set by now. */
  const ready = new Set<string>();
  return commands.map((command) => {
    const { words } = command;
    const at = words.findIndex((word) => !SETS.test(word) && !KEYWORDS.has(word));
    if (at < 0) {
      for (const word of words) ready.add(SETS.exec(word)?.[1] ?? "");
      return command;
    }
    // Behind a program that starts another one, any word can be that other one.
    const starts = WRAPPERS.has(basename(words[at]!)) || basename(words[at]!) === "rtk";
    const written = words.flatMap((word, i) => {
      const [, plain, braced] = (i === at || (starts && i > at) ? /^\$(?:(\w+)|\{(\w+)\})$/.exec(word) : null) ?? [];
      const name = plain ?? braced;
      return (name !== undefined && ready.has(name) && values.get(name)?.split(/ +/)) || [word];
    });
    return { ...command, words: written };
  });
}

/**
 * Splits a shell text into its commands and their words. Redirections and their targets are left out.
 *
 * @param text - the text
 * @returns the words of each command
 */
// TEST:guard.test.ts[split]
export function splitCommands(text: string): string[][] {
  return splitShell(text).flatMap(({ words }) => (words.length ? [words] : []));
}

/**
 * Tells whether `git config` only reads.
 *
 * @param words - the words after `config`
 * @returns true when it changes nothing
 */
function configReads(words: string[]): boolean {
  const plain = words.filter((word) => !word.startsWith("-"));
  const reads = words.some((word) => /^(--get.*|--list|-l)$/.test(word)) || ["get", "list"].includes(plain[0] ?? "");
  const edits = words.some((word) => /^(--unset.*|--add|--replace-all|--remove-section|--rename-section|--edit|-e)$/.test(word));
  // Without a word for it, a name alone reads and a name with a value writes.
  return reads || (!edits && plain.length < 2);
}

/**
 * Checks a change of git's settings.
 *
 * @param words - the words after `config`
 * @returns why it is refused, or undefined
 */
function refuseConfig(words: string[]): string | undefined {
  if (configReads(words)) return undefined;
  if (words.includes("--global") || words.includes("--system")) return "The settings of the user are not part of a task.";
  if (words.some((word) => word.startsWith("alias."))) return "An alias would hide what a later command does.";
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
 * Tells whether a git command that is not refused only reads.
 *
 * @param name - the command
 * @param rest - its words
 * @returns true when it changes nothing in the repository
 */
// TEST:guard.test.ts[git]
function gitReads(name: string, rest: string[]): boolean {
  const plain = rest.filter((word) => !word.startsWith("-"));
  const any = (pattern: RegExp) => rest.some((word) => pattern.test(word));
  // No command at all is `git --version`. Of `clean`, `reflog`, `symbolic-ref` and `worktree` only the reading forms are not refused.
  if (!name || READING.has(name) || ["archive", "clean", "ls-remote", "reflog", "symbolic-ref", "worktree"].includes(name)) return true;
  if (name === "branch") return !any(BRANCH_CHANGES) && (!plain.length || any(BRANCH_LISTS));
  if (name === "tag") return !plain.length || any(TAG_LISTS);
  if (name === "config") return configReads(rest);
  if (name === "remote") return !plain.length || plain[0] === "get-url";
  if (name === "stash") return rest[0] === "list" || rest[0] === "show";
  if (name === "submodule") return !plain.length || plain[0] === "status" || plain[0] === "summary";
  return false;
}

/**
 * Says why a git command that changes the repository has to be allowed before a coder runs it.
 *
 * @param name - the command
 * @param rest - its words
 * @param place - the folder git works in
 * @returns why, or undefined when it is usual work
 */
// TEST:guard.test.ts[git]
function askGit(name: string, rest: string[], place: string): string | undefined {
  if (name === "reset") {
    // Taking files out of the index is usual; anything else may move the branch.
    const dash = rest.indexOf("--");
    const paths = dash >= 0 && dash < rest.length - 1;
    const names = (word: string) => word.startsWith("-") || word === "HEAD" || onlyPath(word) || existsSync(resolve(place, word));
    return paths || rest.every(names) ? undefined : "git reset moves the branch away from commits that are there.";
  }
  if (name === "commit" && rest.some((word) => word.startsWith("--am"))) return "git commit --amend replaces a commit that is there.";
  if (name === "rebase") return "git rebase rewrites commits that are there.";
  if (name === "checkout" || name === "switch") return `git ${name} changes the branch or commit that is checked out.`;
  if (name === "merge" || name === "cherry-pick") return `git ${name} brings in commits of another branch.`;
  const unusual =
    !USUAL.has(name) ||
    (name === "branch" && rest.some((word) => BRANCH_CHANGES.test(word))) ||
    (name === "stash" && rest[0] !== undefined && !rest[0].startsWith("-") && !["apply", "create", "push", "save"].includes(rest[0]));
  return unusual ? `git ${name} is not among the git commands of the usual work.` : undefined;
}

/**
 * Tells whether a path lies in a folder for temporary files and has nothing to do with the work folder.
 *
 * @param path - an absolute path
 * @param folder - the work folder
 * @returns true when nothing of the project is there
 */
function inScratch(path: string, folder: string): boolean {
  return (within(path, tmpdir()) || within(path, "/tmp")) && !within(path, folder) && !within(folder, path);
}

/**
 * Looks at a git command of a planner.
 *
 * @param name - the command
 * @param rest - its words
 * @returns what it may do beside reading, or undefined when it only reads
 */
// TEST:guard.test.ts[planner's shell]
function gitLook(name: string, rest: string[]): Look | undefined {
  if (!gitReads(name, rest)) {
    const changes = USUAL.has(name) || COMMITTING.has(name) || ["checkout", "switch", "reset"].includes(name);
    if (changes) return { reason: `git ${name} changes the repository.`, changes };
    return { reason: `git ${name} is not among the git commands that only read.` };
  }
  const writes = rest.some((word) => /^--output(=|$)/.test(word) || (name === "archive" && /^-o/.test(word)));
  if (writes) return { reason: "This writes a file.", changes: true };
  const starts = rest.some((word) => word === "--ext-diff" || (name === "grep" && /^(-O|--open-files-in-pager)/.test(word)));
  return starts ? { reason: "git would start another program." } : undefined;
}

/**
 * Puts what a command of a planner may do beside reading before somebody who decides. The commander itself is judged like a planner
 * without a plan file, and what is known to change something is not for it.
 *
 * @param look - what was found
 * @param work - the work
 * @param asks - takes what somebody has to allow first
 * @param command - the command as the user can allow it for good, if that is possible
 * @param code - the program that the user can allow until the commander restarts, if it runs any code
 * @returns why it is refused, or undefined
 */
function takeLook(look: Look | undefined, work: Work, asks: Ask[], command?: string, code?: string): string | undefined {
  if (!look) return undefined;
  if (look.changes && !work.plan) return `${look.reason} The commander changes nothing itself.`;
  if (command !== undefined && work.allowed?.commands.includes(command)) return undefined;
  if (code !== undefined && work.allowed?.programs?.includes(code)) return undefined;
  const always = command === undefined ? {} : { always: [{ command }] };
  asks.push({ ask: look.reason, writes: true, ...always, ...(code === undefined ? {} : { session: [{ program: code }] }) });
  return undefined;
}

/** Why something is not thrown away of which nobody knows what it is. */
const UNCLEAR = "It is not clear what that would be, so it cannot be kept before. Go into the folder first, and leave out settings of git.";

/** Sets a variable that can send git to other files or give it other settings. Those left out only choose a program for texts. */
const GIT_VARIABLE = /\bGIT_(?!(PAGER|EDITOR|SEQUENCE_EDITOR|TERMINAL_PROMPT)=)\w+=/;

/**
 * Tells whether a word is an option, also in a short form: git takes `--har` for `--hard`. A form that could be another option counts as
 * well, so this is only for options that do harm.
 *
 * @param word - the word
 * @param long - the option in full
 * @returns whether git may take it for that option
 */
// TEST:guard.test.ts[short forms]
function means(word: string, long: string): boolean {
  const [name = ""] = word.split("=");
  return name.length > 2 && long.startsWith(name);
}

/**
 * Tells whether `git clean` only shows what it would remove.
 *
 * @param rest - its words
 * @returns true for a dry run. The `n` in `-en` is a pattern and no option.
 */
function onlyShows(rest: string[]): boolean {
  return rest.some((word) => word === "--dry-run" || /^-[a-df-zA-Z]*n/.test(word));
}

/**
 * Says what a git command throws away that can be kept before.
 *
 * @param name - the command
 * @param rest - its words
 * @param place - the folder git works in
 * @returns the reason, or undefined when it throws nothing away
 */
// TEST:guard.test.ts[thrown away, short forms]
function throwsAway(name: string, rest: string[], place: string): string | undefined {
  const has = (long: string, short: RegExp) => rest.some((word) => means(word, long) || short.test(word));
  const plain = rest.filter((word) => !word.startsWith("-"));
  if (name === "reset" && (has("--hard", /^$/) || has("--merge", /^$/))) return "This form of git reset throws changes away.";
  // Without these options they leave the files alone: the usual way to put a patch together in an index of its own.
  if ((name === "read-tree" && has("--update", /^-[a-zA-Z]*u/)) || (name === "checkout-index" && has("--force", /^-[a-zA-Z]*f/))) {
    return `This form of git ${name} throws changes away.`;
  }
  if (name === "clean" && !onlyShows(rest)) return "git clean removes files that were never committed.";
  if (name === "restore") {
    // The value of `-s` can hold an `S`, too.
    const index = rest.some((word) => word === "--staged" || /^-[a-rt-zA-Z]*S/.test(word));
    return index && !has("--worktree", /^-[a-zA-Z]*W/) ? undefined : "git restore throws changes away. Only --staged alone does not.";
  }
  if (name === "checkout") {
    if (has("--force", /^-[a-zA-Z]*[fpB]/) || rest.includes("--") || has("--pathspec-from-file", /^$/)) {
      return "This form of git checkout throws changes away.";
    }
    // A word that can only be a path, or that names a file or folder that exists: its changes are lost.
    if (!rest.includes("-b") && plain.some((word) => onlyPath(word) || existsSync(resolve(place, word)))) {
      return "git checkout of a file or folder throws its changes away.";
    }
  }
  if (name === "switch" && (has("--force-create", /^-[a-zA-Z]*[fC]/) || has("--discard-changes", /^$/))) {
    return "This form of git switch throws changes or commits away.";
  }
  if (name === "branch" && has("--force", /^-[a-zA-Z]*[DfMC]/)) return "This removes or moves a branch, whatever only it holds.";
  if (name === "tag" && (has("--delete", /^-[a-zA-Z]*[df]/) || has("--force", /^$/))) return "This removes or moves a tag.";
  if (name === "stash" && ["drop", "clear", "pop"].includes(plain[0] ?? "")) return `git stash ${plain[0]} removes a stash.`;
  return undefined;
}

/**
 * Checks a git command. What leaves the computer or cannot be undone is refused; what only reads and the usual work of a coder runs;
 * everything else is allowed first, so that a command that nobody thought of does not simply run. When it throws something away, the
 * question names the folder, so that it can be kept before.
 *
 * @param words - its words after `git`
 * @param work - the work
 * @param at - the folder the command runs in, or undefined when that is not known
 * @param asks - takes what somebody has to allow first
 * @returns why it is refused, or undefined
 */
// TEST:guard.test.ts[git, thrown away]
function refuseGit(words: string[], work: Work, at: string | undefined, asks: Ask[]): string | undefined {
  const { folder } = work;
  let i = 0;
  /** The folder git works in, when it is known. */
  let place = at;
  /** The folders named by options; `$` in one of them hides which it is. */
  const named: string[] = [];
  /** Whether an option may change which files git takes, so that a snapshot without that option would hold others. */
  let tuned = false;
  // Options before the subcommand; some take a value as the next word.
  while (words[i]?.startsWith("-")) {
    const [option = "", joined] = words[i]!.split(/=(.*)/s);
    const takes = ["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"].includes(option);
    const value = joined ?? (takes ? (words[i + 1] ?? "") : "");
    if ((option === "-c" || option === "--config-env") && value.startsWith("alias.")) return "An alias on the command line hides what git does.";
    // A setting can name a program, for example the one that shows differences.
    const setting = ["-c", "--config-env", "--exec-path"].includes(option) && !(option === "-c" && PLAIN_SETTINGS.test(value));
    if (work.role === "planner" && setting && value) {
      asks.push({ ask: `The setting ${value} can change what git does.`, writes: true });
    }
    tuned ||= setting || ["--git-dir", "--work-tree", "--namespace", "--bare"].includes(option);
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
  if (["push", "send-pack", "http-push"].includes(name) || ((name === "subtree" || name === "lfs") && sub === "push")) {
    return "Pushing is not part of a task. Only the user decides about it.";
  }
  if (["filter-branch", "filter-repo", "replace"].includes(name)) return `git ${name} rewrites the whole history.`;
  if (name === "update-ref") return "git update-ref moves or removes branches without any check.";
  if (name === "symbolic-ref" && (has("--delete", /^-d$/) || rest.filter((word) => !word.startsWith("-")).length > 1)) {
    return "git symbolic-ref changes what HEAD points to.";
  }
  const prunes = name === "prune" || (name === "gc" && rest.some((word) => /^--prune=(now|all)$/.test(word)));
  if (prunes || (name === "reflog" && ["delete", "drop", "expire"].includes(sub))) {
    return `git ${name} removes what a lost commit could be brought back with.`;
  }
  const config = name === "config" ? refuseConfig(rest) : undefined;
  if (config) return config;
  if (name === "clean" && !onlyShows(rest)) {
    const ignored = rest.some((word) => /^-[a-df-zA-Z]*[xX]/.test(word));
    // With `--force` twice it also removes repositories inside of this one.
    const forced = rest.flatMap((word) => (means(word, "--force") ? ["f"] : (/^-[a-df-zA-Z]+/.exec(word)?.[0].match(/f/g) ?? [])));
    if (ignored || forced.length > 1 || rest.some((word) => /[$`]/.test(word))) {
      return "This form of git clean can remove files that are kept nowhere, such as those that git ignores. Name them with rm.";
    }
  }
  if (name === "worktree" && sub !== "list") return "Only the commander makes and removes worktrees.";
  if (name === "submodule" && sub === "foreach") {
    // What stands behind it runs in a shell in each submodule, all of which lie below the folder.
    const text = rest.slice(rest.indexOf(sub) + 1);
    while (/^--(quiet|recursive)$/.test(text[0] ?? "")) text.shift();
    const inner: Ask[] = [];
    const refuse = refuseShell(text.join(" "), work, inner, place);
    const lost = inner.find(({ loses }) => loses);
    if (refuse || lost) return refuse ?? `${lost!.ask} From here it cannot be kept before: do it in each submodule by itself.`;
    asks.push(...inner);
    return undefined;
  }
  if (REMOTE.has(name) || (name === "remote" && ["prune", "show", "update"].includes(sub))) asks.push({ ask: `git ${name} goes over the network.` });
  // In a repository of its own below the folder for temporary files an agent may do what is not refused above.
  const scratch = (value: string) => !value.includes("$") && inScratch(absolute(value, at ?? folder), folder);
  const own = place !== undefined && inScratch(place, folder) && named.every(scratch);
  const lost = throwsAway(name, rest, place ?? folder);
  if (lost) {
    // Not free in such a repository either: its data can be those of the project, as in a worktree.
    if (work.role === "planner") return lost;
    // Only what is kept before may be thrown away, and a snapshot holds one repository without what lies in its submodules.
    if (place === undefined || tuned) return `${lost} ${UNCLEAR}`;
    if (rest.some((word) => means(word, "--recurse-submodules"))) return `${lost} What lies in submodules cannot be kept before: do it in each of them by itself.`;
    asks.push({ ask: lost, loses: [place] });
    return undefined;
  }
  if (work.role === "planner") {
    // Without the folder the text would stay where it is, in the project.
    return own && work.plan && existsSync(place!) ? undefined : takeLook(gitLook(name, rest), work, asks);
  }
  if (own || gitReads(name, rest)) return undefined;
  if (work.role === "debugger") {
    if (COMMITTING.has(name)) return "A debugger does not commit or join branches: the coder commits what it added.";
    asks.push({ ask: `git ${name} changes the repository, which a debugger only looks at.` });
    return undefined;
  }
  const why = askGit(name, rest, place ?? folder);
  if (why) asks.push({ ask: why });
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
 * Finds the command that `rtk` runs. It shortens the output of other programs, and a plugin of pi puts it in front of commands by itself.
 *
 * @param words - the words of one command
 * @param start - the position behind `rtk`
 * @returns the position of the program, or the text that a shell gets
 */
function behindRtk(words: string[], start: number): { at: number; text?: string } {
  let at = words.findIndex((word, i) => i >= start && !word.startsWith("-"));
  if (at < 0) return { at: words.length };
  const kind = words[at]!;
  if (RTK_SHELLS.has(kind)) {
    // Whether the words keep their quotes on the way depends on the version, so the text holds both readings.
    const rest = words.slice(at + 1);
    return { at, text: `${rest.join(" ")}\n${rest.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" ")}` };
  }
  if (!RTK_RUNS.has(kind)) return { at };
  for (at++; at < words.length; at++) {
    const word = words[at]!;
    const joined = /^(?:--command=|-c)([^]+)$/.exec(word)?.[1];
    if (joined !== undefined) return { at, text: joined };
    if (word === "-c" || word === "--command") return { at, text: words[at + 1] ?? "" };
    if (word === "--shell") at++;
    // One word with spaces in it is a whole command.
    else if (/\s/.test(word)) return { at, text: words.slice(at).join(" ") };
    else if (!word.startsWith("-")) return { at };
  }
  return { at };
}

/**
 * Finds where the command really begins, behind variables, words of the shell and programs that start another one.
 *
 * @param words - the words of one command
 * @returns the position of the program, whether it gets further words from `xargs`, and the text when a shell gets one from `rtk`
 */
function program(words: string[]): { from: number; piped: boolean; inner?: string } {
  let from = 0;
  let piped = false;
  while (from < words.length) {
    const word = words[from]!;
    if (/^\w+=/.test(word) || KEYWORDS.has(word)) {
      from++;
    } else if (basename(word) === "rtk") {
      const { at, text } = behindRtk(words, from + 1);
      if (text !== undefined) return { from, piped, inner: text };
      if (at >= words.length) break;
      from = at;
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
 * Tells whether a script of `sed` only prints or changes the text that it prints. `w` writes a file and `e` runs a command.
 *
 * @param script - the script
 * @returns true when it is made of nothing else
 */
function sedReads(script: string): boolean {
  const pattern = String.raw`\/(?:\\.|[^\/\\])*\/I?`;
  const address = String.raw`(?:\d+(?:~\d+)?|\$|${pattern})`;
  // `s` and `y` take any character as the mark between their parts.
  const part = (mark: string) => String.raw`(?:\\.|(?!${mark})[^\\])*${mark}`;
  const change = String.raw`s([^\s\\])${part("\\1").repeat(2)}[gpiI\d]*|y([^\s\\])${part("\\2").repeat(2)}`;
  const command = String.raw`(?:${change}|[pdqQ=nNgGhHxDP]\d*(?=[\s;{}]|$)|(?=\{))`;
  const step = new RegExp(String.raw`[\s;{}]+|(?:${address}(?:,\s*\+?${address})?\s*)?!?\s*${command}`, "ys");
  for (let at = 0; at < script.length; at = step.lastIndex) {
    step.lastIndex = at;
    const found = step.exec(script);
    if (!found?.[0]) return false;
  }
  return true;
}

/**
 * Tells whether commands print nothing but line numbers, as `grep -n x a.txt | head -1 | cut -d: -f1` does. Every other way to
 * find a line is left out: the output of a command could be any script. What stands before `grep` does not matter, because its own
 * output is all that goes on.
 *
 * @param text - what stands between `$(` and `)`
 * @returns true when nothing else can come out
 */
// TEST:guard.test.ts[line numbers]
function printsLines(text: string): boolean {
  // Only pipes may join the commands: what stands behind `;` or `&&` prints beside the others.
  const bare = text.replace(/'[^']*'|"(?:\\.|[^"\\])*"|\\./gs, "").replace(/\s2>\s*\/dev\/null\b/g, "");
  if (/[;&\n`()<>]|\|\|/.test(bare)) return false;
  const stages = splitShell(text).map(({ words }) => (words[0] === "command" ? words.slice(1) : words));
  const cut = stages.pop()?.join("");
  if (cut !== "cut-d:-f1" && cut !== "cut-f1-d:") return false;
  while (/^(head|tail)$/.test(stages.at(-1)?.[0] ?? "")) {
    // A file named here would be printed as it is.
    if (!stages.pop()!.slice(1).every((word) => /^(-n|(-n?|\+)?\d+)$/.test(word))) return false;
  }
  const [name = "", ...rest] = stages.at(-1) ?? [];
  // Another option could print names or a text of its own (`--label`) in front of the number.
  const options = rest.filter((word) => word.startsWith("-"));
  const known = options.every((word) => /^-([nEFGPiwxs]+|[nEFGPiwxs]*m\d+)$/.test(word)) && options.some((word) => word.includes("n"));
  // With more than one file the names come first. A variable counts as one file, as it counts as a number in `numbered`.
  const [, ...files] = rest.filter((word) => !word.startsWith("-"));
  return /^(\/usr\/bin\/)?[ef]?grep$/.test(name) && known && files.length < 2 && !/[*?[]/.test(files[0] ?? "");
}

/**
 * Writes a number in the place of each line number that the shell puts into a script of `sed`, as in `"$((n-5)),$((n+9))p"`,
 * `"$n,${m}p"` and `"$(grep -n x a.txt | cut -d: -f1),+9p"`. What is calculated is always a number. A variable counts as one only beside
 * the comma between two lines; `$w` and `$e` do not, because in single quotes they are the last line and a command that writes or runs
 * something.
 *
 * @param script - the script as written
 * @returns the script with numbers
 */
// TEST:guard.test.ts[planner's shell]
function numbered(script: string): string {
  return countedOut(script, printsLines)
    .replace(/\$\(\([\w\s$+*\/%<>=!?:&|-]+\)\)/g, "1")
    .replace(/\$(?:(?![we],)[a-zA-Z_]\w*|\{\w+\})(?=,)/g, "1")
    .replace(/(?<=\d,)\$\{\w+\}/g, "1");
}

/**
 * Tells whether a program for `awk` may write a file or run a command. It can do so with `print >`, `print |`, `getline` and `system`.
 *
 * @param text - the program
 * @returns true when it cannot be excluded
 */
function awkGoesFurther(text: string): boolean {
  // What stands in a text or in a pattern means nothing. They are found in their order, because each can hold the marks of the other.
  const bare = text.replaceAll("\\\n", " ").replace(/"(?:\\.|[^"\\])*"|((?:^|[(,{};!~&|\n])\s*)\/(?:\\.|[^\/\\\n])*\//g, '$1""');
  return /\bprintf?\b[^;}\n]*(>|(^|[^|])\|(?!\|))|\bgetline\b|\bsystem\b|@\w/.test(bare);
}

/**
 * Tells whether an option names a file to write. A `-` in its place stands for the output of the program.
 *
 * @param words - the words of the program
 * @param option - what such an option looks like
 * @returns true when a file would be written
 */
function intoFile(words: string[], option: RegExp): boolean {
  return words.some((word, i) => option.test(word) && (word.includes("=") ? !word.endsWith("=-") : words[i + 1] !== "-"));
}

/**
 * Tells whether `plutil` only shows something. Without `raw` or `-o -` even `-extract` writes over the file it reads.
 *
 * @param words - its words
 * @returns true when no file changes
 */
function plistReads(words: string[]): boolean {
  const [action = "", , format] = words;
  if (intoFile(words, /^-o/) || words.some((word) => /^-(convert|create|insert|remove|replace)$/.test(word))) return false;
  return ["-p", "-lint", "-type", "-help"].includes(action) || (action === "-extract" && (format === "raw" || words.includes("-o")));
}

/**
 * Looks at one command of a planner. Only what is known to read runs: a list of what changes something is never complete. A variable
 * among the parameters can hide an option; that is a mistake nobody makes by accident, so it is not asked about.
 *
 * @param words - the words of the command; shells and git behind them are judged by their own rules
 * @param defined - the functions that the same text defines, whose bodies are judged like everything else
 * @returns what it may do beside reading, or undefined when it only reads
 */
// TEST:guard.test.ts[planner's shell]
function judgeLook(words: string[], defined: Set<string>): Look | undefined {
  let from = 0;
  for (; from < words.length; from++) {
    const word = words[from]!;
    if (KEYWORDS.has(word)) continue;
    const variable = /^(\w+)\+?=/.exec(word)?.[1];
    if (variable === undefined) break;
    // A program gets a variable that stands before it, and one that it had already.
    const handed = words.slice(from + 1).some((each) => !/^\w+\+?=/.test(each)) || process.env[variable] !== undefined;
    if (handed && !PLAIN_VARIABLES.test(word) && word !== RTK_HISTORY) return { reason: `The variable ${variable} can change what a program does.` };
  }
  if (from >= words.length) return undefined;
  const name = basename(words[from]!);
  const rest = words.slice(from + 1);
  if (words[from]!.includes("$")) return { reason: `It is not clear what ${words[from]} runs.` };
  if (name === "rtk") {
    const { at, text } = behindRtk(words, from + 1);
    return text === undefined ? judgeLook(words.slice(at), defined) : undefined;
  }
  const takes = Object.hasOwn(STARTERS, name) ? STARTERS[name] : undefined;
  if (takes) {
    if (name === "command" && /^-p?[vV]$/.test(rest[0] ?? "")) return undefined;
    // It only says where a program or a kit is.
    if (name === "xcrun" && /^(-f|--find|--show-[\w-]+)$/.test(rest.find((word) => !/^--?(sdk|toolchain)\b/.test(word)) ?? "")) return undefined;
    let at = 0;
    while (rest[at]?.startsWith("-")) at += takes.test(rest[at]!) ? 2 : 1;
    return judgeLook(rest.slice(name === "timeout" ? at + 1 : at), defined);
  }
  if (defined.has(name) || READERS.has(name) || name === "git" || name === "eval") return undefined;
  if (["export", "local", "declare", "typeset", "readonly"].includes(name)) {
    // `export X` hands on what X got before, and `declare -x` does the same as `export`.
    const exports = name === "export" || rest.some((word) => /^-\w*x/.test(word));
    const named = rest.filter((word) => !word.startsWith("-")).map((word) => (word.includes("=") ? word : `${word}=`));
    return named.map((word) => judgeLook(exports ? [word, ":"] : [word], defined)).find((look) => look !== undefined);
  }
  if (Object.hasOwn(READERS_BUT, name)) {
    return rest.some((word) => READERS_BUT[name]!.test(word)) ? { reason: `This option of ${name} can do more than read.` } : undefined;
  }
  const plain = rest.filter((word) => !word.startsWith("-"));
  if (SECOND_WRITES.has(name)) return plain.length > 1 ? { reason: `${name} writes to a second file.` } : undefined;
  const installs = (MANAGERS.has(name) || /^(pip3?|brew|gem|go)$/.test(name)) && rest.some((word) => INSTALLS.has(word));
  if (CHANGERS.has(name) || installs) return { reason: `${name} changes something.`, changes: true };
  if (name === "find") {
    return rest.some((word) => /^-(delete|fprint.*|fls)$/.test(word)) ? { reason: "This changes files.", changes: true } : undefined;
  }
  if (name === "sed") {
    if (rest.some((word) => /^(-[a-zE]*i|--in-place)/.test(word))) return { reason: "sed -i changes files.", changes: true };
    const known = rest.every((word) => !word.startsWith("-") || /^(-[nErsu]*e?|--quiet|--silent|--regexp-extended)$/.test(word));
    // Without `-e` the first word is the script.
    const named = rest.filter((_word, i) => /^-[a-zE]*e$/.test(rest[i - 1] ?? ""));
    const scripts = named.length ? named : plain.slice(0, 1);
    return known && scripts.every((script) => sedReads(script) || sedReads(numbered(script))) ? undefined : { reason: "This form of sed can write a file or run a command.", code: name };
  }
  if (/^[gmn]?awk$/.test(name)) {
    const known = rest.every((word) => !word.startsWith("-") || /^(-[Fv].*|--)$/s.test(word));
    return known && !rest.some(awkGoesFurther) ? undefined : { reason: "This form of awk can write a file or run a command.", code: "awk" };
  }
  if (name === "gh" && (rest.includes("api") || rest.some((word) => /^(view|list|diff|checks|status)$/.test(word)))) return undefined;
  if (SHELLS.has(name) && rest.some((word) => /^-[a-z]*c[a-z]*$/.test(word))) return undefined;
  if (name === "devicectl" && rest[0] === "list" && !intoFile(rest, /^(-[a-z]*[jl]|--(json|log)-output)/)) return undefined;
  // It shows what is in a signed file. Its other forms sign with the keys of the user.
  const decodes = name === "security" && rest[0] === "cms" && rest.includes("-D");
  if (decodes && rest.every((word) => !word.startsWith("-") || /^-[Dchinsuv]$/.test(word))) return undefined;
  if (name === "plutil" && plistReads(rest)) return undefined;
  const reason = `${name} is not among the programs that only read.`;
  // These two are known: what is left of them here writes files or uses the keys of the user.
  return name === "plutil" || name === "security" ? { reason } : { reason, unknown: words.slice(from) };
}

/**
 * Tells whether a folder is there. A word of a command can be taken for a path although it is none, for example a long pattern, and the
 * system answers a name that is too long with an error.
 *
 * @param path - an absolute path
 * @returns false as well when the system cannot look at it
 */
// TEST:guard.test.ts[long word]
function isThere(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
}

/**
 * Finds the folder that the user can allow to be read for good, so that a path needs no question any more.
 *
 * @param path - an absolute path outside the work folder
 * @param work - the work
 * @returns the folder itself or the one that holds the file; undefined when it also holds keys, logins or the whole home folder
 */
// TEST:guard.test.ts[for good]
function lastingFolder(path: string, work: Work): string | undefined {
  let folder = real(path);
  while (!isThere(folder) && dirname(folder) !== folder) folder = dirname(folder);
  // `grep -r` in such a folder would show what lies in it without naming it.
  const kept = [homedir(), ...SECRETS.map((name) => join(homedir(), name)), work.state, work.pi];
  return kept.some((each) => each && within(each, folder)) || !isFolder(folder) ? undefined : folder;
}

/** The logins in the folder of pi, when that is not the usual one. */
const loginsOf = ({ pi }: Work): string[] => (pi ? ["auth.json", "models.json", "mcp.json"].map((name) => join(pi, name)) : []);

/** A path, and whether it is known to be a real one, without a link in it. To ask the system for each of thousands takes long. */
interface Place {
  path: string;
  known: boolean;
}

/** The real path of a place. */
const realOf = ({ path, known }: Place): string => (known ? path : real(path));

/**
 * Finds the paths that a word stands for, as the system reads them: a `..` leads out of the folder that a link before it leads to. For a
 * pattern it rather finds too many: each part of one counts as any text.
 *
 * @param path - an absolute path
 * @param wild - whether the path can hold patterns; else their signs are plain text
 * @returns the paths; for a pattern only those that are there
 */
// TEST:guard.test.ts[links]
function matches(path: string, wild: boolean): Place[] {
  let found: Place[] = [{ path: "/", known: true }];
  const parts = path.split("/").filter((part) => part && part !== ".");
  for (const [i, part] of parts.entries()) {
    if (part === "..") {
      found = [...new Set(found.map((place) => dirname(realOf(place))))].map((up) => ({ path: up, known: true }));
      continue;
    }
    if (!wild || !WILD.test(part)) {
      found = found.map((folder) => ({ path: join(folder.path, part), known: false }));
      continue;
    }
    // No regular expression is made of it: one with many stars could take very long.
    const pieces = part.split(new RegExp(WILD, "g"));
    const fits = (name: string) => {
      // A shell leaves out hidden files unless the pattern names the dot.
      if (name.startsWith(".") && !part.startsWith(".")) return false;
      const last = pieces.at(-1)!;
      if (!name.startsWith(pieces[0]!) || !name.endsWith(last)) return false;
      let at = pieces[0]!.length;
      for (const piece of pieces.slice(1, -1)) {
        const next = name.indexOf(piece, at);
        if (next < 0) return false;
        at = next + piece.length;
      }
      return at <= name.length - last.length;
    };
    const last = i === parts.length - 1;
    const next: Place[] = [];
    for (const place of found) {
      if (next.length >= MOST_MATCHES) break;
      const folder = realOf(place);
      let entries: Dirent[] = [];
      try {
        entries = readdirSync(folder, { withFileTypes: true });
      } catch {
        // It is no folder, or nobody may look into it.
      }
      for (const entry of entries) {
        const link = entry.isSymbolicLink();
        // Nothing goes on behind a plain file.
        if (!fits(entry.name) || (!last && !link && !entry.isDirectory())) continue;
        next.push({ path: join(folder, entry.name), known: !link });
        if (next.length >= MOST_MATCHES) break;
      }
    }
    found = next;
  }
  return found;
}

/** What the folders of dgrm are called. */
const DGRM = "dogr-pi-commander";

/**
 * Names what belongs to dgrm itself and decides what its agents may do: the settings with everything that is allowed for good, the state
 * with the tasks and the list of locks, and the installed program. When the user lets the calls of agents through, nobody else keeps an
 * agent from switching that on or from answering itself.
 *
 * @param settings - the settings file that the commander reads, when it is known
 * @returns absolute paths of folders and files. A copy of the program that install.sh did not make is a project like any other.
 */
// TEST:guard.test.ts[own files]
export function ownPlaces(settings?: string): string[] {
  const program = installedIn();
  return [
    join(homedir(), ".config", DGRM),
    join(homedir(), ".local", "state", DGRM),
    ...(settings ? [basename(dirname(settings)) === DGRM ? dirname(settings) : settings] : []),
    ...(program ? [program] : []),
  ];
}

/** The real paths of {@link Work.own}. */
const ownPaths = ({ own = [] }: Work): string[] => own.map((path) => real(path));

/** An environment variable with the folder of the agent's task, as a shell writes it and as other languages read it. */
const TASK_IN_SHELL = new RegExp(String.raw`\$\{?${TASK_VAR}\b`);
const TASK_IN_CODE = new RegExp(String.raw`env\w*(\.get)?\W{1,3}${TASK_VAR}\b`, "i");

/**
 * Tells whether code in another language names the files of dgrm. A path that it puts together from parts is not found.
 *
 * @param text - the code
 * @param work - the work
 * @returns why it is refused, or undefined
 */
// TEST:guard.test.ts[own files]
export function refuseCode(text: string, work: Work): string | undefined {
  if (!work.own) return undefined;
  const home = `${homedir()}/`;
  // Without the home folder in front, because it can be written as `~`, `$HOME` or a call.
  const forms = [...work.own, ...(work.state ? [work.state] : [])].flatMap((path) => [path, real(path)]).map((path) => (path.startsWith(home) ? path.slice(home.length) : path));
  return forms.some((form) => text.includes(form)) || TASK_IN_CODE.test(text) ? "This code names files of dgrm itself, and no agent changes them." : undefined;
}

/** What is said about a call that may reach dgrm in a way that plain code cannot see. */
const MAY_REACH = "What lies there can change dgrm itself or what runs later.";

/**
 * Tells whether a path leads to something of dgrm, to the folder of pi, whose plugins run inside of dgrm, to a file that decides what runs
 * later, or to a folder that holds one of them.
 *
 * @param path - the path from {@link whole}
 * @param wild - whether it can hold patterns
 * @param own - the paths from {@link ownPaths}
 * @param work - the work
 */
function mayReach(path: string, wild: boolean, own: string[], work: Work): boolean {
  const others = [...STARTUP.map((name) => join(homedir(), name)), ...(work.state ? [work.state] : []), ...(work.pi ? [work.pi] : [])];
  const places = [...own, ...others.map((each) => real(each))];
  const inside = (one: string, other: string) => one === other || one.startsWith(`${other.replace(/\/$/, "")}/`);
  return readings(path)
    .flatMap((each) => matches(each, wild))
    .map(realOf)
    .some((target) => places.some((each) => inside(target, each) || inside(each, target)));
}

/**
 * Judges a text that an agent hands to a tool of a plugin of which nobody knows what it does with it. A path to keys or to the files of dgrm
 * is refused, because without the commander nobody else would see it.
 *
 * @param text - the text
 * @param work - the work
 * @returns why the call is refused or has to be allowed by the commander itself, or undefined; always undefined for the commander's own calls
 */
// TEST:plugins.test.ts[own files]
export function judgeText(text: string, work: Work): Verdict | undefined {
  if (!work.own) return undefined;
  const ask = MAY_REACH;
  if (!text.includes("\n")) {
    try {
      const path = whole(text.trim(), work.folder);
      const own = ownPaths(work);
      const refuse = refuseTarget(path, false, keptPaths(work), work, false) ?? refuseTarget(path, false, own, work, true);
      if (refuse) return { refuse };
      if (/^([/~]|file:|\.{1,2}(\/|$))/.test(text.trim()) && mayReach(path, false, own, work)) return { ask, near: true };
    } catch {
      // An address that is no path of this computer.
    }
  }
  return refuseCode(text, work) ? { ask, near: true } : undefined;
}

/** The real paths of what no agent may touch: the files of the commander, passwords and keys. */
const keptPaths = (work: Work): string[] =>
  [...(work.state ? [work.state] : []), ...SECRETS.map((name) => join(homedir(), name)), ...loginsOf(work)].map((path) => real(path));

/**
 * Says why a path is refused because of where it leads, in one way to read it or the other.
 *
 * @param path - the path from {@link whole}
 * @param wild - whether it can hold patterns
 * @param kept - the paths from {@link keptPaths}
 * @param work - the work
 * @param writes - whether the call is known to change the file
 * @returns the reason, or undefined
 */
// TEST:guard.test.ts[links]
function refuseTarget(path: string, wild: boolean, kept: string[], work: Work, writes: boolean): string | undefined {
  for (const place of readings(path).flatMap((each) => matches(each, wild))) {
    const target = realOf(place);
    if (!kept.some((each) => target === each || target.startsWith(`${each}/`))) continue;
    const verdict = judgePath(place.path, work, writes);
    if (verdict && "refuse" in verdict) return verdict.refuse;
  }
  return undefined;
}

/**
 * Says why a word of a shell command is refused because of where it leads: to the files of the commander or to passwords and keys. Also a
 * relative word is looked at, since it can be a link in the work folder. A link to anywhere else is nobody's business here.
 *
 * @param word - the word
 * @param base - the folder a relative path starts from
 * @param wild - whether it can hold patterns, see {@link Command}
 * @param kept - the paths from {@link keptPaths}
 * @param work - the work
 * @param writes - whether the command is known to change the file
 * @returns the reason, or undefined
 */
// TEST:guard.test.ts[links]
function refuseKept(word: string, base: string, wild: boolean, kept: string[], work: Work, writes: boolean): string | undefined {
  // A path can stand behind an option: `--file=a`, `-fa`, `-d@a`.
  const written = [word, ...(/^-\w./.test(word) ? [word.slice(2)] : [])].map((each) => bare(each).replace(/^\$(PWD\b|\{PWD\})/, "."));
  for (const each of new Set(written)) {
    // As in `pathIn`: a pattern such as `/api/*` is no path.
    if (!each || each.startsWith("-") || (each.startsWith("/") && pathIn(each) === undefined)) continue;
    let path: string;
    try {
      path = whole(each, base);
    } catch {
      // An address that is no path of this computer.
      continue;
    }
    const refuse = refuseTarget(path, wild, kept, work, writes);
    if (refuse) return refuse;
  }
  return undefined;
}

/**
 * Says what stands against touching a path.
 *
 * @param path - an absolute path
 * @param work - the work
 * @param writes - whether the call is known to change it; a shell command often does not tell
 * @returns the verdict, or undefined when the path is free
 */
// TEST:guard.test.ts[files, protected, links]
function judgePath(path: string, work: Work, writes: boolean): Verdict | undefined {
  const among = (names: string[]) => names.some((name) => within(path, join(homedir(), name)));
  if (among(SECRETS) || loginsOf(work).some((login) => within(path, login))) return { refuse: `${path} can hold passwords or keys.` };
  if (work.state && within(path, work.state)) {
    // The plan of a planner lies there and the others have to read it. Everything else could be used to forge an answer or a claim.
    // A link can have any name, so the one of its target counts.
    if (basename(real(path)) !== "plan.md") return { refuse: "The files of the commander are not for agents." };
    return writes ? { refuse: "A plan is written by its planner alone, with write or edit." } : undefined;
  }
  // Before the work folder: the settings can lie in it, for example among files that the user keeps in git.
  if (writes && work.own?.some((place) => within(path, place))) return { refuse: `${path} belongs to dgrm itself, and no agent changes it.` };
  if (DEVICES.test(path) || [work.folder, tmpdir(), "/tmp"].some((root) => within(path, root))) return undefined;
  if (writes && (among(STARTUP) || (work.pi && within(path, work.pi)))) return { refuse: `${path} decides what runs later.` };
  const ask = `${path} is not inside the work folder ${work.folder}.`;
  if (writes || !work.allowed) return { ask };
  // A folder is remembered by its real name, and `/etc` is a link on macOS.
  if (work.allowed.folders.some((each) => within(path, each) || within(real(path), each))) return undefined;
  const folder = lastingFolder(path, work);
  // The folder is named instead of the path, so that a call with many paths in it gives one reason.
  return folder === undefined ? { ask } : { ask: `${folder} is not inside the work folder ${work.folder}.`, always: [{ folder }] };
}

/** Takes off a word of a shell command what can stand before a path, such as `--file=`, and writes the home folder as `~`. */
const bare = (word: string): string =>
  word
    .replace(/^-{0,2}[\w-]+=/, "")
    .replace(/^@/, "")
    .replace(/^\$(HOME\b|\{HOME\})/, "~");

/**
 * Finds the path that a word of a shell command names, when it can lead out of the work folder.
 *
 * @param word - the word
 * @returns the path as written, or undefined
 */
function pathIn(word: string): string | undefined {
  const text = bare(word);
  if (text === "~" || text.startsWith("~/")) return text;
  // A pattern such as `/api/users` starts like a path, but there is no such folder at the top.
  if (text.startsWith("/")) return existsSync(`/${text.split("/")[1]}`) ? text : undefined;
  return /(^|\/)\.\.(\/|$)/.test(text) ? text : undefined;
}

/**
 * Says why a program needs to be allowed, apart from the paths it names.
 *
 * @param name - the program
 * @param words - its parameters
 * @returns the reason, or undefined
 */
function askProgram(name: string, words: string[]): string | undefined {
  if (NETWORK.has(name)) {
    const addresses = words.filter((word) => word.includes("://") || LOCAL.test(word));
    const fetches = name === "curl" || name === "wget";
    const local = addresses.length > 0 && addresses.every((word) => LOCAL.test(word));
    if (fetches && (local || words.every((word) => word.startsWith("-")))) return undefined;
    return `${name} goes over the network.`;
  }
  if (name === "rsync" && words.some((word) => /^[^-/.][^/]*:/.test(word))) return "rsync goes over the network.";
  const brew = name === "brew" && /^(install|uninstall|upgrade|reinstall|tap)$/.test(words[0] ?? "");
  if (name === "security" && /^(add-|delete-|set-|import|unlock-keychain|create-keychain)/.test(words[0] ?? "")) {
    return "This changes the keychain.";
  }
  if (name === "launchctl" && !/^(list|print|print-disabled|managername|version|help)?$/.test(words[0] ?? "")) {
    return "This changes the services of the computer.";
  }
  const global = MANAGERS.has(name) && words.some((word) => word === "-g" || word === "--global");
  return brew || global ? "This changes the programs of the computer." : undefined;
}

/**
 * Tells whether a program changes the file that one of its words names. Redirections are told apart by the shell text itself.
 *
 * @param name - the program
 * @param words - its parameters
 * @param index - which of them
 * @returns whether that file is written, moved away or changed
 */
// TEST:guard.test.ts[keys]
function written(name: string, words: string[], index: number): boolean {
  if (["tee", "mv", "truncate", "chmod", "chown", "rm"].includes(name)) return true;
  if (name === "sed") return words.some((word) => /^(-[a-zE]*i|--in-place)/.test(word));
  if (name === "dd") return words[index]!.startsWith("of=");
  // Of these only the destination, which is the last one, is changed.
  return ["cp", "ln", "install", "rsync"].includes(name) && index === words.findLastIndex((word) => !word.startsWith("-"));
}

/**
 * Tells whether a git command is known to only read, with the options before it. An option or a setting that is not known does not count.
 *
 * @param words - its words after `git`
 * @returns false when it may change something or start another program
 */
// TEST:guard.test.ts[own files]
function gitOnlyLooks(words: string[]): boolean {
  let i = 0;
  while (words[i]?.startsWith("-")) {
    if (words[i] === "-C" || (words[i] === "-c" && PLAIN_SETTINGS.test(words[i + 1] ?? ""))) i += 2;
    else if (/^(-P|--no-pager|--no-optional-locks|--version)$/.test(words[i]!)) i++;
    else return false;
  }
  const [name = "", ...rest] = words.slice(i);
  return (name !== "clean" || onlyShows(rest)) && gitLook(name, rest) === undefined;
}

/**
 * Tells whether a command is known to do nothing but read, whatever the commands beside it hand to it. Shells and `find -exec` have rules
 * of their own and do not count.
 *
 * @param words - the words of the command
 * @param defined - the functions that the same text defines
 * @returns false when it may change something
 */
function onlyLooks(words: string[], defined: Set<string>): boolean {
  const { from, piped, inner } = program(words);
  const name = basename(words[from] ?? "");
  if (inner !== undefined || name === "eval" || SHELLS.has(name)) return false;
  if (name === "git" && (piped || !gitOnlyLooks(words.slice(from + 1)))) return false;
  return !(name === "find" && words.some((word) => FIND_RUNS.test(word))) && judgeLook(words, defined) === undefined;
}

/**
 * Finds the code that a command gets in a language that is read: the program can stand behind one that starts it, as in `timeout 9 python3`.
 *
 * @param words - the words of the command
 * @returns the language, the words behind the program, whether that word is the program and no parameter of another one, and whether the
 *   text on its input is its program and no data; undefined for any other command
 */
// TEST:guard.test.ts[code]
function codeOf(words: string[]): { language: Language; rest: string[]; sure: boolean; reads: boolean } | undefined {
  const { from, piped, inner } = program(words);
  if (inner !== undefined) return undefined;
  const at = WRAPPERS.has(basename(words[from] ?? "")) ? words.findIndex((word, i) => i > from && languageOf(basename(word)) !== undefined) : from;
  const language = languageOf(basename(words[at] ?? ""));
  if (language === undefined) return undefined;
  // In `timeout 9 ruby src/node` another program stands before it.
  const sure = words.slice(from + 1, at).every((word) => /^(-|\d[\d.]*[smhd]?$|\w+=)/.test(word) || WRAPPERS.has(basename(word)));
  const rest = words.slice(at + 1);
  const dash = rest.indexOf("-");
  const before = dash < 0 ? rest : rest.slice(0, dash);
  // `-c`, `-e`, `-m` and `-p` bring the program themselves. What `xargs` reads is words.
  // Right behind an option of another program it could be the value of that.
  const own = at === from || !words[at - 1]!.startsWith("-");
  return { language, rest, sure, reads: sure && own && !piped && before.every((word) => word.startsWith("-") && !/^-[a-zA-Z]*[cemp]|^--(eval|print)/.test(word)) };
}

/**
 * Checks code in a language that is read. Only two things in it count: the commands that are written out in calls that start programs, which
 * follow the rules of a shell, and paths to what no agent may touch. Every other text in it is no command.
 *
 * @param text - the code
 * @param language - its language
 * @param work - the work
 * @param asks - takes what somebody has to allow first
 * @param start - the folder the code runs in, or undefined when that is not known
 * @param sure - whether it is known to be code. Else a command may only read what it names, so the files of dgrm in it do not count.
 * @returns why it is refused, or undefined
 */
// TEST:guard.test.ts[code, code paths]
function refuseProgram(text: string, language: Language, work: Work, asks: Ask[], start: string | undefined, sure = true): string | undefined {
  const started = startedCommands(text, language);
  for (const { command, moved } of started) {
    const refuse = refuseShell(command, work, asks, moved ? undefined : start);
    if (refuse) return refuse;
  }
  if (sure && work.own?.length && TASK_IN_SHELL.test(text)) return "The files of the commander are not for agents.";
  // Half a word at the end of a command can lead to a key already, as in `f"cat ~/.ssh/{name}"`.
  const words = new Set(
    [text, ...started.flatMap(({ begun }) => begun ?? [])].flatMap(splitShell).flatMap(({ words, targets }) => [...words, ...targets.map(({ word }) => word)]),
  );
  // And whatever stands between two quotes of the same kind in a line. Which of them begin a text does not matter: too much is looked at.
  for (const [, , inner] of text.matchAll(/(["'`])(?=([^\n]*?)\1)/g)) words.add(inner!);
  const [base, kept, own] = [start ?? work.folder, keptPaths(work), sure ? ownPaths(work) : []];
  for (const word of words) {
    const refuse = refuseKept(word, base, false, kept, work, false) ?? (own.length ? refuseKept(word, base, false, own, work, true) : undefined);
    if (refuse) return refuse;
  }
  return undefined;
}

/** A path to the data of git, where settings and hooks lie. */
const IN_GIT = /(^|\/)\.git(\/|$)/i;

/** Tells whether a command may run a text that it gets. */
const runsText = ({ words }: Command): boolean => words.some((word, i) => RUNS_TEXT.has(basename(word)) && (word !== "." || i === 0));

/**
 * Tells whether what code prints may reach a shell in the same text: through a pipe, a bracket or a file. Beside a shell that gets nothing,
 * as in `source .venv/bin/activate && python3 -`, it does not.
 *
 * @param text - the text
 * @param commands - its commands, of which one may run a text
 * @returns false only when nothing hands it on
 */
// TEST:guard.test.ts[code]
function handsOn(text: string, commands: Command[]): boolean {
  const beside = commands.flatMap(({ texts = [] }) => texts).reduce((rest, { text: each }) => rest.replace(each, () => ""), text);
  return /[|(`]/.test(beside.replaceAll("||", "")) || commands.some(({ targets }) => targets.some(({ word, writes }) => writes && !DEVICES.test(word)));
}

/** Tells whether nothing stands before a program but `rtk` and variables that change nothing, as plugins put them there. */
const plainStart = (words: string[], from: number): boolean =>
  words.slice(0, from).every((word) => basename(word) === "rtk" || word === RTK_HISTORY || PLAIN_VARIABLES.test(word));

/** Tells whether a command is `cat` or `tee` and does nothing but write its here-document. */
function writesDocument({ words, texts }: Command): boolean {
  const { from, inner } = program(words);
  const rest = words.slice(from + 1);
  if (!texts?.every(({ quoted }) => quoted) || inner !== undefined || !plainStart(words, from)) return false;
  if (words[from] === "cat") return rest.every((word) => word === "-");
  return words[from] === "tee" && rest.every((word) => !word.startsWith("-") || /^(-a|--append)$/.test(word));
}

/**
 * Tells whether nothing in a call can run what stands in its documents or hand it on. The list is short on purpose: beside the commands that
 * write a document only those that read, `mkdir`, `git add` and `git commit`.
 *
 * @param commands - the commands of the whole call
 * @returns false when that is not certain
 */
// TEST:guard.test.ts[document]
function leavesDocuments(commands: Command[]): boolean {
  return commands.every((command) => {
    const { words, targets, defines, ticks } = command;
    if (ticks || defines !== undefined || words[0] === "function") return false;
    if (writesDocument(command)) return true;
    if (targets.some(({ word, writes }) => writes && !DEVICES.test(word))) return false;
    const { from, inner } = program(words);
    const usual = words[from] === "mkdir" || (words[from] === "git" && ["add", "commit"].includes(words[from + 1] ?? ""));
    return (usual && inner === undefined && plainStart(words, from)) || onlyLooks(words, new Set());
  });
}

/**
 * Tells whether the here-document of a command is a Markdown file or the message of a commit, in a call for which {@link leavesDocuments}
 * holds.
 *
 * @param command - the command
 * @param commands - all commands of the call
 * @param here - the folder it runs in, or undefined when that is not known
 * @returns false when a file has another name, also behind a link, or when nobody can tell which it is
 */
// TEST:guard.test.ts[document]
function isDocument(command: Command, commands: Command[], here: string | undefined): boolean {
  if (!writesDocument(command)) return false;
  const { words, targets, patterns, texts = [] } = command;
  const { from } = program(words);
  const named = words[from] === "tee" ? words.slice(from + 1).filter((word) => !word.startsWith("-")) : [];
  const files = [...named, ...targets.filter(({ word, writes }) => writes && !DEVICES.test(word)).map(({ word }) => word)];
  const markdown = (file: string) => {
    if (/[$~]/.test(file) || patterns.has(file) || (!isAbsolute(file) && here === undefined)) return false;
    try {
      return readings(whole(file, here ?? "/")).flatMap((path) => [path, real(path)]).every((path) => /\.md$/i.test(path) && !IN_GIT.test(path));
    } catch {
      // An address that is no path of this computer.
      return false;
    }
  };
  if (files.length) return files.every(markdown);
  const messages = commands.flatMap(({ words: each }) => {
    const at = program(each).from;
    return each[at] === "git" && each[at + 1] === "commit" ? each : [];
  });
  return texts.every(({ text }) => messages.some((word) => word.includes(text)));
}

/**
 * Checks a shell text. This is a best effort against mistakes: a script file or another language can do anything.
 *
 * @param text - the text
 * @param work - the work
 * @param asks - takes what somebody has to allow first
 * @param start - the folder the text runs in, or undefined when that is not known
 * @param place - whether the text is the whole call, a part of one, or a part that stands beside a shell which may get what it prints
 * @returns why it is refused, or undefined
 */
// TEST:guard.test.ts[commands, asked, links, own files, code, document]
function refuseShell(text: string, work: Work, asks: Ask[], start: string | undefined, place: "call" | "part" | "beside shell" = "part"): string | undefined {
  const { folder } = work;
  let at: string | undefined = start;
  /**
   * The folders of the work that the text went through. Behind brackets, as in `(cd a; ls); git reset --hard`, a shell is back where it
   * was before, which is not followed here. So what is thrown away is kept in each of them.
   */
  const visited = new Set<string>();
  /** The folders that `pushd` remembered. */
  const stack: (string | undefined)[] = [];
  const commands = spelledOut(splitShell(text));
  // Any of the words could name a key. A question would not help: nobody can look through so many either.
  if (commands.some(({ tooMany }) => tooMany)) return `The lists in braces stand for more than ${MOST_WORDS} words, too many to check. Use a loop or shorter lists.`;
  // A here-document is text for its program. Only when a shell may get it, it is made of commands.
  const toShell = commands.some(runsText);
  const documents = place === "call" && !toShell && commands.some(writesDocument) && leavesDocuments(commands);
  /** Whether what code prints can become a command after all: in a shell, or in the settings or hooks of git. */
  const printed =
    place === "beside shell" || (toShell && handsOn(text, commands)) ||
    commands.some(({ targets }) => targets.some(({ word, writes }) => writes && IN_GIT.test(word)));
  const kept = keptPaths(work);
  const defined = new Set(commands.flatMap(({ defines, words }) => defines ?? (words[0] === "function" && words[1] ? words[1] : [])));
  const own = ownPaths(work);
  /** Why no command here may change something: one of them names a file of dgrm, and any other one can get that name from it. */
  let named: string | undefined;
  /** The questions about a place from which dgrm can be changed. */
  const above: Ask[] = [];
  let looks = !own.length || commands.every(({ words }) => onlyLooks(words, defined));
  for (const command of commands) {
    const { words, targets, patterns, texts = [] } = command;
    if (at !== undefined && within(at, folder)) visited.add(at);
    const { from, piped, inner } = program(words);
    const name = basename(words[from] ?? "");
    const rest = words.slice(from + 1);
    /** The folder before this command, which its own words start from. */
    const here = at;
    // A file that is written and of which nobody can tell where it lies. Any other one is judged by its path.
    const hidden = (word: string) => word.replace(/^\$(PWD\b|\{PWD\})/, ".").includes("$") || (here === undefined && !/^[/~]/.test(word));
    if (own.length && targets.some(({ word, writes }) => writes && hidden(bare(word)))) looks = false;
    let reason: string | undefined;
    // What only goes into a file, such as a page that names the settings, changes nothing of dgrm.
    const code = codeOf(words);
    // Which option brings the code is not looked at, so every word counts.
    for (const each of code ? [...code.rest, ...texts.map(({ text }) => text)] : []) reason ??= refuseProgram(each, code!.language, work, asks, here, code!.sure);
    if (!(code?.reads && !printed) && !(documents && isDocument(command, commands, here))) {
      for (const { text: each } of texts) reason ??= toShell ? refuseShell(each, work, asks, here) : refusedCommand(each, { ...work, own: undefined });
    }
    if (own.length && !SHELLS.has(name) && (code?.sure || codeProgram(name) !== undefined)) reason ??= refuseCode([...rest, ...texts.map(({ text }) => text)].join("\n"), work);
    if (own.length && [...words, ...targets.map(({ word }) => word)].some((word) => TASK_IN_SHELL.test(word))) reason ??= "The files of the commander are not for agents.";
    if (reason) return reason;
    /** Where a text stands that a shell of this command runs. */
    const placed = place === "beside shell" || commands.some((other) => other !== command && runsText(other)) ? "beside shell" : "part";
    if (inner !== undefined) {
      reason = refuseShell(inner, work, asks, at, placed);
    } else if (name === "cd" || name === "pushd") {
      const target = (rest.find((word) => !word.startsWith("-")) ?? "~").replace(/^\$(HOME\b|\{HOME\})/, () => homedir());
      if (name === "pushd") stack.push(at);
      at = at === undefined || target.includes("$") || rest.includes("-") ? undefined : absolute(target, at);
    } else if (name === "popd") {
      at = stack.pop();
    } else if (name === "sudo" || name === "doas") {
      reason = "Commands with other rights are not part of a task.";
    } else if (STEERING.has(name)) {
      reason = "Only the commander steers terminals and agents.";
    } else if (name === "git") {
      reason = refuseGit(rest, work, at, asks);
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
    } else if (name === "security" && KEYCHAIN_SECRETS.test(rest[0] ?? "")) {
      reason = "The keychain holds passwords and keys.";
    } else if (name === "crontab" && rest[0] !== "-l") {
      reason = "A timed job decides what runs later.";
    } else if (name === "eval") {
      reason = refuseShell(rest.join(" "), work, asks, at);
    } else if (name === "find") {
      // The words behind `-exec` up to `;` or `+` are a command of their own.
      for (let i = rest.findIndex((word) => FIND_RUNS.test(word)); i >= 0 && !reason; ) {
        const end = rest.findIndex((word, at) => at > i && (word === ";" || word === "+"));
        const command = rest.slice(i + 1, end < 0 ? rest.length : end);
        reason = refuseShell(command.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(" "), work, asks, at);
        i = end < 0 ? -1 : rest.findIndex((word, at) => at > end && FIND_RUNS.test(word));
      }
    } else if (SHELLS.has(name)) {
      const option = rest.findIndex((word) => /^-[a-z]*c[a-z]*$/.test(word));
      if (option >= 0) reason = refuseShell(rest.slice(option + 1).find((word) => !/^[-+]/.test(word)) ?? "", work, asks, at, placed);
    }
    if (reason) return reason;
    if (work.role === "planner") {
      // A relative word counts from a folder for temporary files only when that is there: else `cd` fails and it lands in the project.
      const free = (word: string) =>
        work.plan !== undefined && !word.includes("$") && (isAbsolute(word) || (here !== undefined && existsSync(here))) &&
        inScratch(absolute(word, here ?? folder), folder);
      const file = targets.some(({ word, writes }) => writes && !DEVICES.test(word) && !free(word));
      // Of `cp` only the destination is written. An option that is not a plain letter can name another one.
      const plain = rest.filter((word) => !word.startsWith("-"));
      const changed = name === "cp" ? plain.slice(-1) : plain;
      const plainOptions = rest.every((word) => !word.startsWith("-") || /^-[a-sA-Zu-z]+$/.test(word));
      const temporary = !piped && SCRATCH_TOOLS.has(name) && plainOptions && changed.length > 0 && changed.every(free);
      const look = temporary ? undefined : judgeLook(words, defined);
      // What `xargs` adds is not seen here, so the command could be another one the next time.
      const exists = (word: string) => here !== undefined && existsSync(absolute(word, here));
      const command = work.allowed && look?.unknown && !piped ? commandGrant(look.unknown, exists) : undefined;
      // Allowed with any code, so it does not matter what `xargs` adds.
      const code = work.allowed && (look?.code ?? (look?.unknown && codeProgram(look.unknown[0]!)));
      const refuse =
        takeLook(file ? { reason: "This writes a file.", changes: true } : undefined, work, asks) ?? takeLook(look, work, asks, command, code);
      if (refuse) return refuse;
    }
    const needs = askProgram(name, rest);
    if (needs) asks.push({ ask: needs });
    // Outside the work folder every plain word can name a file, so each of them is looked at.
    const away = here !== undefined && ![folder, tmpdir(), "/tmp"].some((root) => within(here, root));
    const parameters = words.map((word, i) => ({ word, writes: i > from && written(name, rest, i - from - 1) }));
    for (const { word, writes } of [...parameters.filter((_each, i) => i !== from), ...targets]) {
      const refuse = refuseKept(word, here ?? folder, patterns.has(word), kept, work, writes);
      if (refuse) return refuse;
      const theirs = own.length ? refuseKept(word, here ?? folder, patterns.has(word), own, work, true) : undefined;
      if (theirs && writes) return theirs;
      named ??= theirs;
      const path = pathIn(word) ?? (away && !word.startsWith("-") ? word : undefined);
      if (path === undefined) continue;
      const verdict = judgePath(absolute(path, here ?? folder), work, writes);
      if (verdict && "refuse" in verdict) return verdict.refuse;
      if (!verdict) continue;
      asks.push(verdict);
      if (own.length && mayReach(whole(path, here ?? folder), patterns.has(word), own, work)) above.push(verdict);
    }
  }
  if (!looks) {
    if (named) return `${named} To read it, use a command that does nothing else.`;
    for (const each of above) Object.assign(each, { ask: `${each.ask} ${MAY_REACH}`, near: true });
  }
  for (const each of asks) if (each.loses) each.loses = [...new Set([...each.loses, ...visited])];
  return undefined;
}

/**
 * Says why a text is refused as a shell command, whoever would allow it.
 *
 * @param text - the text
 * @param work - the work
 * @returns the reason, or undefined when nothing in it is refused for good
 */
export function refusedCommand(text: string, work: Work): string | undefined {
  // The text may be of another language, in which `a > b` writes no file. So what only a planner may not do is asked about instead.
  const asks: Ask[] = [];
  const refuse = refuseShell(text, work.role === "planner" ? { ...work, role: "coder" } : work, asks, work.folder);
  // Nobody asks about it here, so nothing would be kept before.
  return refuse ?? asks.find(({ loses }) => loses)?.ask;
}

/**
 * Puts the verdicts about the parts of one call together.
 *
 * @param verdicts - the verdicts; nothing for a part that may run
 * @returns a refusal, else one question with every reason. The user can allow it for good only when that is possible for each part, and
 *   until the commander restarts when each part can be allowed in one of the two ways.
 */
// TEST:guard.test.ts[for good, thrown away]
export function together(verdicts: (Verdict | undefined)[]): Verdict | undefined {
  const refused = verdicts.find((each) => each && "refuse" in each);
  if (refused) return refused;
  const asks = verdicts.filter((each): each is Ask => each !== undefined);
  // Who decides has to hear of a change before anything else, and of what would be lost.
  const first = asks.find(({ writes }) => writes) ?? asks.find(({ loses }) => loses) ?? asks[0];
  if (!first) return undefined;
  const also = [...new Set(asks.flatMap(({ ask, also = [] }) => [ask, ...also]))].filter((reason) => reason !== first.ask);
  /** Leaves out what is named twice. */
  const once = <T>(grants: T[]): T[] => [...new Map(grants.map((grant) => [JSON.stringify(grant), grant])).values()];
  const always = asks.every((each) => each.always) ? once(asks.flatMap((each) => each.always!)) : [];
  const passing = !always.length && asks.every((each) => each.always || each.session);
  const loses = [...new Set(asks.flatMap((each) => each.loses ?? []))];
  return {
    ask: first.ask,
    ...(first.writes ? { writes: true } : {}),
    ...(always.length ? { always } : {}),
    ...(passing ? { session: once(asks.flatMap((each): Passing[] => each.always ?? each.session!)) } : {}),
    ...(also.length ? { also } : {}),
    ...(loses.length ? { loses } : {}),
    ...(asks.some(({ near }) => near) ? { near: true } : {}),
  };
}

/**
 * Judges a shell text.
 *
 * @param text - the text
 * @param work - the work
 * @param start - the folder it runs in, when it is not the work folder
 * @returns why it is refused or has to be allowed first, or undefined when it may run
 */
export function judgeShell(text: string, work: Work, start = work.folder): Verdict | undefined {
  const asks: Ask[] = [];
  return decided(text, refuseShell(text, work, asks, start, "call"), asks);
}

/**
 * Judges code in a language that is read, apart from the question whether code may run at all.
 *
 * @param text - the code
 * @param language - its language
 * @param work - the work
 * @param start - the folder it runs in
 * @returns why it is refused, or what in it has to be allowed first, or undefined when nothing in it stands against it
 */
// TEST:plugins.test.ts[code]
export function judgeCode(text: string, language: Language, work: Work, start: string): Verdict | undefined {
  const asks: Ask[] = [];
  return decided(text, refuseProgram(text, language, work, asks, start) ?? refuseCode(text, work), asks);
}

/**
 * Puts together what was found in a text.
 *
 * @param text - the text
 * @param refuse - why it is refused, if it is
 * @param asks - what somebody has to allow first
 * @returns the verdict
 */
function decided(text: string, refuse: string | undefined, asks: Ask[]): Verdict | undefined {
  const lost = asks.find(({ loses }) => loses);
  if (!refuse && lost && GIT_VARIABLE.test(text)) return { refuse: `${lost.ask} ${UNCLEAR}` };
  return refuse ? { refuse } : together(asks);
}

/**
 * Lists the folders that hold installed programs, their manuals and what Xcode makes. Everybody has the same there, so reading it tells
 * nothing about the user. Folders with settings, such as `/opt/homebrew/etc`, are not among them.
 *
 * @param work - the work
 * @returns absolute paths
 */
function installed({ pi }: Work): string[] {
  const packages = ["bin", "include", "lib", "share"];
  return [
    ...["/bin", "/sbin", "/usr/sbin", "/usr/libexec", "/System/Library", "/Library/Developer", "/Applications"],
    ...["/usr", "/usr/local", "/opt/homebrew"].flatMap((root) => packages.map((name) => join(root, name))),
    ...["Cellar", "Caskroom", "opt"].map((name) => join("/opt/homebrew", name)),
    ...["CoreSimulator", "Xcode/DerivedData"].map((name) => join(homedir(), "Library/Developer", name)),
    // The programs of pi and its plugins, and not what they remember.
    ...["npm/node_modules", "git"].map((name) => join(pi || join(homedir(), ".pi", "agent"), name)),
  ];
}

/**
 * Lets an agent read without a question what holds nothing of the user: installed programs, and for an agent in a submodule the project
 * around it. Whether a call only reads is known for a planner alone, so it runs when a planner that may read there would not have to ask.
 * A call that does something else as well is asked about.
 *
 * @param work - the work
 * @param judged - judges the call for a given work
 * @param opened - further folders that somebody allowed to be read
 * @returns why it is refused or has to be allowed first, or undefined when it may run. `reads` names the folders when only reading them
 *   stands against the call
 */
// TEST:guard.test.ts[around, installed]
function readingBeside(work: Work, judged: (work: Work) => Verdict | undefined, opened: string[]): Verdict | undefined {
  const verdict = judged(work);
  if (!verdict || "refuse" in verdict) return verdict;
  const folders = [...installed(work), ...(work.around ? [work.around] : []), ...opened];
  const left = judged({ ...work, role: "planner", allowed: { tools: {}, commands: [], folders } });
  if (!left) return undefined;
  const grants = ("ask" in left && left.always) || [];
  const reads = grants.flatMap((grant) => ("folder" in grant ? [grant.folder] : []));
  return reads.length && reads.length === grants.length ? { ...verdict, reads } : verdict;
}

/**
 * Judges a call of an agent, with what it may read without a question (see `readingBeside`). A debugger that checks a plan in a folder that
 * somebody else may be changing (`planCheck`; the worker leaves it out while the folder is held for it) follows the rules of a planner, and what a planner would have to ask for because it may change
 * files is refused: nobody can allow it.
 *
 * @param work - the work
 * @param judged - judges the call for a given work
 * @param opened - further folders that somebody allowed to be read
 * @returns why it is refused or has to be allowed first, or undefined when it may run
 */
// TEST:guard.test.ts[around, installed, plan check]
export function besideReading(work: Work, judged: (work: Work) => Verdict | undefined, opened: string[] = []): Verdict | undefined {
  if (!work.planCheck) return readingBeside(work, judged, opened);
  // The rules of a planner ask whether there is a plan file: without one they are those of the commander. No tool can write this one.
  const verdict = readingBeside({ ...work, role: "planner", plan: "/dev/null" }, judged, opened);
  if (!verdict || "refuse" in verdict || !verdict.writes) return verdict;
  return { refuse: `${verdict.ask} Somebody else may change this folder, so who checks a plan only reads here: run nothing that changes files or may do so, also no tests.` };
}

/**
 * Judges reading a file or a folder with a tool of a plugin. Nobody knows how that reads a `..` behind a link, so both ways count.
 *
 * @param path - the path as written, from the work folder on
 * @param work - the work
 * @returns why it is refused or has to be allowed first, or undefined when it may be read
 */
export function judgeRead(path: string, work: Work): Verdict | undefined {
  return together(
    spellings(path).map((each) => {
      const refuse = refuseTarget(whole(each, work.folder), false, keptPaths(work), work, false);
      return refuse ? { refuse } : judgePath(absolute(each, work.folder), work, false);
    }),
  );
}

/**
 * Judges a tool call of an agent.
 *
 * @param tool - the name of the tool
 * @param input - its parameters
 * @param work - the role, the work folder, the plan file and what else the guard knows
 * @param renamed - whether the tool may name its parameters in another way, because a plugin put it in the place of the one of pi. A
 *   missing text is then no reason to refuse by itself, and who calls this looks at the other parameters.
 * @returns why the call is refused or has to be allowed first, or undefined when it may run
 */
// TEST:guard.test.ts[tools, unreadable, no text, spaces, planner, files, commands, asked, protected, debugger, git data, removal], plugins.test.ts[judge]
export function judge(tool: string, input: Record<string, unknown>, work: Work, renamed = false): Verdict | undefined {
  const { role } = work;
  if (!agentTools(role, work.readOnly).includes(tool)) return { refuse: `This tool is not available to a ${role} here.` };
  if (tool === "report") return undefined;
  // Another version of pi can name a parameter in another way. An empty text would be judged then, and something else would run.
  const needed = tool === "bash" ? "command" : "path";
  // Without a path `grep`, `find` and `ls` look at the work folder.
  const optional = ["grep", "find", "ls"].includes(tool) && (input.path ?? undefined) === undefined;
  if (!renamed && !optional && typeof input[needed] !== "string") {
    return { refuse: `This call of \`${tool}\` has no text in \`${needed}\`, so nobody can judge it.` };
  }
  if (tool === "bash") return judgeShell(String(input.command ?? ""), work);
  const writes = tool === "edit" || tool === "write";
  if (writes && work.planCheck) return { refuse: "Who checks a plan writes no files with this tool." };
  const path = String(input.path ?? (writes ? "" : "."));
  // `write` makes the file as it is written. Every other tool looks for one that is there.
  return together((tool === "write" ? [path] : spellings(path)).map((each) => judgeFile(absolute(each, work.folder), writes, work)));
}

/**
 * Judges what a file tool of pi does with one path.
 *
 * @param path - the absolute path
 * @param writes - whether the tool changes the file
 * @param work - the work
 * @returns why the call is refused or has to be allowed first, or undefined when it may run
 */
function judgeFile(path: string, writes: boolean, work: Work): Verdict | undefined {
  const { role, folder, plan } = work;
  if (!writes) return judgePath(path, work, false);
  if (role === "planner") {
    if (!plan) return { refuse: "The commander changes nothing itself." };
    if (real(path) === real(plan)) return undefined;
    // This is a mistake and no wish, so nobody is asked about it.
    if (basename(path) === basename(plan)) return { refuse: `The plan belongs into ${plan}.` };
  }
  if (within(path, folder) && !below(path, folder)) return { refuse: "That is the work folder itself, not a file." };
  // In a worktree .git is a file that names the place of the git data.
  if (below(path, folder) ? gitData(path, folder) : /\/\.git(\/|$)/i.test(real(path))) {
    return { refuse: "The git data may only be changed by git itself." };
  }
  // What a debugger changes here is judged by a second one afterwards, see review.ts.
  const verdict = judgePath(path, work, true);
  if (role !== "planner" || inScratch(path, folder) || (verdict && "refuse" in verdict)) return verdict;
  return { ask: `A planner writes only its plan file, ${plan}, and ${path} is another one.`, writes: true };
}
