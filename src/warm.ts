// Whether the prompt cache of a resting agent is worth keeping until the agent is needed again. Plain code, no model.
//
// pi repeats the last request before the cache runs out. With the prices of Claude 5.6 that costs a 25th of writing the cache anew, but an
// agent that is not needed again would be kept warm for nothing. pi cannot know which one that is; the files of the tasks tell it.

import { dirname } from "node:path";
import { factsOfTask } from "./crew.ts";
import { type Report, TaskFolder, isFailure } from "./tasks.ts";

/** How long the commander gets to read a report and to pass it on, in milliseconds: as long as the usual cache lives. */
const PASS_ON = 5 * 60_000;

/** How long pi goes on repeating the last request without a real one, in milliseconds. */
const KEPT_UP = 30 * 60_000;

/** Whether the prompt cache of an agent that does not work is still there, as far as plain code can tell. */
export type CacheState = "probably there" | "gone" | "unknown";

/**
 * Finds what an agent claimed last.
 *
 * @param folder - the files of its task
 * @returns the outcome of its last report, or nothing when it handed in none
 */
function lastOutcome(folder: TaskFolder): Report["outcome"] | undefined {
  return folder.notes().findLast((note) => note.kind === "report")?.report.outcome;
}

/**
 * Tells whether a resting agent will probably get more work before long: a coder while a debugger checks its work, and a debugger that
 * found something while its author corrects it. Everybody else may rest for hours, and a cache that is kept for nothing only costs.
 *
 * @param folder - the files of its task
 * @param now - the present time, in milliseconds
 * @returns whether its cache is worth keeping; false when the files cannot be read
 */
// TEST:warm.test.ts[coder, debugger, nobody]
export function neededSoon(folder: TaskFolder, now = Date.now()): boolean {
  try {
    const self = folder.task();
    // A debugger that found nothing is done with this work, and a planner is not asked again by itself.
    if (self.role === "planner" || (self.role === "debugger" && !isFailure(lastOutcome(folder)))) return false;
    return TaskFolder.all(dirname(folder.path)).some((other) => {
      const { id, checks } = other.task();
      if (self.role === "debugger" ? id !== self.checks : checks !== self.id) return false;
      const { state, rested } = factsOfTask(other);
      if (state === "gone") return false;
      if (state === "working") return true;
      // It just came to rest. A coder is needed again only when the debugger found something; a debugger looks at every correction.
      const more = self.role === "debugger" || isFailure(lastOutcome(other));
      return more && rested !== undefined && now - rested < PASS_ON;
    });
  } catch {
    return false;
  }
}

/**
 * Tells whether the prompt cache of an agent is probably still there. When it is gone, the next request pays for the whole conversation
 * at the full price once more, so the commander has to know it when it chooses between this agent and a new one.
 *
 * @param folder - the files of its task
 * @param now - the present time, in milliseconds
 * @returns the state, or nothing while the agent works
 */
// TEST:warm.test.ts[cacheOf]
export function cacheOf(folder: TaskFolder, now = Date.now()): CacheState | undefined {
  const { state, rested, context } = factsOfTask(folder);
  if (state === "working") return undefined;
  // Nobody refreshes it any more, and the one that is closed for room is the one that rests longest.
  if (state === "gone") return "gone";
  // A model that does not tell its use does not tell about its cache either (those of Antigravity).
  if (context === undefined || rested === undefined) return "unknown";
  const rests = now - rested;
  return rests < PASS_ON || (rests < KEPT_UP && neededSoon(folder, now)) ? "probably there" : "gone";
}
