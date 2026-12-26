// The settings of the user: which models each role may use, in which order, and the limits. Plain code applies them, not the model.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import type { Wait } from "./unattended.ts";
import { type Allowed, isCommand, isFolder, isGrant, isToolName } from "./grants.ts";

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

/** A model the user keeps under a name, to give it to roles. */
export interface Template extends Choice {
  /** Names it in the roles. It never changes, so a new name breaks nothing. */
  id: string;
  /** The name the user gave it; without one it is called after its model and level. */
  name?: string;
}

/**
 * The places for a model of a role, each in the order in which it is tried. Only the debugger has the second pair: its B, which judges
 * what its A changed.
 */
export const SLOTS = ["main", "backup", "main2", "backup2"] as const;
/** One of {@link SLOTS}. */
export type Slot = (typeof SLOTS)[number];
/** The longest name of a template. */
const NAME_LENGTH = 60;

/**
 * Tells which places a role has.
 *
 * @param seat - the role, or the commander
 * @returns its slots, in order
 */
export function slotsOf(seat: Seat): readonly Slot[] {
  return seat === "debugger" ? SLOTS : SLOTS.slice(0, 2);
}

/** Limits that plain code holds, whatever the model decides. */
export interface Limits {
  /** How many agents may be open at once. */
  agents: number;
  /** How many reports may say `failed`, without a passed check in between, before the user has to be asked. */
  rounds: number;
  /** How long an agent may work on one instruction before the user is told, in minutes. It is not stopped. */
  minutes: number;
}

/** The questions that the window can answer when the user does not: those of the program, and the form of the commander. */
export const WAITING = ["confirmations", "form"] as const;
/** One of {@link WAITING}. */
export type Waiting = (typeof WAITING)[number];

/** Who can have a plugin of the user's pi: the commander itself, or every agent it starts. */
export const PLUGIN_USERS = ["commander", "agents"] as const;
/** One of {@link PLUGIN_USERS}. */
export type PluginUser = (typeof PLUGIN_USERS)[number];

/** The settings. */
export interface Settings {
  /** The templates of the user. */
  templates: Template[];
  /** The ids of the templates in the places of each role, as the file has them. */
  slots: Record<Seat, Partial<Record<Slot, string>>>;
  /**
   * The models of each role, the preferred one first: its main and its backup, of the debugger those of A. An empty list means the
   * model of the commander, and for the commander itself the one pi uses anyway.
   */
  roles: Record<Seat, Choice[]>;
  /** The models of the debugger's B: its main and its backup. */
  second: Choice[];
  /** The limits. */
  limits: Limits;
  /** Which questions are answered when the user does not do it, and after how long. The file has it apart from the limits: an older version
   * that runs beside this one refuses a limit it does not know. */
  unattended: Record<Waiting, Wait>;
  /** Whether the user switched the models of Antigravity on, which a pi extension brings (see antigravity.ts). */
  antigravity: boolean;
  /** For whom the user switched which plugins on, by the name pi's settings have for them (see plugins.ts). What is missing is off. */
  plugins: Record<string, Partial<Record<PluginUser, boolean>>>;
  /**
   * What the commander may do without asking the user, because the user allowed it for good. The file has a key of its own for each kind,
   * since an older version that runs beside this one refuses what it does not know below `allowed`.
   */
  allowed: Allowed;
}

/** What counts when the user set nothing. */
const LIMITS: Limits = { agents: 3, rounds: 3, minutes: 30 };

/** What counts when the user set nothing: every question waits. The times are where the settings begin once one is switched on. */
const UNATTENDED: Settings["unattended"] = { confirmations: { on: false, seconds: 60 }, form: { on: false, seconds: 300 } };

