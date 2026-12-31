// The settings of the user: which models each role may use, in which order, and the limits. Plain code applies them, not the model.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import type { Wait } from "./unattended.ts";
import { type Allowed, isCommand, isFolder, isGrant, isToolName } from "./grants.ts";
import { processRuns } from "./processes.ts";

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
/** The longest name of a template or a preset. */
const NAME_LENGTH = 60;

/** The templates in the places of each role, by their ids. */
export type Places = Record<Seat, Partial<Record<Slot, string>>>;

/** A combination of models under a name: which template stands in which place of each role. */
export interface Preset {
  /** Names it in the choice of a space. It never changes and is never used again, so no space gets another preset by mistake. */
  id: string;
  /** The name the user gave it. */
  name: string;
  /** Its places. */
  slots: Places;
  /**
   * What is wrong with the places of a role, such as a template that is gone. Only an older version that runs beside this one can cause
   * it, because it does not know the presets. The user has to be able to put it right, so it is no error of the whole file.
   */
  trouble: Partial<Record<Seat, string>>;
}

/** What the models are called that were set before there were presets. */
const FIRST: Pick<Preset, "id" | "name"> = { id: "p1", name: "Default" };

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
  /**
   * How many reports about the same work may be failures, without a passed check in between, before the user has to be asked. For the
   * whole space it is {@link ALL_ROUNDS} times as many.
   */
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
  /**
   * The presets, at least one. The first one counts for a space that chose none. The file has its places in `roles`, where an older version
   * that runs beside this one reads and writes them, and those of the others with their names in `presets`.
   */
  presets: Preset[];
  /** The id of the preset that counts here. */
  preset: string;
  /** Set when the space chose a preset that is gone, so that the first one counts instead. */
  lost?: true;
  /** The places of the preset that counts here. */
  slots: Places;
  /**
   * The models of each role, the preferred one first: its main and its backup, of the debugger those of A. An empty list means the
   * model of the commander, and for the commander itself the one pi uses anyway.
   */
  roles: Record<Seat, Choice[]>;
  /** The models of the debugger's B: its main and its backup. */
  second: Choice[];
  /** The limits. */
  limits: Limits;
  /**
   * How many threads may have a coder or debugger at work at once; missing when the user set nothing, see {@link WRITING}. The file has it as
   * `"threads": {"writing": 3}`, because an older version that runs beside this one refuses a limit it does not know.
   */
  writing?: number;
  /** Which questions are answered when the user does not do it, and after how long. The file has it apart from the limits: an older version
   * that runs beside this one refuses a limit it does not know. */
  unattended: Record<Waiting, Wait>;
  /**
   * Whether a call of an agent that would wait for the commander is let through by plain code. The file has it as a key of its own at the top,
   * because an older version that runs beside this one leaves alone what it does not know there.
   */
  allowAgentCalls: boolean;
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

/**
 * How many times the limit of failed reports counts for the whole space. Work that goes on in several places has failures of its own in
 * each, but a commander that begins the same work again under another task must not escape the limit.
 */
export const ALL_ROUNDS = 2;

/** What counts when the user set nothing. */
const LIMITS: Limits = { agents: 3, rounds: 3, minutes: 30 };

/** How many threads may write at once when the user set nothing. */
export const WRITING = 3;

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
 * @param chosen - the id of the preset that the space uses (see preset.ts); without it the first one counts
 * @returns the settings; what is missing is filled in
 * @throws Error that names the mistake. A mistake is never skipped silently: the user would pay for a model that was not wanted.
 */
// TEST:roles.test.ts[read], preset.test.ts[presets]
export function readSettings(file: string, chosen?: string): Settings {
  return checked(contentOf(file), file, chosen);
}

/**
 * Tells whether the calls of an agent run without the commander at this moment. It is read anew for every call, so a change counts from the
 * next one on.
 *
 * @param file - the settings file, as the commander named it in the task; missing in a task of an older version
 * @returns false as well when the file is missing or has a mistake: then the commander is asked, as it always was
 */
