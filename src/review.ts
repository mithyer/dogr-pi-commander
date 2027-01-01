// A debugger may add checks but not change how the program behaves. Whether it kept to that is judged by a second debugger, and plain
// code decides what there is to judge: it reads the trees the worker extension noted around each run. Pure functions over the logs.

import type { Note, Order, Report, Task } from "./tasks.ts";

/** A name of a file that a line to a model may hold: path characters only, so that none reads like a sentence or needs quotes in a shell. */
export const PLAIN_NAME = /^[\w@./+-]{1,80}$/;

/** The most files that are named in a command for a debugger. */
const NAMED_IN_COMMAND = 30;

/** One run of an agent for the commander, in a folder under git. */
export interface Run {
  /** The tree before it; missing when git could not tell. */
  before?: string;
  /** The tree after it; missing while it runs, or when git could not tell. */
  after?: string;
  /** The commit that was checked out when it ended, or when it began while that is not known; missing from older agents. */
  commit?: string;
  /** Set when it did not see exactly one commit: another one was checked out at its end, or files in a submodule were not committed. */
  inexact?: true;
  /** The files that differ between the two, from the top of the repository. */
  files: string[];
  /** The lines added and removed; missing when nothing differs or git could not tell. */
  lines?: [number, number];
  /** Set when it contained a merge, which may have brought some of the files. */
  merge?: true;
  /** When it began, in milliseconds. */
  from: number;
  /** When it ended; missing while it runs. */
  to?: number;
  /** The trees of the changes it was asked to check. */
  reviews: string[];
  /** The outcome of the report it handed in. */
  outcome?: Report["outcome"];
  /** The thread of the instruction it began with; missing when that belonged to none. */
  thread?: string;
}

/**
 * Tells whether new work may build on what a run left uncommitted without anybody being asked. What belongs to another thread is not to end
 * up in its commits. Where one side belongs to no thread there is nothing to tell apart, as before there were threads.
 *
 * @param run - the run
 * @param thread - the thread of the new work, if any
 * @returns whether both can belong together
 */
// TEST:uncommitted.test.ts[threads]
export const sharesThread = (run: Pick<Run, "thread">, thread?: string): boolean => !thread || !run.thread || run.thread === thread;

/**
 * Tells whether what was done for one thread settles something in another one. Other than {@link sharesThread} this goes one way: what belongs
 * to no thread is settled by everything, but an instruction without a thread settles nothing that belongs to one, because nobody said that
 * it was about that.
 *
 * @param by - the thread of the judgement or the decision, if any
 * @param thread - the thread of what may be settled, if any
 * @returns whether it is settled by that
 */
// TEST:review.test.ts[covers], land.test.ts[no check]
export const covers = (by: string | undefined, thread: string | undefined): boolean => !thread || by === thread;

/** A task with what it did. */
export interface Work {
  /** The task. */
  task: Task;
  /** Its runs, the oldest first. */
  runs: Run[];
  /** Whether its agent is gone, so that a run that is not over never will be. */
  gone: boolean;
}

/** A change of a debugger that no other debugger passed and that the user did not accept. */
export interface Unchecked {
  /** The id of the debugger's task. */
  task: string;
  /** What names the change: the tree after it, or for an unknown one the time it began. */
  key: string;
  /** The tree before it; missing when what was changed is not known. */
  before?: string;
  /** The tree after it; missing like `before`. */
  after?: string;
  /** The files that were changed, as far as known. */
  files: string[];
}

/** What a coder changed since the commander last decided whether it needs a check. */
export interface Undecided {
  /** The id of the coder's task. */
  task: string;
  /** The files that were changed, as far as known, from the top of the repository. */
  files: string[];
  /** The lines added, summed over the runs. */
  added: number;
  /** The lines removed, summed over the runs. */
  removed: number;
  /** Set when one of the runs contained a merge, which may have brought some of the files. */
  merge?: true;
  /** Set when not all of what was changed is known. */
  unknown?: true;
  /** The id of a debugger that is still open and checked earlier work of the coder, so that it should get this change as well. */
  checkedBy?: string;
  /** The thread to name in an instruction to either of the two about this change; missing when it is the only open one or there is none. */
  askIn?: string;
  /** The id of the debugger that rejected the work of the coder before this change, which is then mostly the repair. */
  rejectedBy?: string;
  /** The part that was done for other threads, which a check or a skip settles as well. Without git the files are not known. */
  elsewhere?: { thread: string; files: string[] }[];
  /**
   * Whether the coder is in no thread by now, so that a check of it covers nothing of `elsewhere`. What covers it is a debugger that is sent
   * with the thread of that part, or `review_skip`.
   */
  apart?: true;
}

/**
 * Puts the notes of an agent together into its runs.
 *
 * @param notes - its notes
 * @param orders - its orders
 * @returns the runs on instructions of the commander that were noted, the oldest first
 */