/** The longest time a question can wait before it is answered, in seconds: a day. */
const LONGEST_WAIT = 24 * 60 * 60;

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
  const slots: Settings["slots"] = { commander: {}, planner: {}, coder: {}, debugger: {} };
  const roles: Settings["roles"] = { commander: [], planner: [], coder: [], debugger: [] };
  const settings: Settings = { templates: [], slots, roles, second: [], limits: { ...LIMITS }, unattended: { ...UNATTENDED }, antigravity: false, plugins: {}, allowed: { tools: {}, commands: [], folders: [] } };
  const wrong = (what: string) => new Error(`${place}: ${what}`);
  // A text or a list would otherwise be spread key by key into the file.
  if (!isRecord(found)) throw wrong("the settings have to be an object.");
  const templates = found.templates ?? [];
  const seats = found.roles ?? {};
  const limits = found.limits ?? {};
  if (!Array.isArray(templates)) throw wrong('"templates" has to be a list.');
  if (!isRecord(seats)) throw wrong('"roles" has to be an object.');
  if (!isRecord(limits)) throw wrong('"limits" has to be an object.');
  if (![undefined, true, false].includes(found.antigravity as any)) throw wrong('"antigravity" has to be true or false.');
  settings.antigravity = found.antigravity === true;
  const plugins = found.plugins ?? {};
  if (!isRecord(plugins)) throw wrong('"plugins" has to be an object.');
  for (const [id, use] of Object.entries(plugins)) {
    const fits = isRecord(use) && Object.entries(use).every(([who, on]) => PLUGIN_USERS.includes(who as PluginUser) && typeof on === "boolean");
    if (!fits) throw wrong(`the plugin "${id}" has to have ${PLUGIN_USERS.join(" or ")} with true or false.`);
    settings.plugins[id] = use as Settings["plugins"][string];
  }
  const allowed = found.allowed ?? {};
  if (!isRecord(allowed)) throw wrong('"allowed" has to be an object.');
  for (const [id, tools] of Object.entries(allowed)) {
    if (!Array.isArray(tools) || !tools.every(isToolName)) throw wrong(`what is allowed of the plugin "${id}" has to be a list of tools.`);
    settings.allowed.tools[id] = tools;
  }
  const { allowedCommands: commands = [], allowedFolders: folders = [] } = found;
  if (!Array.isArray(commands) || !commands.every(isCommand)) throw wrong('"allowedCommands" has to be a list of commands.');
  if (!Array.isArray(folders) || !folders.every(isFolder)) throw wrong('"allowedFolders" has to be a list of absolute paths.');
  Object.assign(settings.allowed, { commands, folders });

  for (const template of templates) {
    const { id, name, model, thinking } = isRecord(template) ? template : ({} as Record<string, unknown>);
    if (typeof id !== "string" || !/^[\w-]+$/.test(id)) throw wrong("a template has no usable id.");
    if (settings.templates.some((other) => other.id === id)) throw wrong(`two templates have the id "${id}".`);
    if (!isModelName(model)) throw wrong(`the model of template "${id}" does not look like provider/id.`);
    if (thinking !== undefined && !(LEVELS as readonly unknown[]).includes(thinking)) {
      throw wrong(`"thinking" of ${model} has to be one of ${LEVELS.join(", ")}.`);
    }
    // A name is shown to the user and written into a line for the model: one short line of text.
    if (name !== undefined && (typeof name !== "string" || !name.trim() || name.length > NAME_LENGTH || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name))) {
      throw wrong(`the name of template "${id}" has to be one line of 1 to ${NAME_LENGTH} characters.`);
    }
    settings.templates.push({ id, model, ...(thinking ? { thinking: thinking as string } : {}), ...(name ? { name } : {}) });
  }

  for (const [seat, places] of Object.entries(seats)) {
    if (!SEATS.includes(seat as Seat)) throw wrong(`there is no role "${seat}", only ${SEATS.join(", ")}.`);
    const known = slotsOf(seat as Seat);
    if (!isRecord(places)) throw wrong(`the role "${seat}" has to name templates as {${known.join(", ")}}.`);
    for (const [slot, id] of Object.entries(places)) {
      if (!known.includes(slot as Slot)) throw wrong(`"${seat}" has no place "${slot}", only ${known.join(", ")}.`);
      if (id === null || id === undefined) continue;
      if (!settings.templates.some((template) => template.id === id)) throw wrong(`"${slot}" of "${seat}" names a template that is not there.`);
      slots[seat as Seat][slot as Slot] = id as string;
    }
  }
  /** The models in some places of a role. The same model twice would only be tried twice. */
  const models = (seat: Seat, ...places: Slot[]): Choice[] =>
    distinct(
      places.flatMap((slot) => {
        const template = settings.templates.find(({ id }) => id === slots[seat][slot]);
        return template ? [{ model: template.model, ...(template.thinking ? { thinking: template.thinking } : {}) }] : [];
      }),
    );
  for (const seat of SEATS) roles[seat] = models(seat, "main", "backup");
  settings.second = models("debugger", "main2", "backup2");
  const [a, b] = (["main", "main2"] as const).map((slot) => settings.templates.find(({ id }) => id === slots.debugger[slot]));
  if (a && b && a.model === b.model) throw wrong("debugger A and B need two different models.");

  for (const [name, value] of Object.entries<any>(limits)) {
    if (!(name in LIMITS)) throw wrong(`there is no limit "${name}", only ${Object.keys(LIMITS).join(", ")}.`);
    if (!Number.isInteger(value) || value < 1) throw wrong(`the limit "${name}" has to be a whole number from 1.`);
    settings.limits[name as keyof Limits] = value;
  }
  const unattended = found.unattended ?? {};
  if (!isRecord(unattended)) throw wrong('"unattended" has to be an object.');
  for (const [name, value] of Object.entries(unattended)) {
    if (!WAITING.includes(name as Waiting)) throw wrong(`"unattended" has no "${name}", only ${WAITING.join(", ")}.`);
    if (!isRecord(value)) throw wrong(`"${name}" in "unattended" has to be an object.`);
    const wait = { ...UNATTENDED[name as Waiting], ...value } as Wait;
    if (typeof wait.on !== "boolean") throw wrong(`"on" of "${name}" in "unattended" has to be true or false.`);
    if (!Number.isInteger(wait.seconds) || wait.seconds < 1 || wait.seconds > LONGEST_WAIT) {
      throw wrong(`"seconds" of "${name}" in "unattended" has to be a whole number from 1 to ${LONGEST_WAIT}.`);
    }
    settings.unattended[name as Waiting] = { on: wait.on, seconds: wait.seconds };
  }
  return settings;
}

