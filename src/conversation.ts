// Reads what was said in a session of pi that the user runs in a pane of their own: the last questions and their final answers,
// and nothing else of it. Tool calls, their output and the thinking stay in the file, so that less of the user's work goes to the
// provider of the commander's model than a screen would show.
//
// Which session a pane shows is known only when its backend kept the command that pi reported for its next start (dogr-backend);
// otherwise the user picks it from the sessions of the pane's folder. The rules are those of the conversation panel of Dogr
// Desktop (`dogr-app/src/conversation.rs`).
// TEST:conversation.test.ts

import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { oneLine } from "./world.ts";

/** The first line of every instruction the commander gives an agent. A session that begins with it is no talk with the user. */
export const FROM_COMMANDER = "[instruction of the commander]";

/** The arguments of the command pi reports for its next start that tell where its session is. */
export const REPORT_ARGS = ["--session", "--session-dir", "--agent-dir"];

/** How many questions with their answers are read. */
export const EXCHANGES = 3;

/** How many sessions of a folder the user can pick from. */
const CHOICES = 8;

/** How many of the commander's own conversations the user can go back to. */
const OWN_CHOICES = 50;

/** The longest question or answer that is handed over, in characters. */
const MAX_TEXT = 4_000;

/** The longest title of a session, in characters. */
const MAX_TITLE = 80;

/** The most bytes of a session file that are read to find its first line. */
const HEADER_BYTES = 16 * 1024;

/** The command that pi reported for starting it again, as the backend keeps it. */
export interface ResumeReport {
  /** The name or path of the program. */
  program: string;
  /** The folder the command runs in. */
  cwd?: string;
  /** The values of the arguments that were asked for. */
  values: Record<string, string>;
}

/** One question of the user with the final answer to it. */
export interface Exchange {
  /** What was asked, as typed. */
  question: string;
  /** The final answer, or a note that the run was stopped or failed. Missing while there is none. */
  answer?: string;
}

/** A session that the user can pick. */
export interface SessionChoice {
  /** The session file. */
  path: string;
  /** When it was last written, in milliseconds. */
  changed: number;
  /** Its name or its first question, on one line. */
  title: string;
}

/** A conversation of the commander that the user can go back to. */
export interface Conversation extends SessionChoice {
  /** How many texts of the user it holds. */
  messages: number;
}

/**
 * Names pi's own folder when it was not moved.
 *
 * @param home - the home folder of the user
 * @returns the path
 */
export function usualAgentDir(home: string): string {
  return join(home, ".pi", "agent");
}

/**
 * Names the folder in which pi keeps the sessions of a folder. pi exports no function for this that does not also create it.
 *
 * @param agentDir - pi's own folder
 * @param cwd - the folder pi works in
 * @returns the path
 */
// TEST:conversation.test.ts[sessions of a folder]
export function sessionsFolder(agentDir: string, cwd: string): string {
  return join(agentDir, "sessions", `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`);
}

/**
 * Reads the folder a session file was made in.
 *
 * @param path - the session file
 * @returns the folder, or undefined when the file cannot be read or is no session of pi
 */
// TEST:resume.test.ts[lastConversation], conversation.test.ts
export function folderOf(path: string): string | undefined {
  if (!path.endsWith(".jsonl")) return undefined;
  try {
    if (!statSync(path).isFile()) return undefined;
    const bytes = Buffer.alloc(HEADER_BYTES);
    const file = openSync(path, "r");
    try {
      const length = readSync(file, bytes, 0, bytes.length, 0);
      const header = JSON.parse(bytes.toString("utf8", 0, length).split("\n")[0]!);
      return header?.type === "session" && typeof header.cwd === "string" ? header.cwd : undefined;
    } finally {
      closeSync(file);
    }
  } catch {
    return undefined;
  }
}

/** The names of the files of a folder; none when it cannot be read. */
function filesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

