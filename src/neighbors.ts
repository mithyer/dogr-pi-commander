// What a commander sees of the commanders of other spaces: the files of their tasks, which lie next to its own. It only reads them, so it
// can neither direct their agents nor see a screen, a conversation or a report. This works without the backend, also across backends and with
// other state folders.

import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import { type AgentFacts, factsOfTask } from "./crew.ts";
import { overlap } from "./guard.ts";
import { claimRuns, spaceName, spacePlaces } from "./locks.ts";
import { runsOf } from "./review.ts";
import type { SpaceScope } from "./scope.ts";
import { TaskFolder, replaceFile, tasksPlace } from "./tasks.ts";

/** The file in which a commander writes down the name of its space, next to its tasks. */
const NAME_FILE = "space.json";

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
  const own = tasksPlace(env, key);
  const places = spacePlaces(env, own);
  /** The own state folder, in the form in which the places are listed: it comes first. */
  const state = existsSync(dirname(own)) ? realpathSync(dirname(own)) : dirname(own);
  return places.flatMap((place) => {
    const here = dirname(place) === state;
    if (here && basename(place) === key) return [];
    const space = spaceName(place);
    // The same backend can be used with two state folders, so there the key of the space alone would not do.
    const other = here ? basename(place) : place;
    return TaskFolder.all(place).flatMap((folder): Neighbor[] => {
      try {
        // Checked first: most tasks of the past end here without reading their logs. One that is being opened again still counts as gone there.
        if (folder.seen().gone && !claimRuns(folder.task())) return [];
        const notes = folder.notes();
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