// TEST:review.test.ts[runs, thread]
export function runsOf(notes: Note[], orders: Order[]): Run[] {
  const runs: Run[] = [];
  /** The trees the last instruction asked to check. An instruction steered into a run counts for that run. */
  let reviews: string[] = [];
  /** The thread of the last instruction. */
  let thread: string | undefined;
  for (const note of notes) {
    const run = runs.at(-1);
    const open = run && run.to === undefined ? run : undefined;
    if (note.kind === "took" && orders[note.order]?.kind === "instruction") {
      reviews = orders[note.order]!.reviews ?? [];
      thread = orders[note.order]!.thread;
    } else if (note.kind === "before") {
      const commit = note.commit ? { commit: note.commit } : {};
      runs.push({ ...(note.tree ? { before: note.tree } : {}), ...commit, ...(note.inside ? { inexact: true as const } : {}), files: [], from: note.at, reviews, ...(thread ? { thread } : {}) });
    } else if (note.kind === "report" && open) {
      open.outcome = note.report.outcome;
      open.reviews = reviews;
    } else if (note.kind === "after" && open) {
      Object.assign(open, { to: note.at, ...(note.tree && note.files ? { after: note.tree, files: note.files } : {}) });
      // From an older agent the commit before is not known, and neither is then whether it stayed the same.
      if (note.inside || note.commit !== open.commit) open.inexact = true;
      if (note.commit) open.commit = note.commit;
      if (note.lines) open.lines = note.lines;
      if (note.merge) open.merge = true;
    } else if (note.kind === "reopened" && open) {
      // Its pi crashed in the middle of it. What the run changed stays unknown, also when the next one only reads and is not noted.
      open.to = note.at;
    }
  }
  return runs;
}

/**
 * Finds what a debugger changed that nobody passed. Runs that follow each other count as one change, so that a check that was added
 * and taken back leaves nothing to check, and a check that was passed stays passed.
 *
 * @param author - the debugger
 * @param reviewers - the debuggers that were asked to check its changes
 * @returns the changes, the oldest first
 */
// TEST:review.test.ts[unchecked]
export function uncheckedOf(author: Work, reviewers: Work[]): Unchecked[] {
  const passed = new Set(author.task.accepted ?? []);
  for (const { runs } of reviewers) {
    for (const { outcome, before, after, reviews } of runs) {
      // A reviewer that changed files itself judged something else than what it was asked about.
      if (outcome === "done" && after !== undefined && before === after) for (const tree of reviews) passed.add(tree);
    }
  }
  const found: Unchecked[] = [];
  for (const [index, run] of author.runs.entries()) {
    const over = run.to !== undefined;
    // A run that goes on is not judged yet. One that was left open is over, but what it changed is not known.
    if (!over && !author.gone && index === author.runs.length - 1) continue;
    const { before, after, files } = run;
    if (!before || !after) {
      found.push({ task: author.task.id, key: `unknown:${run.from}`, files: [] });
      continue;
    }
    const last = found.at(-1);
    if (last?.after === before && !passed.has(before)) {
      Object.assign(last, { after, key: after, files: [...new Set([...last.files, ...files])] });
    } else {
      found.push({ task: author.task.id, key: after, before, after, files });
    }
  }
  return found.filter(({ key, before, after }) => !passed.has(key) && (!after || before !== after));
}

/**
 * Writes the command of git that shows a change. Between its two trees others may have committed something, so the files are named.
 *
 * @param change - the change
 * @returns the command, for all that differs when there are many files or a name would need quotes
 */
// TEST:review.test.ts[command], crew.test.ts[review]
export function commandFor({ before, after, files }: Unchecked): string {
  const plain = files.length > 0 && files.length <= NAMED_IN_COMMAND && files.every((file) => PLAIN_NAME.test(file));
  // ":/" makes git read the name from the top of the repository, wherever the agent works.
  return [`git diff ${before} ${after}`, ...(plain ? ["--", ...files.map((file) => `:/${file}`)] : [])].join(" ");
}

/**
 * Names the files that an agent changed although a debugger had made checks in them before. A check in the same file as the code, as
 * some languages write them, is named too, so this asks for a look and proves nothing.
 *
 * @param agent - the runs of the agent
 * @param debuggers - the debuggers of the same folder that checked nobody's changes
 * @returns the files
 */
// TEST:review.test.ts[touched]
export function touchedChecks(agent: Run[], debuggers: Work[]): string[] {
  const touched = agent.flatMap((run) => {
    const made = new Set(debuggers.flatMap(({ runs }) => runs.filter((each) => (each.to ?? Infinity) <= run.from).flatMap((each) => each.files)));
    return run.files.filter((file) => made.has(file));
  });
  return [...new Set(touched)];
}

/**
 * Finds what a coder changed that the commander has not decided about yet. A decision is a debugger that was asked to check the coder,
 * or a reason to leave the check out. What the coder changes afterwards asks for a new one. Nothing is held back by this: the commander
 * is only reminded of it.
 *
 * @param author - the coder
 * @param finished - when it came to rest at the end of its work, in milliseconds
 * @param decided - when the commander last decided, in milliseconds; 0 when it never did. As a function it tells that for what was done in a
 *   thread, or in none
 * @returns the change, or nothing when there is nothing to decide
 */
// TEST:review.test.ts[undecided]
export function undecidedOf({ task, runs, gone }: Work, finished: number[], decided: number | ((thread?: string) => number)): Undecided | undefined {
  const since = (thread?: string) => (typeof decided === "number" ? decided : decided(thread));
  // No run was noted, because the folder is under no git: only that the coder finished is known.
  if (!runs.length) {
    return finished.some((at) => at > since()) ? { task: task.id, files: [], added: 0, removed: 0, unknown: true } : undefined;
  }
  const pending = runs.filter((run, index) => {
    // A run that was left open is over when a later one began or the agent is gone; the one that goes on is not judged yet.
    const over = run.to ?? (gone || index < runs.length - 1 ? run.from : 0);
    return over > since(run.thread) && (!run.after || run.files.length > 0);
  });
  if (!pending.length) return undefined;
  const sum = (side: 0 | 1) => pending.reduce((total, run) => total + (run.lines?.[side] ?? 0), 0);
  return {
    task: task.id,
    files: [...new Set(pending.flatMap((run) => run.files))],
    added: sum(0),
    removed: sum(1),
    ...(pending.some((run) => run.merge) ? { merge: true as const } : {}),
    ...(pending.some((run) => !run.after) ? { unknown: true as const } : {}),
  };
}
