// What brings the commander of a space back after it was ended: the conversation it had there, and the command to start it with.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import { folderOf } from "./conversation.ts";
import { replaceFile, tasksPlace } from "./tasks.ts";

/** The option of `dgrm` that begins a new conversation instead of going on with the last one of the space. */
export const NEW = "--new";

/** Marks the file as ours and names its form. */
const SCHEMA = "dogr-pi-commander.conversation/1";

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
