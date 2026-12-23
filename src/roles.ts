// The settings of the user: which models each role may use, in which order, and the limits. Plain code applies them, not the model.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Env } from "./backend.ts";

/** The roles, in the order of the work. */
export const ROLES = ["planner", "coder", "debugger"] as const;

/** What an agent is there for. */
export type Role = (typeof ROLES)[number];

/** Everybody whose models the user can set: the commander itself and the roles of its agents. */
export const SEATS = ["commander", ...ROLES] as const;

/** One of {@link SEATS}. */
export type Seat = (typeof SEATS)[number];

/** The thinking levels of pi. */
export const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** One model of a role. */
export interface Choice {
  /** The model, as `provider/id`. */
  model: string;
  /** The thinking level; without it pi uses its own default. */
  thinking?: string;
}

/** Limits that plain code holds, whatever the model decides. */
export interface Limits {
  /** How many agents may be open at once. */
  agents: number;
  /** How many reports may say `failed`, without a passed check in between, before the user has to be asked. */
  rounds: number;
  /** How long an agent may work on one instruction before the user is asked, in minutes. */
  minutes: number;
}

/** The settings. */
export interface Settings {
  /**
   * The models of each role, the preferred one first. An empty list means the model of the commander, and for the commander itself the
   * one pi uses anyway.
   */
  roles: Record<Seat, Choice[]>;
  /** The limits. */
  limits: Limits;
}

/** What counts when the user set nothing. */
const LIMITS: Limits = { agents: 3, rounds: 3, minutes: 30 };

/**
 * Tells whether a text can be the name of a model. It ends up as an argument of a program, so it must not look like an option.
 *
 * @param model - the text
 * @returns true for `provider/id`
 */
export function isModelName(model: unknown): model is string {
  return typeof model === "string" && /^[\w.][\w.-]*\/[\w.:@/+-]+$/.test(model);
}

/**
 * Tells where the settings are.
 *
 * @param env - the environment
 * @returns the path of the file, which may not exist
 */
// TEST:roles.test.ts[place]
export function settingsFile(env: Env): string {
  const config = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config");
  return env.DOGR_COMMANDER_CONFIG || join(config, "dogr-pi-commander", "settings.json");
}

/**
 * Reads the settings. They are read again for every start of an agent, so a change counts at once.
 *
 * @param file - the path
 * @returns the settings; what is missing is filled in
 * @throws Error that names the mistake. A mistake is never skipped silently: the user would pay for a model that was not wanted.
 */
// TEST:roles.test.ts[read]
export function readSettings(file: string): Settings {
  const settings: Settings = { roles: { commander: [], planner: [], coder: [], debugger: [] }, limits: { ...LIMITS } };
  if (!existsSync(file)) return settings;
  const wrong = (what: string) => new Error(`${file}: ${what}`);
  let found: any;
  try {
    found = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw wrong((error as Error).message);
  }
  for (const [role, choices] of Object.entries<any>(found?.roles ?? {})) {
    if (!SEATS.includes(role as Seat)) throw wrong(`there is no role "${role}", only ${SEATS.join(", ")}.`);
    if (!Array.isArray(choices)) throw wrong(`the models of "${role}" have to be a list.`);
    settings.roles[role as Seat] = choices.map(({ model, thinking } = {}) => {
      if (!isModelName(model)) throw wrong(`a model of "${role}" does not look like provider/id.`);
      if (thinking !== undefined && !LEVELS.includes(thinking)) throw wrong(`"thinking" of ${model} has to be one of ${LEVELS.join(", ")}.`);
      return { model, ...(thinking ? { thinking } : {}) };
    });
  }
  for (const [name, value] of Object.entries<any>(found?.limits ?? {})) {
    if (!(name in LIMITS)) throw wrong(`there is no limit "${name}", only ${Object.keys(LIMITS).join(", ")}.`);
    if (!Number.isInteger(value) || value < 1) throw wrong(`the limit "${name}" has to be a whole number from 1.`);
    settings.limits[name as keyof Limits] = value;
  }
  return settings;
}

/**
 * Writes the models of one role, or of the commander, and leaves the rest of the file as it is.
 *
 * @param file - the path
 * @param role - the role
 * @param choices - its models, the preferred one first
 */
// TEST:roles.test.ts[write]
export function writeRole(file: string, role: Seat, choices: Choice[]): void {
  // Reading checks the file first: a file with a mistake is not overwritten.
  readSettings(file);
  const found = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  mkdirSync(dirname(file), { recursive: true });
  const text = JSON.stringify({ ...found, roles: { ...found.roles, [role]: choices } }, null, 2);
  writeFileSync(`${file}.new`, `${text}\n`);
  renameSync(`${file}.new`, file);
}

/**
 * Puts the models of a role into the order in which a task tries them.
 *
 * @param choices - the models of the role
 * @param author - the model whose work is checked, if any: another one is better at finding its mistakes, so it goes last
 * @returns the models, the first one to be used first
 */
// TEST:roles.test.ts[order]
export function orderFor(choices: Choice[], author?: string): Choice[] {
  return [...choices.filter((choice) => choice.model !== author), ...choices.filter((choice) => choice.model === author)];
}

/**
 * Writes the settings for the commander's model.
 *
 * @param settings - the settings
 * @param own - the model of the commander
 * @returns the text
 */
export function settingsText({ roles, limits }: Settings, own: string): string {
  const list = (role: Role) =>
    roles[role].map(({ model, thinking }) => (thinking ? `${model} (${thinking})` : model)).join(", then ") || `${own} (yours; none is set)`;
  return [
    "Models the user set, the first one is used, the next ones when it fails:",
    ...ROLES.map((role) => `${role}: ${list(role)}`),
    `Limits: ${limits.agents} agents at once, ${limits.rounds} failed reports in a row, ${limits.minutes} minutes per instruction.`,
  ].join("\n");
}