// TEST:roles.test.ts[agent calls], worker.test.ts[let through]
export function letsThrough(file: string | undefined): boolean {
  try {
    return file !== undefined && readSettings(file).allowAgentCalls;
  } catch {
    return false;
  }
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

/** Tells whether a value can be the name of a template or a preset. It is shown to the user and written into a line for the model. */
const isName = (name: unknown): name is string =>
  typeof name === "string" && name.trim() !== "" && name.length <= NAME_LENGTH && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name);

/**
 * Reads the places of a preset.
 *
 * @param seats - the places as the file has them
 * @param templates - the templates there are
 * @param wrong - makes the error for a mistake
 * @param trouble - takes what is wrong with a template that is named; without it that is an error, too
 * @returns the places
 */
function placesIn(seats: unknown, templates: Template[], wrong: (what: string) => Error, trouble?: Preset["trouble"]): Places {
  const slots: Places = { commander: {}, planner: {}, coder: {}, debugger: {} };
  const amiss = (seat: Seat, what: string) => {
    if (!trouble) throw wrong(what);
    trouble[seat] ??= what;
  };
  if (!isRecord(seats)) throw wrong('"roles" has to be an object.');
  for (const [name, places] of Object.entries(seats)) {
    if (!SEATS.includes(name as Seat)) throw wrong(`there is no role "${name}", only ${SEATS.join(", ")}.`);
    const seat = name as Seat;
    const known = slotsOf(seat);
    if (!isRecord(places)) throw wrong(`the role "${seat}" has to name templates as {${known.join(", ")}}.`);
    for (const [slot, id] of Object.entries(places)) {
      if (!known.includes(slot as Slot)) throw wrong(`"${seat}" has no place "${slot}", only ${known.join(", ")}.`);
      if (id === null || id === undefined) continue;
      if (!templates.some((template) => template.id === id)) amiss(seat, `"${slot}" of "${seat}" names a template that is not there.`);
      slots[seat][slot as Slot] = String(id);
    }
  }
  const [a, b] = (["main", "main2"] as const).map((slot) => templates.find(({ id }) => id === slots.debugger[slot]));
  if (a && b && a.model === b.model) amiss("debugger", "debugger A and B need two different models.");
  return slots;
}

