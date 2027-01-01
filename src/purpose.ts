// What a question to the user is for. A question such as "May the commander call it?" cannot be answered by somebody who does not know
// what the call is part of, so every question begins with that. The reasons are words of a model: they are marked as such and kept in
// one line each, so that they cannot look like the text of the program.

import { onlyClosed } from "./resume.ts";

/** The most characters of one reason. The question itself has to stay in sight. */
const LONGEST = 400;

/** Writes a text in one line and cuts it. */
const short = (text: string) => {
  const line = text.replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, " ").trim();
  return line.length > LONGEST ? `${line.slice(0, LONGEST - 1)}…` : line;
};

/**
 * Writes the lines a question begins with.
 *
 * @param step - what happens after a yes, written by the program
 * @param why - the reason the model gave
 * @param saw - what the model saw before
 * @returns the lines
 */
// TEST:purpose.test.ts[purpose]
export function purpose(step: string, why?: string, saw?: string): string {
  return [
    `Next step: ${short(step)}`,
    ...(why?.trim() ? [`Why, says the commander: ${short(why)}`] : []),
    ...(saw?.trim() ? [`What it saw: ${short(saw)}`] : []),
  ].join("\n");
}

/** The text of a message of a session. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part) => (part?.type === "text" ? [String(part.text)] : [])).join(" ");
}

/**
 * Finds in a session what a tool call is for: what the model said since it was last spoken to, and what the user wrote last. A call of a
 * plugin has no parameter for a reason, so this is all there is.
 *
 * @param branch - the entries of the session, the oldest first
 * @param speaker - who the model is for the user
 * @returns a line for each that is there; empty when there is none
 */
// TEST:purpose.test.ts[session]
export function purposeIn(branch: readonly unknown[], speaker: string): string {
  let said = "";
  let spokenTo = false;
  for (const entry of [...branch].reverse() as any[]) {
    // News of an agent wakes the model like a message of the user does, but not that one was closed after its work was over.
    if (entry?.type === "custom_message" && !onlyClosed(entry)) spokenTo = true;
    if (entry?.type !== "message") continue;
    const { role, content } = entry.message ?? {};
    const text = short(textOf(content));
    if (role === "assistant" && !spokenTo) said ||= text;
    if (role !== "user" || !text) continue;
    return [...(said ? [`Why, says ${speaker}: ${said}`] : []), `You last wrote: ${text}`].join("\n");
  }
  return said && `Why, says ${speaker}: ${said}`;
}
