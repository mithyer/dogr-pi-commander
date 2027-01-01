// What brings the commander of a space back after it was ended: the conversation it had there, and the command to start it with.

import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import { folderOf } from "./conversation.ts";
import { replaceFile, tasksPlace } from "./tasks.ts";

/** The option of `dgrm` that begins a new conversation instead of going on with the last one of the space. */
export const NEW = "--new";

/** Marks the file as ours and names its form. */
const SCHEMA = "dogr-pi-commander.conversation/1";

/** How long a newer version may take to come up and still count as the same commander, in milliseconds. */
const RENEWED_WITHIN = 60_000;

/** The options of pi that say which conversation is opened. */
const CHOOSES = ["--session", "--continue"];

/** The options that a restart repeats; a value follows each. Which conversation to open is remembered instead. */
const REPEATED = ["--provider", "--model", "--thinking"];

/**
 * Takes {@link NEW} out of the options, because pi does not know it.
 *
 * @param extra - the options from the command line
 * @returns whether a new conversation is wanted, and the other options
 * @throws Error when it comes with an option that picks a conversation
 */
// TEST:resume.test.ts[takeNew]
export function takeNew(extra: string[]): { fresh: boolean; options: string[] } {
  const options = extra.filter((option) => option !== NEW);
  const fresh = options.length !== extra.length;
  const chosen = CHOOSES.find((option) => options.includes(option));
  if (fresh && chosen) throw new Error(`${NEW} and ${chosen} cannot be used together.`);
  return { fresh, options };
}

/**
 * Names the file that remembers the conversation of a space.
 *
 * @param env - the environment
 * @param key - the key of the space
 * @returns the path
 */
export function conversationFile(env: Env, key: string): string {
  return join(tasksPlace(env, key), "conversation.json");
}

/**
 * Names the folder of the commander's own conversations. Without it pi keeps them with the person's conversations of the same
 * project, where a plain `pi --continue` would go on with the commander's.
 *
 * @param env - the environment
 * @param key - the key of the space
 * @returns the path
 */
// TEST:dgrm.test.ts[claims the space]
export function conversationsPlace(env: Env, key: string): string {
  return join(tasksPlace(env, key), "conversations");
}

/**
 * Reads which conversation the commander of a space had last.
 *
 * @param file - the file of {@link conversationFile}
 * @returns the session file of pi, or undefined when there is none to go on with: pi never wrote it, because nothing was said, or it was
 *   deleted, or the folder it was made in is gone
 */
