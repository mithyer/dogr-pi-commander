// Makes session files of pi as tests need them.

import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sessionsFolder } from "../src/conversation.ts";

/**
 * Writes the lines of a session.
 *
 * @param messages - the messages in their order, each after the one before it; `parent` puts one after another one instead
 * @returns the entries, as the lines of a session file
 */
export function lines(messages: (Record<string, unknown> & { parent?: number })[]): string[] {
  return messages.map(({ parent, ...message }, at) => {
    const before = parent ?? at - 1;
    return JSON.stringify({ type: "message", id: `e${at}`, parentId: before < 0 ? null : `e${before}`, message });
  });
}

/** A message of the user. */
export const user = (text: string) => ({ role: "user", content: text });

/** A message of the agent with a text; `stopReason` says how its turn ended. */
export const agent = (text: string, stopReason = "stop") => ({ role: "assistant", content: [{ type: "text", text }], stopReason });

/**
 * Saves a session file where pi keeps those of a folder.
 *
 * @param home - the home folder
 * @param cwd - the folder pi worked in
 * @param id - the id of the session
 * @param body - the lines after the first one
 * @param age - how long ago it was written, in seconds
 * @returns the path of the file
 */
export function session(home: string, cwd: string, id: string, body: string[], age = 60): string {
  const folder = sessionsFolder(join(home, ".pi/agent"), cwd);
  mkdirSync(folder, { recursive: true });
  const path = join(folder, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
  writeFileSync(path, [JSON.stringify({ type: "session", version: 3, id, cwd }), ...body].join("\n") + "\n");
  const time = new Date(Date.now() - age * 1_000);
  utimesSync(path, time, time);
  return path;
}