/**
 * Finds the session file that a report of pi names.
 *
 * @param home - the home folder of the user
 * @param report - the report
 * @returns the file, or nothing when the report names no session of pi that is there
 */
// TEST:conversation.test.ts[reported]
export function reportedFile(home: string, report: ResumeReport): string | undefined {
  const { cwd, values } = report;
  // A path of the report is relative to the command's folder; an absolute one stays as it is.
  const at = (text: string): string => resolve(cwd ?? "/", text);
  const session = values["--session"];
  if (!session) return undefined;
  if (/[/\\]/.test(session)) {
    const path = at(session);
    return folderOf(path) === undefined ? undefined : path;
  }
  let folder: string;
  if (values["--session-dir"]) folder = at(values["--session-dir"]);
  else if (cwd) folder = sessionsFolder(values["--agent-dir"] ? at(values["--agent-dir"]) : usualAgentDir(home), cwd);
  else return undefined;
  // pi names a session's file `<time>_<id>.jsonl`.
  const name = filesIn(folder).find((file) => file.endsWith(`_${session}.jsonl`));
  return name && folderOf(join(folder, name)) !== undefined ? join(folder, name) : undefined;
}

/** The entries of a session file. A line that is not complete yet is left out. */
function entriesOf(path: string): any[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        const entry = JSON.parse(line);
        return entry && typeof entry === "object" ? [entry] : [];
      } catch {
        return [];
      }
    });
}

/** The text of the content of a message, without thinking, tool calls and pictures. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts = content.filter((part) => part?.type === "text").map((part) => String(part.text ?? ""));
  return parts.join("\n").trim();
}

/** What the user typed for a question: the command of a skill instead of its whole text, and a note of the pictures. */
function questionOf(content: unknown): string {
  let text = textOf(content);
  const skill = /^<skill name="([^"]*)"[\s\S]*?\n<\/skill>([\s\S]*)$/.exec(text);
  if (skill) text = `/skill:${skill[1]} ${skill[2]!.trim()}`.trimEnd();
  const pictures = Array.isArray(content) ? content.filter((part) => part?.type === "image").length : 0;
  return pictures ? `${text} [${pictures} picture(s)]`.trim() : text;
}

/** Cuts the middle out of a long text. Its start and its end tell the most. */
function cut(text: string): string {
  if (text.length <= MAX_TEXT) return text;
  const half = MAX_TEXT / 2;
  return `${text.slice(0, half)}\n[... ${text.length - MAX_TEXT} characters left out ...]\n${text.slice(-half)}`;
}

/**
 * Reads the last questions of a session with their final answers. Only the branch that the session is on counts.
 *
 * @param path - the session file
 * @returns at most {@link EXCHANGES} of them, the oldest first
 * @throws Error when the file cannot be read
 */
// TEST:conversation.test.ts[exchanges]
export function exchangesOf(path: string): Exchange[] {
  const entries = entriesOf(path).filter((entry) => entry.type !== "session" && typeof entry.id === "string");
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  // pi goes on from the last entry it wrote; each entry names the one before it.
  const branch: any[] = [];
  const seen = new Set<string>();
  for (let at = entries.at(-1); at && !seen.has(at.id); at = byId.get(at.parentId)) {
    seen.add(at.id);
    branch.push(at);
  }
  const found: Exchange[] = [];
  /** Whether the answer of the last exchange is the note of a failure, which a later try takes away. */
  let failed = false;
  for (const { type, message } of branch.reverse()) {
    if (type !== "message" || !message) continue;
    if (message.role === "user") {
      const question = questionOf(message.content);
      if (question) found.push({ question: cut(question) });
      failed = false;
      continue;
    }
    const last = found.at(-1);
    if (message.role !== "assistant" || !last) continue;
    const text = textOf(message.content);
    if (message.stopReason === "error") {
      last.answer = cut(`[failed: ${String(message.errorMessage ?? "").trim()}]`);
      failed = true;
      continue;
    }
    if (failed) delete last.answer;
    failed = false;
    if (message.stopReason === "aborted") last.answer = cut(`${text} [stopped by the user]`.trim());
    // A step with a tool is no final answer.
    else if (message.stopReason !== "toolUse" && text) last.answer = cut(text);
  }
  return found.slice(-EXCHANGES);
}