/**
 * Keeps of some models the first one of each name.
 *
 * @param choices - the models, the preferred one first
 * @returns them without repeats
 */
export function distinct(choices: Choice[]): Choice[] {
  return choices.filter(({ model }, at) => choices.findIndex((other) => other.model === model) === at);
}

/**
 * Tells whether the debugger is set only in part. Its two models are what makes the second look independent, so it needs both or none.
 *
 * @param settings - the settings
 * @returns true when a place of it is filled but not both main places
 */
// TEST:roles.test.ts[incomplete]
export function debuggerIncomplete({ slots }: Settings): boolean {
  const { main, main2 } = slots.debugger;
  return Object.keys(slots.debugger).length > 0 && !(main && main2);
}

/**
 * Names a template: the name the user gave it, else its model and level. The provider is added only when two would read the same.
 *
 * @param template - the template
 * @param all - all templates
 * @returns the name
 */
// TEST:roles.test.ts[label]
export function labelOf(template: Template, all: Template[]): string {
  if (template.name) return template.name;
  const short = ({ model, thinking }: Template) => `${model.slice(model.indexOf("/") + 1)}${thinking ? ` · ${thinking}` : ""}`;
  const twin = all.some((other) => other.id !== template.id && !other.name && short(other) === short(template));
  return twin ? `${short(template)} (${template.model.slice(0, template.model.indexOf("/"))})` : short(template);
}

