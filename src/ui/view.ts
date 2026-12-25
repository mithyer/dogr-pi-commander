// How the user arranged the window. It is no setting: it lies with the state of the program, and losing it costs nothing.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Keeps which part of the window the conversation has. */
export interface ShareStore {
  /** Gives the part, between 0 and 1, or nothing when the user never moved the line. */
  read(): number | undefined;
  /** Keeps the part; without one the window goes back to its own. */
  write(share: number | undefined): void;
}

/**
 * Makes the store. All commanders of a computer share it, because the user has one taste and many spaces.
 *
 * @param env - the environment
 * @returns the store. It never fails: a line that is back at its old place is no reason to disturb the user.
 */
// TEST:view.test.ts
export function shareStore(env: NodeJS.ProcessEnv): ShareStore {
  const state = env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state");
  const file = join(state, "dogr-pi-commander", "window.json");
  return {
    read: () => {
      try {
        const { share } = JSON.parse(readFileSync(file, "utf8"));
        return typeof share === "number" && share > 0 && share < 1 ? share : undefined;
      } catch {
        return undefined;
      }
    },
    write: (share) => {
      try {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, `${JSON.stringify({ share })}\n`);
      } catch {
        // It holds for this window at least.
      }
    },
  };
}
