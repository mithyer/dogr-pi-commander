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
  // Some providers have names that move to the newest version, written with `~`.
  return typeof model === "string" && /^[\w.][\w.-]*\/[\w.:@/+~-]+$/.test(model);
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
  return checked(contentOf(file), file);
}

/** The content of the file, not checked yet; an empty object when there is no file. */
function contentOf(file: string): any {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`);
  }
}

/** Tells whether a value is an object with keys, not a list or nothing. */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Checks a content and fills in what is missing. A mistake is reported with `place` in front. */
function checked(found: unknown, place: string): Settings {
  const settings: Settings = { roles: { commander: [], planner: [], coder: [], debugger: [] }, limits: { ...LIMITS } };
  const wrong = (what: string) => new Error(`${place}: ${what}`);
  // A text or a list would otherwise be spread key by key into the file.
  if (!isRecord(found)) throw wrong("the settings have to be an object.");
  const roles = found.roles ?? {};
  const limits = found.limits ?? {};
  if (!isRecord(roles)) throw wrong('"roles" has to be an object.');
  if (!isRecord(limits)) throw wrong('"limits" has to be an object.');
  for (const [role, choices] of Object.entries(roles)) {
    if (!SEATS.includes(role as Seat)) throw wrong(`there is no role "${role}", only ${SEATS.join(", ")}.`);
    if (!Array.isArray(choices)) throw wrong(`the models of "${role}" have to be a list.`);
    settings.roles[role as Seat] = choices.map((choice) => {
      const { model, thinking } = isRecord(choice) ? choice : ({} as Record<string, unknown>);
      if (!isModelName(model)) throw wrong(`a model of "${role}" does not look like provider/id.`);
      if (thinking !== undefined && !(LEVELS as readonly unknown[]).includes(thinking)) {
        throw wrong(`"thinking" of ${model} has to be one of ${LEVELS.join(", ")}.`);
      }
      return { model, ...(thinking ? { thinking: thinking as string } : {}) };
    });
  }
  for (const [name, value] of Object.entries<any>(limits)) {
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
  writeSettings(file, { roles: { [role]: choices } });
}

/**
 * Writes some of the settings and leaves the rest of the file as it is.
 *
 * @param file - the path
 * @param change - the roles and limits to replace, in the form of the file
 * @returns the settings that count from now on
 * @throws Error when the change or the file has a mistake; nothing is written then
 */
// TEST:settings.test.ts[set, refused]
export function writeSettings(file: string, change: any): Settings {
  // Reading checks the file first: a file with a mistake is not overwritten.
  readSettings(file);
  checked(change, "the change");
  // A file may hold parts a newer version wrote; a change may not, a misspelled "role" would look saved and do nothing.
  const unknown = Object.keys(change).find((key) => key !== "roles" && key !== "limits");
  if (unknown !== undefined) throw new Error(`the change: there is no "${unknown}", only "roles" and "limits".`);
  const found = contentOf(file);
  const next = { ...found, roles: { ...found.roles, ...change.roles }, limits: { ...found.limits, ...change.limits } };
  mkdirSync(dirname(file), { recursive: true });
  // A name of its own: the commander and Dogr Desktop may write at the same time.
  const draft = `${file}.${process.pid}.new`;
  writeFileSync(draft, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(draft, file);
  return readSettings(file);
}

/**
 * Reads the models out of the table that `pi --list-models` prints.
 *
 * @param table - the output
 * @returns the models as `provider/id`, sorted
 */
// TEST:settings.test.ts[models]
export function listedModels(table: string): string[] {
  const rows = table.split("\n").map((line) => line.trim().split(/\s+/));
  const head = rows.findIndex(([first, second]) => first === "provider" && second === "model");
  // Without the head this is a message and not the table.
  if (head < 0) return [];
  return rows.slice(head + 1).map(([provider, id]) => `${provider}/${id}`).filter(isModelName).sort();
}

/**
 * Puts the models of a role into the order in which a task tries them.
 *
 * @param choices - the models of the role
 * @param authors - the models whose work is judged, if any: another one is better at finding their mistakes, so they go last, and
 *   the first one named goes very last
 * @returns the models, the first one to be used first
 */
// TEST:roles.test.ts[order]
export function orderFor(choices: Choice[], ...authors: (string | undefined)[]): Choice[] {
  /** How late a model comes: 0 for one that did none of the work. */
  const late = ({ model }: Choice) => (authors.includes(model) ? authors.length - authors.indexOf(model) : 0);
  return [...choices].sort((a, b) => late(a) - late(b));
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
