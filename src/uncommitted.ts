// Which changes in a checkout are not committed and not accounted for. Before an agent writes there the user is asked about them, because
// they could end up in a commit of the agent. What the user agreed to leave, and what an agent of this commander wrote itself, is
// accounted for as long as the file stays as it is.

import type { Work } from "./review.ts";
import { type Difference, differences, headTree, insideSubmodules, snapshot } from "./snapshot.ts";

/** Changes the user has to be asked about. */
export interface OpenChanges {
  /** The whole checkout as it was looked at; missing when git could not tell. */
  tree?: string;
  /** The files that can be committed, from the top of the repository. */
  files: string[];
  /** The submodules with changes inside, which only a commit in the submodule itself can take. */
  inside: string[];
  /** What names these changes, for {@link Uncommitted.agree}. */
  keys: string[];
}

/** Names a file together with what is in it. */
const keyOf = (path: string, content: string) => `${path}\0${content}`;

/** Names changes inside of a submodule. Their content is not known, so further ones there have the same name. */
const insideKey = (path: string) => keyOf(path, "inside");

/**
 * Finds the files whose present content an agent wrote. A run only counts for a file that was clean or accounted for when the run began:
 * otherwise it holds changes of somebody else as well. A change the user makes during a run cannot be told from one of the agent.
 *
 * @param folder - a folder in the checkout
 * @param open - what differs from the commit that is checked out
 * @param works - the agents that worked there
 * @param known - what is accounted for already; what is found is added
 */
function addWritten(folder: string, open: Difference[], works: Work[], known: Set<string>): void {
  const committed = new Map(open.map(({ path, before }) => [path, before]));
  const runs = works
    .flatMap(({ task, runs }) => runs.map((run) => ({ ...run, start: task.startCommit })))
    // git is only asked about runs that matter.
    .filter(({ files }) => files.some((file) => committed.has(file)))
    .sort((a, b) => a.from - b.from);
  for (const { before, after, start } of runs) {
    if (!before || !after) continue;
    const written = differences(folder, before, after);
    if (!written) continue;
    const early = start ? differences(folder, start, before) : undefined;
    /** What was changed already when the run began. */
    const dirty = early && new Set(early.map(({ path }) => path));
    for (const { path, before: old, after: now } of written) {
      const clean = old === committed.get(path) || (dirty !== undefined && !dirty.has(path));
      if (clean || known.has(keyOf(path, old))) known.add(keyOf(path, now));
    }
  }
}

/** Remembers which uncommitted changes the user agreed to leave. It lasts as long as the commander runs. */
// TEST:uncommitted.test.ts
export class Uncommitted {
  /** What the user agreed to, by folder. */
  readonly #agreed = new Map<string, Set<string>>();

  /**
   * Finds the changes nobody accounted for.
   *
   * @param folder - a folder in the checkout
   * @param works - the agents that worked there
   * @returns the changes, or undefined when there is nothing to ask about
   */
  open(folder: string, works: Work[]): OpenChanges | undefined {
    const seen = snapshot(folder);
    if (!seen) return undefined;
    const { tree } = seen;
    const head = tree && headTree(folder);
    const all = tree && head ? differences(folder, head, tree) : undefined;
    // What git cannot tell is asked about each time.
    if (!tree || !all) return { files: [], inside: [], keys: [] };
    const known = new Set(this.#agreed.get(folder));
    if (all.length) addWritten(folder, all, works, known);
    const files = all.filter(({ path, after }) => !known.has(keyOf(path, after)));
    const inside = insideSubmodules(folder).filter((path) => !known.has(insideKey(path)));
    if (!files.length && !inside.length) return undefined;
    return {
      tree,
      files: files.map(({ path }) => path),
      inside,
      keys: [...files.map(({ path, after }) => keyOf(path, after)), ...inside.map(insideKey)],
    };
  }

  /**
   * Remembers that these changes may stay as they are.
   *
   * @param folder - the folder they were found for
   * @param changes - the changes
   */
  agree(folder: string, { keys }: OpenChanges): void {
    this.#agreed.set(folder, new Set([...(this.#agreed.get(folder) ?? []), ...keys]));
  }
}
