// Which changes in a checkout are not committed and not accounted for. Before an agent writes there the user is asked about them, because
// they could end up in a commit of the agent. What the user agreed to leave, and what an agent of this commander wrote itself, is
// accounted for as long as the file stays as it is.

import { realpathSync } from "node:fs";
import { relative } from "node:path";
import { type Work, sharesThread } from "./review.ts";
import { type Difference, differences, headTree, insideOf, insideSubmodules, snapshot, topOf } from "./snapshot.ts";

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
 * @param thread - the thread of the new work, if any: what was done for another one does not count
 */
function addWritten(folder: string, open: Difference[], works: Work[], known: Set<string>, thread?: string): void {
  const committed = new Map(open.map(({ path, before }) => [path, before]));
  const runs = works
    .flatMap(({ task, runs }) => runs.map((run) => ({ ...run, start: task.startCommit })))
    // git is only asked about runs that matter.
    .filter((run) => sharesThread(run, thread) && run.files.some((file) => committed.has(file)))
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

/**
 * Tells whether only agents brought a submodule from the commit that the project records to the one that is checked out. Each run has to
 * begin with what the one before it left, or with the recorded commit: otherwise the commits hold something of somebody else as well.
 *
 * @param folder - a folder in the checkout that holds the submodule
 * @param change - the submodule, as it differs there
 * @param works - the agents that worked in submodules
 * @returns false as well when git cannot tell
 */
function movedByAgents(folder: string, change: Difference, works: Work[]): boolean {
  if (!works.length) return false;
  const inside = insideOf(folder, change);
  if (!inside) return false;
  const runs = works
    .filter(({ task }) => {
      try {
        return realpathSync(task.folder) === inside.folder;
      } catch {
        return false;
      }
    })
    .flatMap(({ runs }) => runs)
    .sort((a, b) => a.from - b.from);
  const known = new Set([inside.before]);
  /** What the agents left, each time only from something that is known. */
  const left = new Set<string>();
  for (const { before, after, files } of runs) {
    if (!before || !after || !files.length || !known.has(before)) continue;
    known.add(after);
    left.add(after);
  }
  return left.has(inside.after);
}

/**
 * Finds the submodule of a checkout that a folder lies in.
 *
 * @param folder - a folder in the checkout
 * @param inner - the other folder
 * @param paths - the submodules, from the top of the repository
 * @returns the one that holds it, or nothing when none does or git cannot tell
 */
function submoduleOf(folder: string, inner: string, paths: string[]): string | undefined {
  try {
    const way = relative(topOf(folder), realpathSync(inner));
    return paths.find((path) => way === path || way.startsWith(`${path}/`));
  } catch {
    return undefined;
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
   * @param works - the agents that worked there and in the submodules in it
   * @param thread - the thread of the new work, if any. What agents wrote for another thread is asked about then; what they committed in
   *   a submodule is not, or it would be in each folder around one
   * @returns the changes, or undefined when there is nothing to ask about
   */
  open(folder: string, works: Work[], thread?: string): OpenChanges | undefined {
    const seen = snapshot(folder);
    if (!seen) return undefined;
    const { tree } = seen;
    const head = tree && headTree(folder);
    const all = tree && head ? differences(folder, head, tree) : undefined;
    // What git cannot tell is asked about each time.
    if (!tree || !all) return { files: [], inside: [], keys: [] };
    const known = new Set(this.#agreed.get(folder));
    if (all.length) addWritten(folder, all, works.filter(({ task }) => task.folder === folder), known, thread);
    // The commits of agents in a submodule show here as another commit of it, which none of them recorded.
    const elsewhere = works.filter(({ task }) => task.folder !== folder);
    for (const each of all) if (movedByAgents(folder, each, elsewhere)) known.add(keyOf(each.path, each.after));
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
   * Finds the changes that agents left for other threads, before an agent that is there already goes on. What the user changed is left
   * out: that is asked about when an agent starts, and not again at each instruction.
   *
   * @param folder - a folder in the checkout
   * @param works - the agents that worked there and in the submodules in it
   * @param thread - the thread of the instruction, if any
   * @returns the changes nobody accounted for, or undefined when there is nothing to ask about. Of the changes inside of a submodule only
   *   those of agents that worked in it are known: nothing tells what one that worked in the project around it changed there
   */
  // TEST:uncommitted.test.ts[others], extension.test.ts[threads: a correction]
  openOfOthers(folder: string, works: Work[], thread?: string): OpenChanges | undefined {
    const own = this.#filesOfOthers(folder, works, thread);
    // What git cannot tell is asked about each time.
    if (own && !own.tree) return own;
    const known = this.#agreed.get(folder);
    const below = [...new Set(works.map(({ task }) => task.folder))].filter((each) => each !== folder && this.#filesOfOthers(each, works, thread));
    const paths = below.length ? insideSubmodules(folder).filter((path) => !known?.has(insideKey(path))) : [];
    const inside = [...new Set(below.flatMap((each) => submoduleOf(folder, each, paths) ?? []))];
    if (!inside.length) return own;
    const tree = own?.tree ?? snapshot(folder)?.tree;
    return { ...(tree ? { tree } : {}), files: own?.files ?? [], inside, keys: [...(own?.keys ?? []), ...inside.map(insideKey)] };
  }

  /** Finds the same among the files of one checkout, without what is inside of its submodules. */
  #filesOfOthers(folder: string, works: Work[], thread?: string): OpenChanges | undefined {
    const runs = works
      .filter(({ task }) => task.folder === folder)
      .flatMap(({ runs }) => runs)
      .sort((a, b) => a.from - b.from);
    // With one thread git is not even asked.
    if (!runs.some((run) => !sharesThread(run, thread) && (!run.after || run.files.length > 0))) return undefined;
    const open = this.open(folder, works, thread);
    if (!open?.tree) return open;
    const { tree, files, keys } = open;
    const head = headTree(folder);
    const committed = new Map((head ? (differences(folder, head, tree) ?? []) : []).map(({ path, before }) => [path, before]));
    /** The contents that hold something of another thread, also when an agent of this one changed them further. */
    const mixed = new Set<string>();
    /** The files that another thread changed and that were not committed since: whatever is in them now was built on that. */
    const begun = new Set<string>();
    for (const [index, run] of runs.entries()) {
      const other = !sharesThread(run, thread);
      // What an agent left that died in its run shows in what the next one found.
      const next = other ? (runs.slice(index + 1).find(({ before }) => before)?.before ?? tree) : undefined;
      const after = run.after ?? next;
      if (!run.before || !after || (run.after && !run.files.some((file) => committed.has(file)))) continue;
      for (const { path, before: old, after: now } of differences(folder, run.before, after) ?? []) {
        if (other || mixed.has(keyOf(path, old))) mixed.add(keyOf(path, now));
        if (other && old === committed.get(path)) begun.add(path);
      }
      // The user may have changed a file before the run and after it, so that neither content tells. It still holds what the run did as long
      // as nobody committed the file since. Without the commit of the run only the line above can tell.
      const since = other && run.commit && head ? differences(folder, run.commit, head) : undefined;
      if (since) {
        const moved = new Set(since.map(({ path }) => path));
        for (const { path, after: now } of differences(folder, run.before, after) ?? []) {
          if (!moved.has(path) && now !== committed.get(path)) begun.add(path);
        }
      }
    }
    // The keys begin with those of the files, in the same order.
    const found = files.map((path, index) => ({ path, key: keys[index]! })).filter(({ path, key }) => begun.has(path) || mixed.has(key));
    if (!found.length) return undefined;
    return { tree, files: found.map(({ path }) => path), inside: [], keys: found.map(({ key }) => key) };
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