/**
 * Names a session for the user: the name it was given, else its first question.
 *
 * @param path - the session file
 * @returns one line; empty while nothing was asked in it
 * @throws Error when the file cannot be read
 */
// TEST:conversation.test.ts[sessions of a folder]
export function titleOf(path: string): string {
  return titleFrom(entriesOf(path));
}

/** The same for the entries of a session. */
function titleFrom(entries: any[]): string {
  let name = "";
  let first = "";
  for (const entry of entries) {
    if (entry.type === "session_info") name = String(entry.name ?? "");
    else if (!first && entry.type === "message" && entry.message?.role === "user") first = questionOf(entry.message.content);
  }
  // A session of an agent is named by its task, so what tells it apart is how it begins.
  const title = oneLine(first.startsWith(FROM_COMMANDER) ? first : name || first);
  return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 3)}...` : title;
}

/** When a file was last written, in milliseconds; nothing when it is not there. */
export function changedAt(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

/**
 * Lists the newest sessions that the user had in a folder. Those of the commander's agents and the commander's own are left out.
 *
 * @param agentDir - pi's own folder
 * @param cwd - the folder
 * @param own - the commander's own session file, if it has one
 * @returns at most {@link CHOICES} sessions, the newest first
 */
// TEST:conversation.test.ts[sessions of a folder]
export function sessionsOf(agentDir: string, cwd: string, own?: string): SessionChoice[] {
  const folder = sessionsFolder(agentDir, cwd);
  const files = filesIn(folder)
    .map((name) => join(folder, name))
    .filter((path) => path !== own)
    .flatMap((path) => {
      const changed = changedAt(path);
      return changed === undefined ? [] : [{ path, changed }];
    })
    .sort((a, b) => b.changed - a.changed);
  const found: SessionChoice[] = [];
  // Only as many files are opened as it takes: a folder can hold hundreds of sessions.
  for (const { path, changed } of files) {
    if (found.length === CHOICES) break;
    // The name of the sessions folder is the same for `a/b-c` and `a/b/c`, so the file says which it was.
    if (folderOf(path) !== cwd) continue;
    try {
      const title = titleOf(path);
      if (title && !title.startsWith(FROM_COMMANDER)) found.push({ path, changed, title });
    } catch {
      // A file that went away between the listing and the reading.
    }
  }
  return found;
}

/**
 * Lists the newest conversations that the commander of a space had with the user. Those without a text of the user are left out, and
 * so are those whose folder is gone, because pi cannot go on with them.
 *
 * @param folder - the folder with the conversations of the space
 * @param current - the session file of the one that runs now
 * @returns at most {@link OWN_CHOICES} conversations, the newest first
 */
// TEST:conversation.test.ts[own conversations]
export function conversationsOf(folder: string, current?: string): Conversation[] {
  const files = filesIn(folder)
    .map((name) => join(folder, name))
    .filter((path) => path !== current)
    .flatMap((path) => {
      const changed = changedAt(path);
      return changed === undefined ? [] : [{ path, changed }];
    })
    .sort((a, b) => b.changed - a.changed)
    .slice(0, OWN_CHOICES);
  return files.flatMap(({ path, changed }) => {
    try {
      const cwd = folderOf(path);
      if (cwd === undefined || !statSync(cwd).isDirectory()) return [];
      const entries = entriesOf(path);
      const messages = entries.filter((entry) => entry.type === "message" && entry.message?.role === "user").length;
      return messages ? [{ path, changed, title: titleFrom(entries), messages }] : [];
    } catch {
      // Its folder is gone, or the file went away between the listing and the reading.
      return [];
    }
  });
}
