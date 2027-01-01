// Only the debugger that found problems may look at their repair: a new one would check everything again and find other things. Who that is,
// whether it can still do it, and whether a repair waits for it is read here from the logs. Pure functions; nothing is written.

import { covers } from "./review.ts";
import type { Note, Order, Report, Task } from "./tasks.ts";

/** How often in a row an agent has to fail before somebody else may do its work. */
const FAILS = 2;

/** One report of an agent. */
export interface Said {
  /** The id of its task. */
  by: string;
  /** What it claims. */
  outcome: Report["outcome"];
  /** When it was handed in, in milliseconds. */
  at: number;
  /** When the instruction was given that it answers; 0 when that is not known. */
  asked: number;
  /** The thread of that instruction, if any. */
  thread?: string;
}

/**
 * Lists the reports of an agent.
 *
 * @param by - the id of its task
 * @param notes - its notes
 * @param orders - its orders
 * @returns the reports, the oldest first
 */
// TEST:recheck.test.ts[finding]
export function saidBy(by: string, notes: Note[], orders: Order[]): Said[] {
  let on: Order | undefined;
  return notes.flatMap((note) => {
    if (note.kind === "took" && orders[note.order]?.kind === "instruction") on = orders[note.order];
    if (note.kind !== "report") return [];
    return [{ by, outcome: note.report.outcome, at: note.at, asked: on?.at ?? 0, ...(on?.thread ? { thread: on.thread } : {}) }];
  });
}

/**
 * Lists when the commander left a check of a coder's work out, each with the thread that the coder was in then.
 *
 * @param author - the task of the coder
 * @param orders - its orders
 * @returns the times with their threads, the oldest first
 */
// TEST:recheck.test.ts[finding]
export function skipsOf({ skipped, skips }: Pick<Task, "skipped" | "skips">, orders: Order[]): { at: number; thread?: string }[] {
  // An older version writes only the last time.
  const times = [...new Set([...(skips ?? []), ...(skipped === undefined ? [] : [skipped])])];
  return times.map((at) => {
    const thread = orders.findLast((order) => order.kind === "instruction" && (order.at ?? 0) <= at)?.thread;
    return { at, ...(thread ? { thread } : {}) };
  });
}

/** Tells whether a report judges the work. One that failed or asks something does not. */
const judges = ({ outcome }: Said): boolean => outcome === "done" || outcome === "rejected";

/**
 * Lists the rejections of some work that still stand. Each is settled for itself and in its own thread: once a debugger passed the work
 * there, or when the commander left the second check out and gave the author something further to do there. What was said or done without a
 * thread settles only what was found without one.
 *
 * @param author - when the commander left the check of the author's work out, if it did
 * @param orders - the orders of the author
 * @param checks - the reports of all debuggers that check this author
 * @returns the rejections, the oldest first
 */
// TEST:recheck.test.ts[finding]
export function standing(author: Pick<Task, "skipped" | "skips">, orders: Order[], checks: Said[]): Said[] {
  const judged = checks.filter(judges).sort((a, b) => a.at - b.at);
  const skips = skipsOf(author, orders);
  return judged.filter(({ outcome, at, thread }, index) => {
    if (outcome !== "rejected") return false;
    const passed = judged.slice(index + 1).some((later) => later.outcome === "done" && covers(later.thread, thread));
    const wentOn = (since: number) => orders.some((order) => order.kind === "instruction" && (order.at ?? 0) > since && covers(order.thread, thread));
    return !passed && !skips.some((skip) => skip.at > at && covers(skip.thread, thread) && wentOn(skip.at));
  });
}

/**
 * Finds the rejection for which only the debugger that wrote it may look at some work again: the last one that stands, see {@link standing}.
 *
 * @param author - when the commander left the check of the author's work out, if it did
 * @param orders - the orders of the author
 * @param checks - the reports of all debuggers that check this author
 * @param threads - the threads the check is for. What was found in another one is another matter, and what was found in none counts after
 *   what was found there. Empty when the check is for none: it settles nothing in a thread, so only what was found in none counts
 * @returns the rejection, or nothing
 */
// TEST:recheck.test.ts[finding]
export function findingOf(author: Pick<Task, "skipped" | "skips">, orders: Order[], checks: Said[], threads: string[]): Said | undefined {
  const found = standing(author, orders, checks);
  for (const thread of [...threads, undefined]) {
    const last = found.findLast((each) => each.thread === thread);
    if (last) return last;
  }
  return undefined;
}

/**
 * Tells whether an agent keeps failing: its model fails, it stops without a report, reports that it could not finish, or its pi crashes
 * or does not come up. A run that the commander or the user ended is no failure.
 *
 * @param notes - its notes
 * @param orders - its orders
 * @param gone - whether it is gone, so that a run that is not over never will be
 * @returns whether that happened at least twice in a row since it last judged something
 */
// TEST:recheck.test.ts[failing]
export function keepsFailing(notes: Note[], orders: Order[], gone: boolean): boolean {
  let failed = 0;
  /** Whether an instruction or an opening has not come to an end yet. */
  let open = false;
  let outcome: Report["outcome"] | undefined;
  for (const note of notes) {
    if (note.kind === "reopened") {
      if (open && orders[note.orders - 1]?.kind !== "end") failed++;
      open = true;
      outcome = undefined;
    } else if (note.kind === "took" && orders[note.order]?.kind === "instruction") {
      open = true;
      outcome = undefined;
    } else if (note.kind === "report") {
      outcome = note.report.outcome;
      if (outcome !== "failed") failed = 0;
    } else if (note.kind === "rest" && open) {
      if (note.why === "error" || note.why === "silent" || (note.why === "report" && outcome === "failed")) failed++;
      open = false;
    } else if (note.kind === "ended") {
      open = false;
    }
  }
  if (gone && open && orders.at(-1)?.kind !== "end") failed++;
  return failed >= FAILS;
}

/**
 * Tells how the repair of what a debugger found stands, for the panel. A debugger that was asked again is told by its own state.
 *
 * @param own - the reports of the debugger
 * @param author - the reports of the one whose work it checks
 * @param others - the reports of the other debuggers of that work
 * @returns `waiting` when the author reported the repair as done and nobody looked at it, `passed` when another debugger passed it since,
 *   or nothing when it is not repaired, when another one rejected this very repair, or when the debugger's last report is no rejection.
 *   What another one says of later work changes nothing, and neither does what anybody did or said in another thread or in none
 */
// TEST:recheck.test.ts[repair]
export function repairOf(own: Said[], author: Said[], others: Said[]): "waiting" | "passed" | undefined {
  const found = own.at(-1);
  if (found?.outcome !== "rejected") return undefined;
  const [repaired, further] = author.filter(({ outcome, asked, thread }) => outcome === "done" && asked > found.at && covers(thread, found.thread));
  if (!repaired) return undefined;
  const later = others.filter((each) => judges(each) && each.at > repaired.at && covers(each.thread, found.thread));
  if (later.some(({ outcome }) => outcome === "done")) return "passed";
  return later.some(({ at }) => !further || at < further.at) ? undefined : "waiting";
}
