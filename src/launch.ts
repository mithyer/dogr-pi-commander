// What the start command hands to pi, and what the extension reads back.

import type { Env } from "./backend.ts";
import type { Home } from "./world.ts";

/** The oldest pi the extensions were tested with. */
export const OLDEST_PI = "1.11.0";

/** The variables through which the start command tells the extension what it claimed. */
const VARS = {
  machine: "DOGR_COMMANDER_MACHINE",
  space: "DOGR_COMMANDER_SPACE",
  token: "DOGR_COMMANDER_TOKEN",
} as const;

/** The options of pi that a person may add, and whether a value follows. */
const ALLOWED = new Map([
  ["--provider", true],
  ["--model", true],
  ["--thinking", true],
  ["--session", true],
  ["--continue", false],
  ["--resume", false],
]);

/**
 * Builds the arguments of pi. The fixed ones take every tool away that could write; other options are refused, because one like
 * `--extension` or `--tools` would bring such a tool back.
 *
 * @param extension - the path of the commander extension
 * @param prompt - the path of the system prompt
 * @param extra - the options the person added
 * @returns the arguments
 * @throws Error for an option that is not allowed
 */
// TEST:launch.test.ts[piArguments]
export function piArguments(extension: string, prompt: string, extra: string[]): string[] {
  for (let i = 0; i < extra.length; i++) {
    const option = extra[i]!;
    const takesValue = ALLOWED.get(option);
    if (takesValue === undefined) {
      throw new Error(`${option} is not allowed here. Allowed: ${[...ALLOWED.keys()].join(" ")}`);
    }
    if (takesValue) {
      const value = extra[++i];
      if (!value || value.startsWith("-")) throw new Error(`${option} needs a value.`);
    }
  }
  return ["-ne", "-ns", "-nbt", "-e", extension, "--system-prompt", prompt, ...extra];
}

/**
 * Tells whether a version of pi is new enough.
 *
 * @param version - what `pi --version` printed
 * @returns true for {@link OLDEST_PI} and anything newer
 */
// TEST:launch.test.ts[isSupportedPi]
export function isSupportedPi(version: string): boolean {
  const read = (text: string) => text.match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);
  const have = read(version);
  const need = read(OLDEST_PI)!;
  if (!have) return false;
  for (let i = 0; i < need.length; i++) {
    if (have[i] !== need[i]) return have[i]! > need[i]!;
  }
  return true;
}

/**
 * Writes the claim into variables for pi.
 *
 * @param home - the claimed space
 * @param token - the token of the claim
 * @returns the variables
 */
export function handOver(home: Home, token: string): Env {
  return { [VARS.machine]: home.machine, [VARS.space]: home.space, [VARS.token]: token };
}

/**
 * Reads what {@link handOver} wrote.
 *
 * @param env - the environment of pi
 * @returns the space and the token
 * @throws Error when pi was not started by the start command
 */
// TEST:launch.test.ts[takeOver]
export function takeOver(env: Env): { home: Home; token: string } {
  const [machine, space, token] = [env[VARS.machine], env[VARS.space], env[VARS.token]];
  if (!machine || !space || !token) throw new Error("Start the commander with the command dgrm.");
  return { home: { machine, space }, token };
}