/** Checks a content and fills in what is missing. A mistake is reported with `place` in front, and `chosen` is the preset that counts. */
function checked(found: unknown, place: string, chosen?: string): Settings {
  const slots: Places = { commander: {}, planner: {}, coder: {}, debugger: {} };
  const roles: Settings["roles"] = { commander: [], planner: [], coder: [], debugger: [] };
  const settings: Settings = { templates: [], presets: [], preset: FIRST.id, slots, roles, second: [], limits: { ...LIMITS }, unattended: { ...UNATTENDED }, allowAgentCalls: false, antigravity: false, plugins: {}, allowed: { tools: {}, commands: [], folders: [] } };
  const wrong = (what: string) => new Error(`${place}: ${what}`);
  // A text or a list would otherwise be spread key by key into the file.
  if (!isRecord(found)) throw wrong("the settings have to be an object.");
  const templates = found.templates ?? [];
  const presets = found.presets ?? [];
  const limits = found.limits ?? {};
  if (!Array.isArray(templates)) throw wrong('"templates" has to be a list.');
  if (!Array.isArray(presets)) throw wrong('"presets" has to be a list.');
  if (!isRecord(limits)) throw wrong('"limits" has to be an object.');
  if (![undefined, true, false].includes(found.antigravity as any)) throw wrong('"antigravity" has to be true or false.');
  settings.antigravity = found.antigravity === true;
  if (![undefined, true, false].includes(found.allowAgentCalls as any)) throw wrong('"allowAgentCalls" has to be true or false.');
  settings.allowAgentCalls = found.allowAgentCalls === true;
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
    if (name !== undefined && !isName(name)) {
      throw wrong(`the name of template "${id}" has to be one line of 1 to ${NAME_LENGTH} characters.`);
    }
    settings.templates.push({ id, model, ...(thinking ? { thinking: thinking as string } : {}), ...(name ? { name } : {}) });
  }

  for (const [at, preset] of (presets.length ? presets : [FIRST]).entries()) {
    const { id, name, roles: places } = isRecord(preset) ? preset : ({} as Record<string, unknown>);
    if (typeof id !== "string" || !/^[\w-]+$/.test(id)) throw wrong("a preset has no usable id.");
    if (settings.presets.some((other) => other.id === id)) throw wrong(`two presets have the id "${id}".`);
    if (!isName(name)) throw wrong(`the name of preset "${id}" has to be one line of 1 to ${NAME_LENGTH} characters.`);
    if (!at && places !== undefined) throw wrong(`the places of the first preset, "${id}", stand in "roles" of the file and not with its name.`);
    const trouble: Preset["trouble"] = {};
    const own = at ? placesIn(places ?? {}, settings.templates, (what) => wrong(`preset "${name}": ${what}`), trouble) : placesIn(found.roles ?? {}, settings.templates, wrong);
    settings.presets.push({ id, name, slots: own, trouble });
  }
  const here = settings.presets.find(({ id }) => id === chosen);
  if (chosen !== undefined && !here) settings.lost = true;
  const counts = here ?? settings.presets[0]!;
  settings.preset = counts.id;
  Object.assign(slots, counts.slots);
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

  for (const [name, value] of Object.entries<any>(limits)) {
    if (!(name in LIMITS)) throw wrong(`there is no limit "${name}", only ${Object.keys(LIMITS).join(", ")}.`);
    if (!Number.isInteger(value) || value < 1) throw wrong(`the limit "${name}" has to be a whole number from 1.`);
    settings.limits[name as keyof Limits] = value;
  }
  const threads = found.threads ?? {};
  if (!isRecord(threads)) throw wrong('"threads" has to be an object.');
  // What else stands there may belong to a newer version.
  if (threads.writing !== undefined) {
    if (!Number.isInteger(threads.writing) || (threads.writing as number) < 1) throw wrong('"writing" in "threads" has to be a whole number from 1.');
    settings.writing = threads.writing as number;
  }
  const unattended = found.unattended ?? {};
  if (!isRecord(unattended)) throw wrong('"unattended" has to be an object.');
  for (const [name, value] of Object.entries(unattended)) {
    if (!WAITING.includes(name as Waiting)) throw wrong(`"unattended" has no "${name}", only ${WAITING.join(", ")}.`);
    if (!isRecord(value)) throw wrong(`"${name}" in "unattended" has to be an object.`);
    const { atOnce = false, ...rest } = value;
    if (typeof atOnce !== "boolean") throw wrong(`"atOnce" of "${name}" in "unattended" has to be true or false.`);
    const wait = { ...UNATTENDED[name as Waiting], ...rest, ...(atOnce && rest.seconds === 1 ? { seconds: 0 } : {}) } as Wait;
    // The form is how the commander asks what it cannot decide. Without any time nobody could ever answer it.
    const least = name === "confirmations" ? 0 : 1;
    if (typeof wait.on !== "boolean") throw wrong(`"on" of "${name}" in "unattended" has to be true or false.`);
    if (!Number.isInteger(wait.seconds) || wait.seconds < least || wait.seconds > LONGEST_WAIT) {
      throw wrong(`"seconds" of "${name}" in "unattended" has to be a whole number from ${least} to ${LONGEST_WAIT}.`);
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
 * Tells why no agent of a role can be started with the preset that counts here.
 *
 * @param settings - the settings
 * @param role - the role
 * @returns the reason, for the user; nothing when one can be started
 */
// TEST:preset.test.ts[trouble], extension.test.ts[presets]
export function troubleOf(settings: Settings, role: Seat): string | undefined {
  const { name, trouble } = settings.presets.find(({ id }) => id === settings.preset)!;
  if (trouble[role]) return `The preset "${name}" is not usable for a ${role}: ${trouble[role]}`;
  return role === "debugger" && debuggerIncomplete(settings) ? "The debugger needs two models, and the user has to set debugger A and B." : undefined;
}

/**
 * Names the models that the user set for an agent.
 *
 * @param settings - the settings
 * @param role - its role
 * @param judges - whether it judges what another debugger changed: that is the work of B, and everything else that of A
 * @returns the models, the preferred one first; none when the user set none
 */
// TEST:extension.test.ts[presets]
export function modelsSet({ roles, second }: Settings, role: Role, judges: boolean): Choice[] {
  if (role !== "debugger") return roles[role];
  return distinct(judges ? [...second, ...roles.debugger] : [...roles.debugger, ...second]);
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

/** How long a change waits for the one of another process, in milliseconds. A change takes a few of them, and the window stands still meanwhile. */
const LOCK_WAIT = 1_000;

/** After which time a lock without a readable owner counts as left behind, in milliseconds. It is without one only while it is created. */
const LOCK_BLANK = 10_000;

/**
 * Tells whether a lock was left behind by a process that is gone.
 *
 * @param lock - the path of the lock
 * @returns false also when the lock is not there
 */
function isLeft(lock: string): boolean {
  let created: number;
  let text: string;
  try {
    created = statSync(lock).mtimeMs;
    text = readFileSync(lock, "utf8");
  } catch {
    return false;
  }
  try {
    const { pid, at } = JSON.parse(text);
    if (Number.isInteger(pid) && pid > 0 && typeof at === "number") return !processRuns(pid, at);
  } catch {
    // Its owner is writing it, or died while doing so.
  }
  return Date.now() - created > LOCK_BLANK;
}

/**
 * Removes a lock that was left behind. Of several processes that see it only one may remove it: a second one would hit the new lock of the
 * first. So a mark is needed for it, and whoever has the mark looks once more.
 *
 * @param lock - the path of the lock
 */
function removeLeft(lock: string): void {
  const mark = `${lock}.gone`;
  try {
    writeFileSync(mark, "", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    // The mark is there for a moment only. An old one is from a process that died right then.
    if (isLeft(mark)) rmSync(mark, { force: true });
    return;
  }
  try {
    if (isLeft(lock)) rmSync(lock, { force: true });
  } finally {
    rmSync(mark, { force: true });
  }
}

/**
 * Does something while no other process changes the settings. An older `dgrm` does not know the lock and does not wait.
 *
 * @param file - the path of the settings
 * @param work - what to do
 * @returns what it gives back
 * @throws Error when another process does not let go of the lock in time; nothing is done then
 */
// TEST:roles.test.ts[lock]
function whileLocked<T>(file: string, work: () => T): T {
  const lock = `${file}.lock`;
  const until = Date.now() + LOCK_WAIT;
  mkdirSync(dirname(file), { recursive: true });
  for (;;) {
    try {
      writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: "wx", mode: 0o600 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (Date.now() >= until) throw new Error(`Another dgrm is changing the settings just now. Nothing was saved, try it again. (${lock})`);
    if (isLeft(lock)) removeLeft(lock);
    // Nobody can wait for a promise here. The times differ, so that two that wait do not keep meeting.
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 + Math.random() * 10);
  }
  try {
    return work();
  } finally {
    rmSync(lock, { force: true });
  }
}

/**
 * Changes the settings and leaves the rest of the file as it is. Changes of several processes come one after the other, so none is lost.
 *
 * @param file - the path
 * @param change - any of: `template` (`{id?, model, thinking?, name?}`: without an id a new one, with an id that one is replaced),
 *   `removeTemplate` (an id), `preset` (`{id?, name, from?}`: with an id a new name for that one, without one a new preset, with the places of
 *   the one that `from` names), `removePreset` (an id), `roles` (per role the places to change in the preset that counts here; each value is
 *   a template id, a direct `{model, thinking?}` choice, or `null` to empty the place), `prune` (true to drop templates no preset uses),
 *   `limits` (the ones to change), `unattended` (per kind of question what to change of `{on, seconds}`), `allowAgentCalls` and
 *   `antigravity` (true or false),
 *   `plugins` (per plugin the switches to change) and `allow` (`{grants, on}`: whether the
 *   commander may do these things without a question)
 * @param chosen - the id of the preset that the space uses, as in {@link readSettings}
 * @returns the settings that count from now on
 * @throws Error when the change or the file has a mistake, or when another process holds the lock; nothing is written then
 */
// TEST:roles.test.ts[write, direct choice, lock], preset.test.ts[write]
export function writeSettings(file: string, change: any, chosen?: string): Settings {
  return whileLocked(file, () => changeSettings(file, change, chosen));
}

/** Does the work of {@link writeSettings}, with the same parameters and result, while the lock is held. */
function changeSettings(file: string, change: any, chosen?: string): Settings {
  // Reading checks the file first: a file with a mistake is not overwritten.
  const before = readSettings(file, chosen);
  const wrong = (what: string) => new Error(`the change: ${what}`);
  if (!isRecord(change)) throw wrong("it has to be an object.");
  // A file may hold parts a newer version wrote; a change may not, a misspelled "role" would look saved and do nothing.
  const parts = ["template", "removeTemplate", "preset", "removePreset", "roles", "prune", "limits", "unattended", "allowAgentCalls", "antigravity", "plugins", "allow"];
  const unknown = Object.keys(change).find((key) => !parts.includes(key));
  if (unknown !== undefined) throw wrong(`there is no "${unknown}", only ${parts.join(", ")}.`);
  const { template, removeTemplate, preset, removePreset, roles = {}, prune, limits = {}, unattended = {}, allowAgentCalls, antigravity, plugins = {}, allow } = change as Record<string, any>;
  if (!isRecord(roles)) throw wrong('"roles" has to be an object.');
  if (prune !== undefined && typeof prune !== "boolean") throw wrong('"prune" has to be true or false.');
  if (!isRecord(limits)) throw wrong('"limits" has to be an object.');
  if (!isRecord(plugins)) throw wrong('"plugins" has to be an object.');
  if (!isRecord(unattended)) throw wrong('"unattended" has to be an object.');

  const found = contentOf(file);
  let templates: any[] = [...(found.templates ?? [])];
  if (template !== undefined) templates = withTemplate(templates, template, before.templates, wrong);
  /** Whether a direct `{model, thinking?}` choice was written, so templates no preset uses can be cleaned up. */
  let shouldPrune = prune === true;
  /** The presets with their places, all in the same form. The first one gets its places from `roles` and gives them back at the end. */
  let presets: any[] = (found.presets?.length ? found.presets : [FIRST]).map((each: any, at: number) => ({ ...each, roles: { ...(at ? each.roles : found.roles) } }));
  const { roles: seats } = presets.find(({ id }) => id === before.preset);
  for (const [seat, places] of Object.entries(roles)) {
    if (!isRecord(places)) throw wrong(`the places of "${seat}" have to be an object.`);
    const resolved: Record<string, unknown> = {};
    for (const [slot, value] of Object.entries(places)) {
      if (isRecord(value)) {
        // Store direct model+level picks in `templates` under the hood so older dgrm versions can keep reading this file.
        const { id, next } = resolveChoice(templates, value, wrong);
        templates = next;
        resolved[slot] = id;
        shouldPrune = true;
      } else {
        resolved[slot] = value;
      }
    }
    seats[seat] = Object.fromEntries(Object.entries({ ...seats[seat], ...resolved }).filter(([, id]) => id !== null));
  }
  if (preset !== undefined) presets = withPreset(presets, preset, wrong);
  if (removePreset !== undefined) {
    if (!presets.some(({ id }) => id === removePreset)) throw wrong("there is no such preset.");
    if (presets.length === 1) throw wrong("the last preset has to stay.");
    presets = presets.filter(({ id }) => id !== removePreset);
  }
  if (removeTemplate !== undefined) {
    const gone = templates.find((each) => each.id === removeTemplate);
    if (!gone) throw wrong("there is no such template.");
    const users = presets.flatMap(({ id: own, name, roles }) =>
      Object.entries<any>(roles).flatMap(([seat, places]) =>
        Object.entries(places).flatMap(([slot, id]) => (id === removeTemplate ? [`${seat} (${slot})${own === before.preset ? "" : ` in "${name}"`}`] : [])),
      ),
    );
    if (users.length) throw wrong(`"${labelOf(gone, templates)}" is used by ${users.join(", ")}. Give them another model first.`);
    templates = templates.filter((each) => each !== gone);
  }
  if (shouldPrune) {
    // Keep every template still referenced by any preset on this computer.
    const used = new Set(
      presets.flatMap(({ roles: of }) =>
        Object.values<any>(of ?? {}).flatMap((places) => (isRecord(places) ? Object.values(places) : [])),
      ),
    );
    templates = templates.filter((each) => used.has(each.id));
  }
  const [{ roles: first, ...head }, ...others] = presets;
  const next = { ...found, templates, roles: first, limits: { ...found.limits, ...limits } };
  // Who has only the models from before does not get a list with one name.
  if (found.presets || others.length || head.name !== FIRST.name) next.presets = [head, ...others];
  if (antigravity !== undefined) next.antigravity = antigravity;
  if (allowAgentCalls !== undefined) next.allowAgentCalls = allowAgentCalls;
  for (const [name, value] of Object.entries(unattended)) {
    if (!isRecord(value)) throw wrong(`"${name}" in "unattended" has to be an object.`);
    const { atOnce, ...old } = next.unattended?.[name] ?? {};
    // An older `dgrm` that runs beside this one refuses a file with 0 seconds and could start no agent. It does not look at `atOnce`, and
    // when it changes the time, `atOnce` counts no longer.
    const time = value.seconds === 0 && name === "confirmations" ? { seconds: 1, atOnce: true } : value.seconds === undefined && atOnce ? { atOnce } : {};
    next.unattended = { ...next.unattended, [name]: { ...old, ...value, ...time } };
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
  const after = checked(next, "the change", chosen);
  // In a preset that is not open on the page nobody would see that a change broke it.
  for (const { id, name, trouble } of after.presets) {
    const known = before.presets.find((each) => each.id === id)?.trouble ?? {};
    const fresh = SEATS.find((seat) => trouble[seat] && !known[seat]);
    if (fresh) throw wrong(`in the preset "${name}", ${trouble[fresh]}`);
  }
  // A name of its own: an older `dgrm` may write at the same time, it does not know the lock.
  const draft = `${file}.${process.pid}.new`;
  writeFileSync(draft, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(draft, file);
  return after;
}

/** Puts a preset of a change into the list: a new one gets an id and perhaps the places of another one, one with an id gets the name. */
function withPreset(list: any[], wanted: unknown, wrong: (what: string) => Error): any[] {
  if (!isRecord(wanted)) throw wrong('"preset" has to be an object.');
  const unknown = Object.keys(wanted).find((key) => !["id", "name", "from"].includes(key));
  if (unknown !== undefined) throw wrong(`a preset has no "${unknown}".`);
  const { id, from } = wanted;
  const name = typeof wanted.name === "string" ? wanted.name.trim() : wanted.name;
  if (!isName(name)) throw wrong(`a preset needs a name, one line of 1 to ${NAME_LENGTH} characters.`);
  if (list.some((each) => each.id !== id && each.name.toLowerCase() === name.toLowerCase())) throw wrong(`there is a preset "${name}" already.`);
  const source = list.find((each) => each.id === (id ?? from));
  if ((id ?? from) !== undefined && !source) throw wrong("there is no such preset.");
  if (id !== undefined) return list.map((each) => (each === source ? { ...each, name } : each));
  return [...list, { id: `p${randomBytes(4).toString("hex")}`, name, roles: structuredClone(source?.roles ?? {}) }];
}

/**
 * Turns a direct `{model, thinking?}` choice into a template id: reuses an existing unnamed template with the same model and level, or
 * appends a new one. Keeps the on-disk schema compatible with older `dgrm` versions.
 *
 * @param list - the current templates list
 * @param wanted - the direct choice object
 * @param wrong - makes an error for invalid input
 * @returns the template id and the updated templates list
 */
// TEST:roles.test.ts[direct choice]
function resolveChoice(list: any[], wanted: Record<string, unknown>, wrong: (what: string) => Error): { id: string; next: any[] } {
  const unknown = Object.keys(wanted).find((key) => !["model", "thinking"].includes(key));
  if (unknown !== undefined) throw wrong(`a model choice has no "${unknown}".`);
  const { model, thinking } = wanted;
  if (!isModelName(model)) throw wrong("the model does not look like provider/id.");
  const level = thinking ?? undefined;
  if (level !== undefined && !(LEVELS as readonly unknown[]).includes(level)) {
    throw wrong(`"thinking" of ${model} has to be one of ${LEVELS.join(", ")}.`);
  }
  const existing = list.find((each) => !each.name && each.model === model && (each.thinking ?? undefined) === level);
  if (existing) return { id: existing.id, next: list };
  const highest = Math.max(0, ...list.map((each) => Number(/^m(\d+)$/.exec(each.id)?.[1] ?? 0)));
  const id = `m${highest + 1}`;
  return { id, next: [...list, { id, model, ...(level !== undefined ? { thinking: level } : {}) }] };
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
  if (given === undefined && known.some(same)) throw wrong("this model is in the list with this level already.");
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
  const { roles, second, limits, presets, preset } = settings;
  const list = (choices: Choice[]) => choices.map(({ model, thinking }) => (thinking ? `${model} (${thinking})` : model)).join(", then ");
  const none = `${own} (yours; none is set)`;
  const both = () => {
    if (!roles.debugger.length) return none;
    return `A: ${list(roles.debugger)}; B, which judges what a debugger changed: ${list(second)}`;
  };
  // Named as pi names them. One that is not installed is left out when an agent starts.
  const plugins = Object.keys(settings.plugins).filter((id) => settings.plugins[id]!.agents);
  return [
    ...(presets.length > 1 ? [`The user chose the preset ${JSON.stringify(presets.find(({ id }) => id === preset)!.name)} for this space.`] : []),
    "Models the user set, the first one is used, the next ones when it fails:",
    ...ROLES.map((role) => {
      const trouble = troubleOf(settings, role);
      return `${role}: ${trouble ? `none can be started. ${trouble}` : role === "debugger" ? both() : list(roles[role]) || none}`;
    }),
    `Limits: ${limits.agents} agents at once, ${limits.rounds} failed reports in a row about the same work (${limits.rounds * ALL_ROUNDS} in all), ${limits.minutes} minutes per instruction.`,
    ...(plugins.length ? [`Plugins of pi that the user gave your agents: ${plugins.join(", ")}.`] : []),
    ...(settings.allowAgentCalls
      ? ["The user lets the calls of your agents run without asking you. What ran that way stands in `passed` of task_report: look at it when you judge the work."]
      : []),
  ].join("\n");
}
