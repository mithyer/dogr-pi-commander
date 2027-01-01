// What the start command hands to pi, and what the extension reads back.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Bridge } from "./antigravity.ts";
import type { Env } from "./backend.ts";
import { agentTools } from "./guard.ts";
import type { Choice, Role } from "./roles.ts";
import { TASK_VAR } from "./tasks.ts";
import { isNewer } from "./version.ts";
import type { Home } from "./world.ts";

/** The oldest pi the extensions were tested with. */
export const OLDEST_PI = "1.11.0";

/** The newest pi the extensions were tested with. tools/release.ts says when a newer one passed, so that it can be raised. */
export const NEWEST_PI = "1.12.0";

/** The file in the tasks of a space with the untested version of pi that the user was told about. */
const TOLD_PI = "untested-pi";

/** The variables through which the start command tells the extension what it claimed. */
const VARS = {
  machine: "DOGR_COMMANDER_MACHINE",
  space: "DOGR_COMMANDER_SPACE",
  token: "DOGR_COMMANDER_TOKEN",
} as const;

/** Set for a commander that took the place of an older version a moment ago: it goes on with what happened in between. */
export const RENEWED_VAR = "DOGR_COMMANDER_RENEWED";

/** Set for a commander whose pi ended unexpectedly a moment ago: what was under way there was cut off. */
export const CRASHED_VAR = "DOGR_COMMANDER_CRASHED";

/** The command of our extension that stops the commander and all of its agents. Only the window sends it. */
export const STOP_ALL = "dgrm-stop-all";

/** The command of our extension that brings back the closed agent whose id stands behind it. Only the window sends it. */
export const BRING_BACK = "dgrm-bring-back";

/** Stands behind the command that stops everything when only the run of the commander is stopped and what the user agreed to is taken back. */
export const STOP_RUN = "run";

/** The options of pi that a person may add, and whether a value follows. */
const ALLOWED = new Map([
  ["--provider", true],
  ["--model", true],
  ["--thinking", true],
  ["--session", true],
  ["--continue", false],
]);

/**
 * Names the extensions of a pi. The one for the models of Antigravity comes first, because pi starts them one after the other: its gate
 * stands before ours sends the first message, which it would refuse otherwise. Ours comes last and so has the last word on every call
 * of a tool, also when a plugin changed the call.
 *
 * @param own - the path of our extension
 * @param bridge - the extension for the models of Antigravity, if it comes along
 * @param plugins - the folders of the plugins that the user switched on
 * @returns the arguments
 */
// TEST:antigravity.test.ts[start], plugins.test.ts[start]
function extensionArguments(own: string, bridge?: Bridge, plugins: string[] = []): string[] {
  return [...(bridge ? [bridge.extension] : []), ...plugins, own].flatMap((path) => ["-e", path]);
}

/**
 * Builds the arguments of pi. The fixed ones take every tool away that could write and keep the project's own files and the user's
 * added prompts out of the commander; other options are refused, because one like `--extension` or `--tools` would bring a tool back.
 * The conversations go into a folder of their own, so that the person's pi never goes on with one of them.
 * `--resume` is refused too: its list is a screen of pi, which the window of the commander cannot show.
 *
 * @param extension - the path of the commander extension
 * @param prompt - the path of the system prompt
 * @param sessions - the folder of the commander's conversations
 * @param extra - the options the person added
 * @param bridge - the extension for the models of Antigravity, when the user switched them on
 * @param plugins - the folders of the plugins that the user switched on for the commander
 * @returns the arguments
 * @throws Error for an option that is not allowed
 */
// TEST:launch.test.ts[piArguments]
export function piArguments(
  extension: string,
  prompt: string,
  sessions: string,
  extra: string[],
  bridge?: Bridge,
  plugins?: string[],
): string[] {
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
  // A text to add, even an empty one, stops pi from looking for APPEND_SYSTEM.md, which a repository could bring.
  const alone = ["--system-prompt", prompt, "--append-system-prompt", bridge?.prompt ?? ""];
  const without = ["-ne", "-ns", "-nbt", "--no-mcp", "--no-approve", "--no-prompt-templates"];
  return [...without, ...extensionArguments(extension, bridge, plugins), ...alone, "--session-dir", sessions, ...extra];
}

/**
 * Adds the preferred model of the commander, unless the person named one or goes on with a session, which has its own.
 *
 * @param extra - the options the person added
 * @param choice - the preferred model, if one is set
 * @returns the options for pi
 */
