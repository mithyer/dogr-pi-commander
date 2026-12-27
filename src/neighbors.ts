// What a commander sees of the commanders of other spaces: the files of their tasks, which lie next to its own. It only reads them, so it
// can neither direct their agents nor see a screen, a conversation or a report. This works without the backend, also across backends.

import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import { type AgentFacts, factsOfTask } from "./crew.ts";
import { overlap } from "./guard.ts";
import { runsOf } from "./review.ts";
import type { SpaceScope } from "./scope.ts";
import { TaskFolder, replaceFile, tasksPlace } from "./tasks.ts";

/** The file in which a commander writes down the name of its space, next to its tasks. */
const NAME_FILE = "space.json";

/** How long a task whose pi never came up still counts, in milliseconds: a commander that died while starting one leaves it behind. */
const COMING_UP = 5 * 60_000;

/** An open task of another commander. */
export interface Neighbor {
  /** Names the task among those of all spaces. */
  key: string;
  /** The name of its space, when its commander wrote it down. */
  space?: string;
  /** Its agent. */
  agent: AgentFacts;
  /** The files that its finished runs changed, from the top of the repository. */
  files: string[];
}

/** An open task of another commander in the repository of a folder. */
export interface Near extends Neighbor {
  /** Set when both can change the same files: it works in the same checkout, in a submodule of it, or in the project around it. */
  here: boolean;
}

/**
 * Writes down the name of a space, for the commanders of other spaces.
 *
 * @param env - the environment
 * @param key - the key of the space, see `SpaceScope.key`
 * @param name - its name
 */
// TEST:neighbors.test.ts[neighbors]
export function nameSpace(env: Env, key: string, name: string): void {
  const place = tasksPlace(env, key);
  mkdirSync(place, { recursive: true, mode: 0o700 });
  replaceFile(join(place, NAME_FILE), { name });
}

/**
 * Lists the tasks of every other space whose agent is still there.
 *
 * @param env - the environment
 * @param key - the key of the own space, which is left out
 * @returns the tasks. One that cannot be read is left out: a broken file of another space must not stop this one
 */
// TEST:neighbors.test.ts[neighbors]
export function neighbors(env: Env, key: string): Neighbor[] {
  const all = dirname(tasksPlace(env, key));
  if (!existsSync(all)) return [];
  const others = readdirSync(all, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== key);
  return others.flatMap(({ name: other }) => {
    const place = join(all, other);
    let space: string | undefined;
    try {
      space = JSON.parse(readFileSync(join(place, NAME_FILE), "utf8")).name;
    } catch {
      // An older commander wrote none.
    }
    return TaskFolder.all(place).flatMap((folder): Neighbor[] => {
      try {
        // Checked first: most tasks of the past end here without reading their logs.
        if (folder.seen().gone) return [];
        const notes = folder.notes();
        if (!notes.some((note) => note.kind === "started") && Date.now() - folder.task().since > COMING_UP) return [];
        const agent = factsOfTask(folder);
        if (agent.state === "gone") return [];
        const files = [...new Set(runsOf(notes, folder.orders()).flatMap((run) => run.files))];
        return [{ key: `${other}/${agent.task}`, ...(space ? { space } : {}), agent, files }];
      } catch {
        return [];
      }
    });
  });
}

/**
 * Finds the tasks of other commanders that have to do with a folder: they work in its checkout or in another one of its repository.
 * A checkout of another repository inside of the other one, which a submodule is, counts as the same, and so do folders without git that
 * contain one another. A worktree is a place of its own, wherever it lies.
 *
 * @param env - the environment
 * @param scope - the own space, through which git is asked
 * @param folder - the folder
 * @returns the tasks
 */
// TEST:neighbors.test.ts[around]
export async function around(env: Env, scope: SpaceScope, folder: string): Promise<Near[]> {
  const found = neighbors(env, scope.key);
  if (!found.length) return [];
  /** What git said about a folder, so that it is asked once for each. A folder that is gone is in no repository. */
  const asked = new Map<string, ReturnType<SpaceScope["repository"]>>();
  const repository = (of: string) => {
    if (!asked.has(of)) asked.set(of, scope.repository(of).catch(() => undefined));
    return asked.get(of)!;
  };
  const mine = await repository(folder);
  const near: Near[] = [];
  for (const other of found) {
    const theirs = await repository(other.agent.folder);
    const same = mine !== undefined && theirs !== undefined && mine.data === theirs.data;
    const here = same ? mine.top === theirs.top : overlap(mine?.top ?? folder, theirs?.top ?? other.agent.folder);
    if (here || same) near.push({ ...other, here });
  }
  return near;
}