/**
 * Changes the settings and leaves the rest of the file as it is.
 *
 * @param file - the path
 * @param change - any of: `template` (`{id?, model, thinking?, name?}`: without an id a new one, with an id that one is replaced),
 *   `removeTemplate` (an id), `roles` (per role the places to change; `null` empties a place), `limits` (the ones to change),
 *   `unattended` (per kind of question what to change of `{on, seconds}`), `antigravity` (true or false), `plugins` (per plugin the switches to change) and `allow` (`{grants, on}`: whether the
 *   commander may do these things without a question)
 * @returns the settings that count from now on
 * @throws Error when the change or the file has a mistake; nothing is written then
 */
// TEST:roles.test.ts[write]
export function writeSettings(file: string, change: any): Settings {
  // Reading checks the file first: a file with a mistake is not overwritten.
  const before = readSettings(file);
  const wrong = (what: string) => new Error(`the change: ${what}`);
  if (!isRecord(change)) throw wrong("it has to be an object.");
  // A file may hold parts a newer version wrote; a change may not, a misspelled "role" would look saved and do nothing.
  const parts = ["template", "removeTemplate", "roles", "limits", "unattended", "antigravity", "plugins", "allow"];
  const unknown = Object.keys(change).find((key) => !parts.includes(key));
  if (unknown !== undefined) throw wrong(`there is no "${unknown}", only ${parts.join(", ")}.`);
  const { template, removeTemplate, roles = {}, limits = {}, unattended = {}, antigravity, plugins = {}, allow } = change as Record<string, any>;
  if (!isRecord(roles)) throw wrong('"roles" has to be an object.');
  if (!isRecord(limits)) throw wrong('"limits" has to be an object.');
  if (!isRecord(plugins)) throw wrong('"plugins" has to be an object.');
  if (!isRecord(unattended)) throw wrong('"unattended" has to be an object.');

  const found = contentOf(file);
  let templates: any[] = found.templates ?? [];
  if (template !== undefined) templates = withTemplate(templates, template, before.templates, wrong);
  const seats: Record<string, any> = { ...found.roles };
  for (const [seat, places] of Object.entries(roles)) {
    if (!isRecord(places)) throw wrong(`the places of "${seat}" have to be an object.`);
    seats[seat] = Object.fromEntries(Object.entries({ ...seats[seat], ...places }).filter(([, id]) => id !== null));
  }
  if (removeTemplate !== undefined) {
    const gone = templates.find((each) => each.id === removeTemplate);
    if (!gone) throw wrong("there is no such template.");
    const users = Object.entries(seats).flatMap(([seat, places]) =>
      Object.entries(places).flatMap(([slot, id]) => (id === removeTemplate ? [`${seat} (${slot})`] : [])),
    );
    if (users.length) throw wrong(`the template "${labelOf(gone, templates)}" is used by ${users.join(", ")}. Give them another one first.`);
    templates = templates.filter((each) => each !== gone);
  }
  const next = { ...found, templates, roles: seats, limits: { ...found.limits, ...limits } };
  if (antigravity !== undefined) next.antigravity = antigravity;
  for (const [name, value] of Object.entries(unattended)) {
    if (!isRecord(value)) throw wrong(`"${name}" in "unattended" has to be an object.`);
    next.unattended = { ...next.unattended, [name]: { ...next.unattended?.[name], ...value } };
  }
  for (const [id, use] of Object.entries(plugins)) {
    if (!isRecord(use)) throw wrong(`the switches of "${id}" have to be an object.`);
    // A plugin that is off everywhere leaves nothing behind, so the list does not keep what was removed from pi long ago.
    const { [id]: old, ...others } = next.plugins ?? {};
    const switches = Object.entries({ ...old, ...use }).filter(([, on]) => on !== false);
    next.plugins = { ...others, ...(switches.length ? { [id]: Object.fromEntries(switches) } : {}) };
  }
  if (allow !== undefined) {
    const { grants, on } = isRecord(allow) ? allow : ({} as Record<string, unknown>);
    if (!Array.isArray(grants) || !grants.length || !grants.every(isGrant) || typeof on !== "boolean") {
      throw wrong('"allow" has to list tools, commands or folders as "grants", with "on" as true or false.');
    }
    /** A list with or without a name. */
    const changed = (list: string[] = [], name: string) => [...list.filter((each) => each !== name), ...(on ? [name] : [])];
    for (const grant of grants) {
      if ("command" in grant) next.allowedCommands = changed(next.allowedCommands, grant.command);
      else if ("folder" in grant) next.allowedFolders = changed(next.allowedFolders, grant.folder);
      else {
        const { [grant.plugin]: old, ...others } = (next.allowed ?? {}) as Record<string, string[]>;
        const tools = changed(old, grant.tool);
        next.allowed = { ...others, ...(tools.length ? { [grant.plugin]: tools } : {}) };
      }
    }
  }
  // The result is checked as a whole: a change can be fine by itself and break what was there, like two equal debugger models.
  const after = checked(next, "the change");
  mkdirSync(dirname(file), { recursive: true });
  // A name of its own: two commanders may write at the same time.
  const draft = `${file}.${process.pid}.new`;
  writeFileSync(draft, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(draft, file);
  return after;
}

/** Puts a template of a change into the list: a new one gets an id, one with an id replaces that one. */
function withTemplate(list: any[], wanted: unknown, known: Template[], wrong: (what: string) => Error): any[] {
  if (!isRecord(wanted)) throw wrong('"template" has to be an object.');
  const unknown = Object.keys(wanted).find((key) => !["id", "model", "thinking", "name"].includes(key));
  if (unknown !== undefined) throw wrong(`a template has no "${unknown}".`);
  const { id, model, thinking, name } = wanted;
  if (id !== undefined && !known.some((each) => each.id === id)) throw wrong("there is no such template.");
  // An empty name gives the template its own name back.
  const given = typeof name === "string" ? name.trim() || undefined : (name ?? undefined);
  const level = thinking ?? undefined;
  const same = (each: Template) => each.id !== id && !each.name && each.model === model && each.thinking === level;
  if (given === undefined && known.some(same)) throw wrong("there is a template for this model and level already.");
  const highest = Math.max(0, ...known.map((each) => Number(/^m(\d+)$/.exec(each.id)?.[1] ?? 0)));
  const old = list.find((each) => each.id === id) ?? { id: `m${highest + 1}` };
  const { thinking: _level, name: _name, ...rest } = old;
  const made = { ...rest, model, ...(level !== undefined ? { thinking: level } : {}), ...(given !== undefined ? { name: given } : {}) };
  return id === undefined ? [...list, made] : list.map((each) => (each === old ? made : each));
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
export function settingsText(settings: Settings, own: string): string {
  const { roles, second, limits } = settings;
  const list = (choices: Choice[]) => choices.map(({ model, thinking }) => (thinking ? `${model} (${thinking})` : model)).join(", then ");
  const none = `${own} (yours; none is set)`;
  const both = () => {
    if (debuggerIncomplete(settings)) return "not complete: the user sets debugger A and B before one can be started";
    if (!roles.debugger.length) return none;
    return `A: ${list(roles.debugger)}; B, which judges what a debugger changed: ${list(second)}`;
  };
  // Named as pi names them. One that is not installed is left out when an agent starts.
  const plugins = Object.keys(settings.plugins).filter((id) => settings.plugins[id]!.agents);
  return [
    "Models the user set, the first one is used, the next ones when it fails:",
    ...ROLES.map((role) => `${role}: ${role === "debugger" ? both() : list(roles[role]) || none}`),
    `Limits: ${limits.agents} agents at once, ${limits.rounds} failed reports in a row, ${limits.minutes} minutes per instruction.`,
    ...(plugins.length ? [`Plugins of pi that the user gave your agents: ${plugins.join(", ")}.`] : []),
  ].join("\n");
}