// TEST:launch.test.ts[withPreferred]
export function withPreferred(extra: string[], choice?: Choice): string[] {
  const decided = ["--provider", "--model", "--session", "--continue"].some((option) => extra.includes(option));
  if (!choice || decided) return extra;
  const thinking = choice.thinking && !extra.includes("--thinking") ? ["--thinking", choice.thinking] : [];
  return [...extra, "--model", choice.model, ...thinking];
}

/** What {@link agentCommand} needs to know. */
export interface AgentStart {
  /** The program pi, a path or a name. */
  pi: string;
  /** The path of the worker extension. */
  extension: string;
  /** The paths of the texts that are added to the system prompt. */
  prompts: string[];
  /** The role; it decides about the tools. */
  role: Role;
  /** Set when the agent may not edit files. */
  readOnly?: boolean;
  /** The folder of the task. */
  task: string;
  /** The model to begin with. */
  choice: Choice;
  /** The extension for the models of Antigravity, when one of the task's models needs it. */
  bridge?: Bridge;
  /** The folders of the plugins that the user switched on for the agents. */
  plugins?: string[];
  /** The file of the conversation to go on with, for an agent that is opened again. */
  session?: string;
}

/**
 * Builds the command that runs the pi of an agent in a new terminal.
 *
 * A new terminal gets the environment of the backend, not the one of this shell. What pi needs to be found and to find its logins is
 * therefore handed on. Only paths: other users of the computer can read the arguments of a program.
 *
 * @param start - what to run
 * @param env - the environment of the commander
 * @returns the program and its arguments
 */
// TEST:launch.test.ts[agentCommand]
export function agentCommand(start: AgentStart, env: Env): string[] {
  const { plugins = [] } = start;
  const handed = ["PATH", "PI_CODING_AGENT_DIR"].flatMap((name) => (env[name] ? [`${name}=${env[name]}`] : []));
  return [
    "/usr/bin/env",
    // Without the token pi does not ask the terminal to bring it back after a restart. It would come back without the extension of the
    // commander, and so without its refusals; an agent is not to come back by itself.
    ...["-u", "OSC7577_TOKEN"],
    ...handed,
    ...Object.entries(start.bridge?.env ?? {}).map(([name, value]) => `${name}=${value}`),
    `${TASK_VAR}=${start.task}`,
    start.pi,
    // The project's own extensions and settings stay out, so that no question about trust stops the start.
    ...["-ne", "-ns", "--no-mcp", "--no-approve", ...extensionArguments(start.extension, start.bridge, plugins)],
    // Only a plugin itself knows what its tools are called, so with one there is no list. The worker extension then switches off those of
    // pi that the role does not have.
    ...(plugins.length ? [] : ["--tools", [...agentTools(start.role, start.readOnly), ...(start.bridge?.tools ?? [])].join(",")]),
    ...[...start.prompts, ...(start.bridge ? [start.bridge.prompt] : [])].flatMap((prompt) => ["--append-system-prompt", prompt]),
    ...["--model", start.choice.model, ...(start.choice.thinking ? ["--thinking", start.choice.thinking] : [])],
    ...(start.session ? ["--session", start.session] : []),
  ];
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
 * Finds out whether the user has to be told that nobody tested dgrm with their pi. Each version is told once in a space, see
 * {@link toldUntested}.
 *
 * @param version - what `pi --version` printed
 * @param tasks - the folder with the tasks of the space, where it is kept what was told
 * @returns the version, or undefined when it was tested or told already
 */
// TEST:launch.test.ts[untestedPi], renew.test.ts[untested]
export function untestedPi(version: string, tasks: string): string | undefined {
  const have = version.match(/\d+\.\d+\.\d+/)?.[0];
  if (!have || !isNewer(have, NEWEST_PI)) return undefined;
  try {
    if (readFileSync(join(tasks, TOLD_PI), "utf8") === have) return undefined;
  } catch {
    // Nothing was told yet.
  }
  return have;
}

/**
 * Keeps that the user was told about an untested pi. Only for a start that worked: otherwise the window was gone before anybody read it.
 *
 * @param version - the version that {@link untestedPi} gave
 * @param tasks - the folder with the tasks of the space
 */
// TEST:launch.test.ts[untestedPi]
export function toldUntested(version: string, tasks: string): void {
  try {
    mkdirSync(tasks, { recursive: true, mode: 0o700 });
    writeFileSync(join(tasks, TOLD_PI), version);
  } catch {
    // Then it is said again the next time.
  }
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