// TEST:resume.test.ts[lastConversation]
export function lastConversation(file: string): string | undefined {
  try {
    const { schema, session } = JSON.parse(readFileSync(file, "utf8"));
    const folder = schema === SCHEMA ? folderOf(session) : undefined;
    return folder && existsSync(folder) ? session : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Remembers the conversation that runs now.
 *
 * @param file - the file of {@link conversationFile}
 * @param session - the session file of pi
 */
// TEST:resume.test.ts[lastConversation]
export function rememberConversation(file: string, session: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  replaceFile(file, { schema: SCHEMA, session });
}

/**
 * Adds the last conversation of the space to the options of pi, unless the person picked one.
 *
 * @param options - the options for pi
 * @param last - the session file of the last conversation, if there is one to go on with
 * @returns the options for pi
 */
// TEST:resume.test.ts[withConversation]
export function withConversation(options: string[], last?: string): string[] {
  return !last || CHOOSES.some((option) => options.includes(option)) ? options : [...options, "--session", last];
}

/**
 * Builds the command that starts the commander again after its terminal restarted.
 *
 * @param program - the path of `dgrm`
 * @param options - the options the person added
 * @returns the program and its arguments
 */
// TEST:resume.test.ts[restartCommand]
export function restartCommand(program: string, options: string[]): string[] {
  return [program, ...options.flatMap((option, at) => (REPEATED.includes(option) ? [option, options[at + 1]!] : []))];
}

/**
 * Names the file that a commander leaves for the newer version that takes its place.
 *
 * @param env - the environment
 * @param key - the key of the space
 * @returns the path
 */
export function handoverFile(env: Env, key: string): string {
  return join(tasksPlace(env, key), "handover.json");
}

/**
 * Leaves for the newer version what only this process knows.
 *
 * @param file - the file of {@link handoverFile}
 * @param draft - what the user typed and did not send
 */
// TEST:resume.test.ts[takeHandover]
export function leaveHandover(file: string, draft: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  replaceFile(file, { at: Date.now(), draft });
}

/**
 * Takes what the version before left. It is gone then, so that it counts once.
 *
 * @param file - the file of {@link handoverFile}
 * @returns the text the user did not send, and whether the change was just now; undefined when nothing was left
 */
// TEST:resume.test.ts[takeHandover]
export function takeHandover(file: string): { draft: string; renewed: boolean } | undefined {
  try {
    const { at, draft } = JSON.parse(readFileSync(file, "utf8"));
    rmSync(file);
    // The new version may not have started, and this is a start by hand on another day. The text is still the user's.
    return { draft: String(draft), renewed: Date.now() - at < RENEWED_WITHIN };
  } catch {
    return undefined;
  }
}

/** How long after an unexpected end the next one keeps the commander closed, in milliseconds (owner's decision of 2026-12-31). */
const CRASHED_WITHIN = 10 * 60_000;

/** The exit statuses of a program that a signal asked to end: SIGHUP, SIGINT and SIGTERM. Whoever sent it wants no commander back. */
const ASKED_TO_END = [129, 130, 143];

/**
 * Tells whether a pi that ended without the window asking for it crashed.
 *
 * @param status - its exit status; for one that a signal ended 128 and the number of the signal
 * @returns false when it ended without an error or was asked to end from outside
 */
// TEST:resume.test.ts[crashed]
export function crashed(status: number): boolean {
  return status !== 0 && !ASKED_TO_END.includes(status);
}

/**
 * Tells whether a commander that crashed is started again by itself. It may cost a turn, and one that crashes each time must not go on so.
 *
 * @param before - when it crashed the time before, in milliseconds; undefined when it did not
 * @param now - the present time in milliseconds
 * @returns whether that is long enough ago
 */
// TEST:resume.test.ts[crashed]
export function comesBack(before: number | undefined, now = Date.now()): boolean {
  return before === undefined || Math.abs(now - before) >= CRASHED_WITHIN;
}

/**
 * Tells whether an entry of a conversation only says that an agent was closed after its work was over. Nobody was woken by it and nothing
 * has to be done, so whoever looks for what came last, or for what the model was told, has to look past it.
 *
 * @param entry - the entry, as pi keeps it
 * @returns true for such news
 */
// TEST:resume.test.ts[closed]
export function onlyClosed(entry: unknown): boolean {
  const { type, customType, details } = (entry ?? {}) as Record<string, any>;
  return type === "custom_message" && customType === "agent-news" && details?.finished === true && details.wake === false;
}

/**
 * Tells from the end of a conversation whether the model still had something to do when its pi crashed.
 *
 * @param last - the last message of the conversation, as pi keeps it; undefined when there is none
 * @returns true when a turn was cut off or never began
 */
// TEST:resume.test.ts[cutOff]
export function cutOff(last: unknown): boolean {
  const { type, customType, details, message } = (last ?? {}) as Record<string, any>;
  // News that was only shown began nothing. The reminder follows a message of the user, and the notes of a restart wait for an answer.
  if (type === "custom_message") return customType === "agent-news" ? details?.wake !== false : ["commander-focus", "commander-renewed"].includes(customType);
  if (type !== "message") return false;
  // A model that failed would have been tried again. One that the user interrupted would not.
  if (message?.role === "assistant") return message.stopReason === "toolUse" || message.stopReason === "error";
  return message?.role === "user" || message?.role === "toolResult";
}
