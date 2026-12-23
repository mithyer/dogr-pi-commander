// A debugger may add checks but not change how the program behaves. Whether it kept to that is judged by a second debugger, and plain
// code decides what there is to judge: it reads the trees the worker extension noted around each run. Pure functions over the logs.

import type { Note, Order, Report, Task } from "./tasks.ts";

/** One run of an agent for the commander, in a folder under git. */
export interface Run {
  /** The tree before it; missing when git could not tell. */
  before?: string;
  /** The tree after it; missing while it runs, or when git could not tell. */
  after?: string;
  /** The files that differ between the two, from the top of the repository. */
  files: string[];
  /** When it began, in milliseconds. */
  from: number;
  /** When it ended; missing while it runs. */
  to?: number;
  /** The trees of the changes it was asked to check. */
  reviews: string[];
  /** The outcome of the report it handed in. */
  outcome?: Report["outcome"];
}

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

/**
 * Puts the notes of an agent together into its runs.
 *
 * @param notes - its notes
 * @param orders - its orders
 * @returns the runs on instructions of the commander that were noted, the oldest first
 */
// TEST:review.test.ts[runs]
export function runsOf(notes: Note[], orders: Order[]): Run[] {
  const runs: Run[] = [];
  /** The trees the last instruction asked to check. An instruction steered into a run counts for that run. */
  let reviews: string[] = [];
  for (const note of notes) {
    const run = runs.at(-1);
    const open = run && run.to === undefined ? run : undefined;
    if (note.kind === "took" && orders[note.order]?.kind === "instruction") {
      reviews = orders[note.order]!.reviews ?? [];
    } else if (note.kind === "before") {
      runs.push({ ...(note.tree ? { before: note.tree } : {}), files: [], from: note.at, reviews });
    } else if (note.kind === "report" && open) {
      open.outcome = note.report.outcome;
      open.reviews = reviews;
    } else if (note.kind === "after" && open) {
      Object.assign(open, { to: note.at, ...(note.tree && note.files ? { after: note.tree, files: note.files } : {}) });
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
