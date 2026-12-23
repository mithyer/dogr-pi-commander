// The only module that builds `dgrs` calls. `dgrs` knows nothing about spaces and would act on the whole backend, so everything
// the commander sees or does goes through a SpaceScope, which is bound to one space.

import { type Env, type RunDgrs, dgrsRunner, findDgrs, locate } from "./backend.ts";
import type { ClaimDoc } from "./claim.ts";
import { type Home, type PaneFacts, type World, factsOf, findHome, hasTerminal } from "./world.ts";

/** One space, as its commander may use it. */
export class SpaceScope {
  /** The space. */
  readonly home: Home;
  /** The id of the commander's own terminal. */
  readonly terminal: string;
  /** Runs `dgrs`. Private, so that nothing can go around the checks of this class. */
  readonly #run: RunDgrs;

  /**
   * @param run - runs `dgrs shell` commands
   * @param home - the space
   * @param terminal - the id of the commander's own terminal
   */
  constructor(run: RunDgrs, home: Home, terminal: string) {
    // The id becomes part of a document name. Dogr makes ids of this form; anything else is refused instead of escaped.
    if (!/^[A-Za-z0-9._-]+$/.test(home.space)) throw new Error("The id of this space has characters that are not supported.");
    this.#run = run;
    this.home = home;
    this.terminal = terminal;
  }

  /**
   * Lists the panes of the space.
   *
   * @returns the name of the space and its panes
   */
  // TEST:scope.test.ts[status]
  async status(): Promise<{ name: string; panes: PaneFacts[] }> {
    return factsOf(await this.#world(), this.home, this.terminal);
  }

  /**
   * Tells whether a terminal still exists. Used only to find out whether the holder of an old claim is gone.
   *
   * @param terminal - the id of the terminal
   * @returns true when it is there
   */
  async terminalExists(terminal: string): Promise<boolean> {
    return hasTerminal(await this.#world(), terminal);
  }

  /**
   * The document with the claim of this space. It is the only document the commander writes.
   *
   * @returns the document
   */
  // TEST:scope.test.ts[claimDoc]
  claimDoc(): ClaimDoc {
    const name = `dogr-pi-commander.${this.home.space}`;
    return {
      get: async () => ((await this.#run(["doc", "get", name])) as any).result,
      set: async (version, value) => {
        await this.#run(["doc", "set", name, "--version", String(version), "--value", JSON.stringify(value)]);
      },
    };
  }

  /** Reads the picture of the backend. */
  async #world(): Promise<World> {
    return (await this.#run(["world"])) as World;
  }
}

/**
 * Opens the space that this process's terminal is in.
 *
 * @param env - the environment of the process
 * @param known - the space, when it was found out before; a commander stays with its space even when its pane is moved
 * @returns the space
 */
// TEST:scope.test.ts[openScope]
export async function openScope(env: Env, known?: Home): Promise<SpaceScope> {
  const location = locate(env);
  const run = dgrsRunner(findDgrs(env), location, env);
  const home = known ?? findHome((await run(["world"])) as World, location.terminal);
  return new SpaceScope(run, home, location.terminal);
}
