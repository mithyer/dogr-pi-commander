// The plugins the user installed in pi. None comes along by itself: the user switches each one on, for the commander and for its agents
// apart. A plugin can bring any tool, so a tool that was not tried with our rules is asked about at every call.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { Env } from "./backend.ts";
import { languageOf } from "./code.ts";
import { codeProgram, isToolName } from "./grants.ts";
import { type Ask, type Verdict, type Work, judge, judgeCode, judgeRead, judgeShell, judgeText, refuseCode, refusedCommand, together, within } from "./guard.ts";
import { type PluginUser, readSettings, settingsFile } from "./roles.ts";
import { deviceLock } from "./locks.ts";
import type { Repeat } from "./tasks.ts";

/** Says what stands against one call of a tool that was tried; nothing when it may run. */
type Check = (input: Record<string, unknown>, work: Work) => Verdict | undefined;

/** A plugin that is installed in the user's pi. */
export interface Plugin {
  /** How pi's settings name it, without its version, such as `npm:pi-web-access`. Our settings use the same name. */
  id: string;
  /** Its name for people. */
  name: string;
  /** The folder it is in. */
  folder: string;
  /** What the user should know before switching it on. */
  note: string;
  /** Its tools that were tried and run without a question, each with its check. */
  free: Record<string, Check>;
}

/** The plugin with the models of Antigravity. It has a switch and a lock of its own, see antigravity.ts. */
const BRIDGE = "@estebanforge/pi-antigravity-bridge";

/** What is said about a plugin nobody looked at. */
const UNTRIED = "Not tried with dgrm. Every call of its tools is asked about first.";

/** A path or a file address, as opposed to the address of a page. */
const LOCAL_FILE = /^(\/|\.{1,2}\/|~|file:)/i;

/** Pages are free. A login of the user and files of this computer are not: the plugin can hand a file to a service on the internet. */
const pages: Check = ({ url, urls, auth }, work) => {
  // Every address is looked at: a file that is refused can stand behind one that is only asked about.
  const verdicts = [url, urls].flat().map((each): Verdict | undefined => {
    if (typeof each !== "string" || !LOCAL_FILE.test(each.trim())) return undefined;
    const path = each.trim().replace(/^file:(\/\/)?/i, "");
    const paths = [path];
    try {
      // The plugin reads such an address as one, in which `%20` is a space.
      if (/^file:/i.test(each.trim())) paths.push(fileURLToPath(each.trim()));
    } catch {
      // The plugin cannot read it either, so only the text counts.
    }
    const refused = paths.map((one) => judgeRead(one, work)).find((verdict) => verdict && "refuse" in verdict);
    return refused ?? { ask: `${path} is a file of this computer, and a service on the internet may get it.` };
  });
  return together([...verdicts, auth ? { ask: "The page would be read with a login from the user's browser." } : undefined]);
};

/** A search is free, unless it opens a page in the browser and waits for somebody there. */
const search: Check = ({ workflow }) =>
  workflow === "summary-review" ? { ask: "It opens a page in the user's browser and waits for them there." } : undefined;

/** A search among files may begin where the agent may read. A pattern counts up to its first special character. */
const files: Check = ({ path }, work) => judgeRead(String(path ?? "").split(/[*?[{]/)[0]!.trim() || ".", work);

/** What context-mode calls the languages that are a shell. */
const SHELLS = new Set(["shell", "sh", "bash", "zsh", "dash", "ksh"]);

/** Finds the folder in which context-mode runs commands: the top of the repository, also for an agent that works further down. */
function top(folder: string): string {
  for (let at = folder; ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) return at;
    if (dirname(at) === at) return folder;
  }
}

/** Asks about a call of which nobody can tell what it does. A planner changes nothing by itself, so for it that is said as well. */
const unclear = (ask: string, { role }: Work): Ask => ({ ask, ...(role === "planner" ? { writes: true as const } : {}) });

/** A command counts like one of the agent's own shell. What code in another language does cannot be told. */
const execute: Check = ({ language, code, file, background }, work) => {
  const start = top(work.folder);
  const text = String(code ?? "");
  /**
   * Judges code in another language: only the user can allow it, call by call or until the commander restarts. That does not hold for the
   * commands that it starts, which count like those of a shell. In a language that is not read, every text counts as a command.
   */
  const foreign = (): Verdict | undefined => {
    const read = languageOf(String(language));
    const refuse = read ? undefined : (refusedCommand(text, work) ?? refuseCode(text, work));
    const found = read ? judgeCode(text, read, work, start) : refuse ? { refuse } : undefined;
    const program = work.allowed && codeProgram(String(language));
    if (program !== undefined && work.allowed?.programs?.includes(program)) return found;
    const ask = unclear(`Nobody can tell what this code in ${String(language).slice(0, 20)} does.`, work);
    return together([program === undefined ? ask : { ...ask, session: [{ program }] }, found]);
  };
  return together([
    SHELLS.has(String(language)) ? judgeShell(text, work, start) : foreign(),
    file === undefined ? undefined : judgeRead(isAbsolute(String(file)) ? String(file) : `${start}/${file}`, work),
    background ? { ask: "It would go on running after the call." } : undefined,
  ]);
};

/** Several commands, each like one of the agent's own shell. */
const batch: Check = ({ commands }, work) =>
  together((Array.isArray(commands) ? commands : [commands]).map((each) => judgeShell(String(each ?? ""), work, top(work.folder))));

/** What the agent kept itself is free. Every wider search also finds what the user said and did in other sessions. */
const kept: Check = ({ scope }) =>
  scope === "session" ? undefined : { refuse: 'This also searches other sessions of the user. Call it with scope "session".' };

/** Without a name it is about the agent's own session. */
const resume: Check = ({ session }) => (session ? { ask: "It reads another session of the user." } : undefined);

/**
 * What billion-context does with the agent's own conversation is free, but only with parameters that are known: some of its tools take one
 * that their description does not name (`conversation_id`) and reach another session with it, and a newer version can bring more.
 */
const ownTalk = (...known: string[]): Check => (input, work) => {
  const other = Object.keys(input).find((key) => input[key] !== undefined && input[key] !== null && !known.includes(key));
  return other === undefined ? undefined : unclear(`With ${JSON.stringify(other.slice(0, 40))} it can reach more than the agent's own conversation.`, work);
};

/** What was folded away may come back into the conversation. A file with it can be written anywhere, so that is judged like any other. */
const bringBack: Check = (input, work) => {
  /** Judges the file; the plugin leaves out what is no text or empty. */
  const written = (): Verdict | undefined => {
    let path = typeof input.toFile === "string" ? input.toFile.trim() : "";
    if (!path) return undefined;
    try {
      if (/^file:/i.test(path)) path = fileURLToPath(path);
    } catch {
      path = "";
    }
    if (!isAbsolute(path)) return { refuse: "The whole path has to stand in toFile, because the plugin does not begin in the work folder." };
    return judge("write", { path }, work) ?? unclear(`It writes a part of the conversation to ${path}.`, work);
  };
  return together([ownTalk("blockId", "full", "imageRef", "startId", "endId", "toFile")(input, work), written()]);
};

/** What is known about some plugins. A tool belongs into `free` only after it was tried, see docs/design.md. */
const KNOWN: Record<string, { note: string; free?: Record<string, Check> }> = {
  "pi-web-access": {
    note: "Searches the web and reads pages, without asking.",
    free: { web_search: search, source_check: () => undefined, fetch_content: pages, get_search_content: () => undefined },
  },
  "@ff-labs/pi-fff": { note: "Finds files and text in the project, without asking.", free: { ffgrep: files, fffind: files } },
  "context-mode": {
    note: "Keeps long output out of the conversation. Its shell commands follow the rules of an agent's own shell; other code is asked.",
    free: { ctx_execute: execute, ctx_batch: batch, ctx_search: kept, ctx_resume: resume },
  },
  "pi-mcp-adapter": { note: "Brings the tools of your MCP servers. Calls are asked about first, except for looking up a tool and trying out an app in a simulator with mobile-mcp." },
  "@narumitw/pi-lsp": { note: "Asks language servers about mistakes and can repair them. Every call is asked about first." },
  "@juicesharp/rpiv-ask-user-question": { note: "Lets a model ask you a question; an agent waits in its pane for your answer. Every call is asked about first." },
  "pi-rtk-optimizer": { note: "Puts rtk in front of shell commands. The rules look at the command behind it." },
  "pi-token-speed": { note: "Shows the speed of the model in the pane of an agent. It brings no tools." },
  "@narumitw/pi-stamp": { note: "Shows times in the pane of an agent. It brings no tools." },
  "pi-retry-plus": { note: "Changes how a run goes on after a failure. dgrm does that, too, so the two can get in each other's way." },
  "billion-context": {
    note: "Changes the conversation that the model sees, without asking. A report can suffer from it.",
    free: { compress: ownTalk("content"), search_context: ownTalk("query", "limit"), decompress: bringBack },
  },
};

/** The tools of pi. A plugin may put its own in the place of one of them. */
const OF_PI = ["read", "bash", "edit", "write", "grep", "find", "ls"];

/** The plugin that reaches every tool of every MCP server through a few tools of its own. */
const GATEWAY = "pi-mcp-adapter";

/**
 * Tells what a call of the gateway does. It looks at the parameters in this order: with an `action` it would not call the tool that is
 * named beside it.
 */
const modeOf = (input: Record<string, unknown>) =>
  ["action", "cancelTask", "tool", "connect", "describe", "search"].find((key) => input[key]);

/** What a call of the gateway holds that only shows which servers and tools there are. It may start a server that the user set up. */
const LOOKING_UP = new Set(["describe", "instructions", "search", "server", "regex", "includeSchemas", "limit", "offset"]);

/** How the gateway names the tool of context-mode that runs code, with or without the name of its server. */
const RUNS_CODE = /^(mcp__)?(context_mode_{1,2}){0,2}ctx_execute$/;

/** The tool of mobile-mcp that does several steps at once. */
const BATCH = "mobile_batch_commands";

/**
 * What mobile-mcp does on a screen, and what it reads there. Installing and removing apps, their data, web addresses and the logs of the
 * computer are not among it.
 */
const ON_SCREEN = new Set(
  [
    ...["click_on_screen_at_coordinates", "double_tap_on_screen", "long_press_on_screen_at_coordinates", "drag_on_screen", "swipe_on_screen"],
    ...["type_keys", "fill_text", "press_button", "launch_app", "terminate_app", "set_orientation"],
    ...["list_elements_on_screen", "take_screenshot", "get_screen_size", "get_orientation", "get_foreground_app", "list_apps"],
  ].map((name) => `mobile_${name}`),
);

/** Parameters whose text is run as a command by many tools. */
const COMMANDS = /^(commands?|cmd|code|script)$/i;

/**
 * Parameters that only say where on a screen something happens, what is typed there, or how a screen is shown. Calls that differ in
 * nothing else can be allowed together. Whatever names a file, an app, an address or a button must not stand here.
 */
const LOOSE = new Set([
  ...["x", "y", "x1", "y1", "x2", "y2", "ref", "fromRef", "toRef", "direction", "distance", "hold", "duration"],
  ...["text", "submit", "format", "scale", "maxSize"],
]);

/**
 * Reads how pi names a package.
 *
 * @param source - an entry of `packages` in pi's settings
 * @param agent - the folder of pi's settings
 * @returns the name without the version and the folder, or undefined for a form that is not known
 */
function locate(source: string, agent: string): { id: string; name: string; folder: string } | undefined {
  const npm = /^npm:((?:@[\w.-]+\/)?[\w.-]+)(?:@.+)?$/.exec(source)?.[1];
  if (npm) return { id: `npm:${npm}`, name: npm, folder: join(agent, "npm", "node_modules", npm) };
  if (/^(git:|https?:\/\/|ssh:\/\/|git@)/.test(source)) {
    // `git:github.com/owner/name@tag`, `https://...` and `git@github.com:owner/name.git` all end up in the same folder.
    const path = source.replace(/^git:/, "").replace(/^\w+:\/\//, "").replace(/^[\w.-]+@/, "").replace(/@[^/]+$/, "").replace(":", "/").replace(/\.git$/, "");
    if (!/^[\w.-]+(\/[\w.-]+)+$/.test(path) || path.split("/").includes("..")) return undefined;
    return { id: `git:${path}`, name: path.slice(path.lastIndexOf("/") + 1), folder: join(agent, "git", path) };
  }
  if (!isAbsolute(source) && !source.startsWith(".")) return undefined;
  const folder = resolve(agent, source);
  return { id: source, name: folder.slice(folder.lastIndexOf("/") + 1), folder };
}

/**
 * Lists the plugins of the user's pi: the packages its settings name and that are really there.
 *
 * @param env - the environment
 * @returns the plugins in the order of the settings; none when the settings cannot be read
 */
// TEST:plugins.test.ts[installed]
export function installedPlugins(env: Env): Plugin[] {
  const agent = env.PI_CODING_AGENT_DIR || join(env.HOME || homedir(), ".pi", "agent");
  let packages: unknown;
  try {
    packages = JSON.parse(readFileSync(join(agent, "settings.json"), "utf8")).packages;
  } catch {
    return [];
  }
  const found: Plugin[] = [];
  for (const entry of Array.isArray(packages) ? packages : []) {
    const source = typeof entry === "string" ? entry : entry?.source;
    const place = typeof source === "string" ? locate(source, agent) : undefined;
    if (!place || place.name === BRIDGE || found.some(({ id }) => id === place.id) || !existsSync(place.folder)) continue;
    const known = Object.hasOwn(KNOWN, place.name) ? KNOWN[place.name] : undefined;
    found.push({ ...place, note: known?.note ?? UNTRIED, free: known?.free ?? {} });
  }
  return found;
}

/**
 * Lists the plugins that the user switched on for somebody and that are installed.
 *
 * @param who - the commander or its agents
 * @param env - the environment
 * @returns the plugins
 * @throws Error when our settings have a mistake
 */
// TEST:plugins.test.ts[switched on]
export function pluginsFor(who: PluginUser, env: Env): Plugin[] {
  const { plugins } = readSettings(settingsFile(env));
  // Without a switch that is on there is no reason to look at pi's settings.
  if (!Object.values(plugins).some((use) => use[who])) return [];
  return installedPlugins(env).filter(({ id }) => plugins[id]?.[who]);
}

/**
 * Finds the plugin that brought a tool. pi says where each tool comes from, so a tool cannot pass for another one by its name.
 *
 * @param plugins - the plugins that were loaded
 * @param path - the file of the tool, as pi names it
 * @returns the plugin, or undefined for a tool of pi or of ours
 */
export function pluginOf(plugins: Plugin[], path: string | undefined): Plugin | undefined {
  return path === undefined || !isAbsolute(path) ? undefined : plugins.find(({ folder }) => within(path, folder));
}

/** Collects the texts of a call that are probably run as commands, however deep they stand. */
function commandsIn(value: unknown, named = false): string[] {
  if (typeof value === "string") return named ? [value] : [];
  if (typeof value !== "object" || value === null) return [];
  if (Array.isArray(value)) return value.flatMap((each) => commandsIn(each, named));
  return Object.entries(value).flatMap(([key, each]) => commandsIn(each, COMMANDS.test(key)));
}

/** Collects every text of a call, also the names of its parameters: a change of several files can have their paths there. */
function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, each]) => [key, ...textsIn(each)]);
}

/** Reads the parameters that the gateway hands on to its tool when they are written as a text; undefined when they are not, or cannot be read. */
function writtenArgs({ args }: Record<string, unknown>): unknown {
  try {
    return typeof args === "string" ? JSON.parse(args) : undefined;
  } catch {
    // The gateway cannot read it either.
    return undefined;
  }
}

/**
 * Looks for keys and for the files of dgrm in what an agent hands to a tool that was not tried.
 *
 * @param input - the parameters
 * @param work - who calls it and where
 * @returns why the call is refused, or that the commander itself has to look at it; undefined when nothing of that is named
 */
// TEST:plugins.test.ts[own files]
function reaches(input: Record<string, unknown>, work: Work): Verdict | undefined {
  if (!work.own) return undefined;
  const args = writtenArgs(input);
  // Everybody else may run a command, so what a planner may not do says nothing here.
  const shell: Work = work.role === "planner" ? { ...work, role: "coder" } : work;
  const near = (verdict: Verdict | undefined) => (verdict && "ask" in verdict && verdict.near ? verdict : undefined);
  return together([...textsIn([input, args]).map((text) => judgeText(text, work)), ...commandsIn([input, args]).map((text) => near(judgeShell(text, shell)))]);
}

/**
 * Writes the parameters of a call for the user, who has to judge them.
 *
 * @param input - the parameters
 * @returns each under its name. Further lines of a text are indented, so that none of them can pass for another parameter.
 */
// TEST:plugins.test.ts[listCall]
export function listCall(input: Record<string, unknown>): string {
  return Object.entries(input)
    .map(([name, value]) => {
      const lines = (typeof value === "string" ? value : (JSON.stringify(value) ?? "")).split(/\r\n?|\n/);
      const text = lines.length > 1 ? `\n${lines.map((line) => `  ${line}`).join("\n")}` : ` ${lines[0]}`;
      return `${/^[\w.-]+$/.test(name) ? name : JSON.stringify(name)}:${text}`;
    })
    .join("\n");
}

/**
 * Names what the user would allow for good by allowing calls like this one.
 *
 * @param plugin - the plugin
 * @param tool - the name of the tool
 * @param input - its parameters
 * @returns the name, or undefined when every call has to be looked at: a command or code is another one each time, and what stands in
 *   the place of a tool of pi could read or write any file
 */
function lasting({ name }: Plugin, tool: string, input: Record<string, unknown>): string | undefined {
  if (OF_PI.includes(tool) || commandsIn(input).length) return undefined;
  let what: string | undefined = tool;
  if (name === GATEWAY) {
    // A text in the place of the parameters could hide a command from the line above.
    if (typeof input.args === "string") return undefined;
    // Allowing the gateway itself would allow every tool behind it, so the one that is called is named.
    if (modeOf(input) === "tool") what = `${tool}: ${input.server ? `${input.server}/` : ""}${input.tool}`;
    else if (tool === "mcp") what = undefined;
  }
  return isToolName(what) ? what : undefined;
}

/**
 * Judges a call of a tool that a plugin brought.
 *
 * @param plugin - the plugin
 * @param tool - the name of the tool
 * @param input - its parameters
 * @param work - who calls it and where
 * @returns why the call is refused or has to be allowed first, or undefined when it may run
 */
// TEST:plugins.test.ts[judge]
export function judgePlugin(plugin: Plugin, tool: string, input: Record<string, unknown>, work: Work): Verdict | undefined {
  if (Object.hasOwn(plugin.free, tool)) return plugin.free[tool]!(input, work);
  const code = plugin.name === GATEWAY ? codeBehind(tool, input) : undefined;
  const found = code && execute(code.args, work);
  if (code?.certain || (found && "refuse" in found)) return found;
  // The code itself was judged above, in its own language. Whatever stands beside it is looked at like in any other call.
  const beside = code && [code.args === input ? undefined : { ...input, args: undefined }, { ...code.args, code: undefined }];
  const commands = commandsIn(beside ?? [input, writtenArgs(input)]);
  // A plugin may put its own tool in the place of one of pi. What is refused there stays refused. Only the names of its parameters may be
  // others: the call is asked about like any of a plugin, and the checks below look at every text in it. A command has to be found, or nobody would look for a push in it.
  if (OF_PI.includes(tool)) {
    const verdict = judge(tool, input, work, tool !== "bash" || commands.some((text) => text.trim()));
    if (verdict && "refuse" in verdict) return verdict;
  }
  // Nobody can allow a push, so a tool that runs commands must not bring one before somebody who might.
  for (const text of commands) {
    const refuse = refusedCommand(text, work);
    if (refuse) return { refuse };
  }
  if (plugin.name === GATEWAY) {
    if (tool === "mcp" && Object.keys(input).every((key) => LOOKING_UP.has(key))) return undefined;
    const tried = triesOut(tool, input, work);
    if (tried) return tried.verdict;
  }
  const reached = reaches(input, work);
  if (reached && "refuse" in reached) return reached;
  const name = work.allowed && lasting(plugin, tool, input);
  if (name && work.allowed?.tools[plugin.id]?.includes(name)) return undefined;
  const ask: Ask = {
    ...unclear(`${tool} belongs to the plugin ${plugin.name}, and nobody tried it with these rules.${reached ? ` ${reached.ask}` : ""}`, work),
    ...(reached ? { near: true } : {}),
  };
  return name ? { ...ask, always: [{ plugin: plugin.id, tool: name }] } : together([ask, found]);
}

/**
 * Finds the code that a call of the gateway hands to context-mode. It is judged like a direct call of that tool.
 *
 * @param tool - the name of the tool that is called
 * @param input - its parameters
 * @returns the parameters for the tool, and whether it is certain that they go there and nothing stands beside them; undefined for any other
 *   call and for one that cannot be read
 */
// TEST:plugins.test.ts[gateway code]
function codeBehind(tool: string, input: Record<string, unknown>): { args: Record<string, unknown>; certain: boolean } | undefined {
  const through = tool === "mcp" || modeOf(input) === "tool";
  if (through && modeOf(input) !== "tool") return undefined;
  const server = tool === "mcp" ? input.server : /^mcp__(.+)$/.exec(tool)?.[1];
  const name = (through ? `${server ? `${server}__` : ""}${input.tool}` : tool).replace(/\W/g, "_");
  const args = !through ? input : typeof input.args === "string" ? writtenArgs(input) : input.args;
  if (!RUNS_CODE.test(name) || typeof args !== "object" || args === null || Array.isArray(args)) return undefined;
  const known = ["language", "code", "file", "intent", "summary", "background", "timeoutMs"];
  const beside = (through && Object.keys(input).some((key) => !["tool", "server", "args"].includes(key))) || Object.keys(args).some((key) => !known.includes(key));
  // Without a server the gateway looks for the tool itself, and another server can have one of the same name.
  const named = through ? String(server).replace(/\W/g, "_") === "context_mode" : name.includes("context_mode");
  return { args: args as Record<string, unknown>, certain: named && !beside };
}

/**
 * Finds the tool behind a call of the gateway.
 *
 * @param tool - the name of the tool that is called: there is one for all servers and one for each
 * @param input - its parameters
 * @returns the tool as pi names it and what it is called with; nothing when the call does something else, does not name the server, so
 *   that nobody saw where it goes, or cannot be read
 */
// TEST:plugins.test.ts[handed on, repeat]
function behind(tool: string, input: Record<string, unknown>): { tool: string; args: unknown } | undefined {
  if (modeOf(input) !== "tool") return undefined;
  const server = tool === "mcp" ? input.server : /^mcp__(.+)$/.exec(tool)?.[1];
  if (!server) return undefined;
  const args = input.args ?? {};
  try {
    // A copy, because the plugin gets the same object.
    return { tool: `mcp__${server}__${input.tool}`.replace(/\W/g, "_"), args: typeof args === "string" ? JSON.parse(args) : structuredClone(args) };
  } catch {
    return undefined;
  }
}

/**
 * Tells whether a device is a simulator of Xcode or an emulator of Android on this computer. A real iPhone can have an id of the same form,
 * so the one of a simulator has to be there.
 *
 * @param device - the id that a call names
 */
function isSimulator(device: unknown): boolean {
  if (typeof device !== "string") return false;
  if (/^emulator-\d+$/.test(device)) return true;
  return /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i.test(device) && existsSync(join(homedir(), "Library/Developer/CoreSimulator/Devices", device));
}

/**
 * Judges a call with which an agent tries out an app in a simulator. Such a device is there for tests, and one app takes hundreds of taps.
 *
 * @param tool - the name of the tool, or that of the gateway
 * @param input - its parameters
 * @param work - who calls it and where
 * @returns what stands against it, if anything; undefined when it is another call, which is judged like any
 */
// TEST:plugins.test.ts[simulator]
function triesOut(tool: string, input: Record<string, unknown>, work: Work): { verdict?: Verdict } | undefined {
  // The commander itself does not do the work of an agent.
  if (work.allowed) return undefined;
  const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  const through = tool === "mcp" || modeOf(input) === "tool";
  if (through && Object.keys(input).some((key) => !["tool", "server", "args"].includes(key))) return undefined;
  const call = through ? behind(tool, input) : { tool, args: input };
  // The gateway also takes the name of a tool with that of its server before it.
  const first = /^mcp__mobile_mcp__(?:mobile_mcp_)?(mobile_\w+)$/.exec(call?.tool ?? "")?.[1];
  if (!first || !isRecord(call!.args)) return undefined;
  /** Judges one step. */
  const step = (name: unknown, args: Record<string, unknown>): { verdict?: Verdict } | undefined => {
    if (name === "mobile_list_available_devices") return {};
    if (!isSimulator(args.device) || commandsIn(args).length) return undefined;
    // Where a path without its beginning leads only the server knows.
    if (name === "mobile_save_screenshot" && typeof args.saveTo === "string" && isAbsolute(args.saveTo)) {
      return { verdict: judge("write", { path: args.saveTo }, work) };
    }
    return ON_SCREEN.has(String(name)) ? {} : undefined;
  };
  if (first !== BATCH) return step(first, call!.args);
  const { device, steps, stopOnError: _stop, listElementsAtEnd: _list, ...more } = call!.args;
  if (!isSimulator(device) || !Array.isArray(steps) || Object.keys(more).length) return undefined;
  const judged = steps.map((each) => {
    if (!isRecord(each) || Object.keys(each).some((key) => !["name", "arguments"].includes(key))) return undefined;
    if (each.name === "delay") return {};
    // A step can name another device.
    return isRecord(each.arguments ?? {}) ? step(each.name, { device, ...(each.arguments as object) }) : undefined;
  });
  return judged.every((each) => each !== undefined) ? { verdict: together(judged.map(({ verdict }) => verdict)) } : undefined;
}

/**
 * Finds the devices that a call names, however deep they stand: a list of steps can name one for each, and the gateway takes the
 * parameters of its tool as an object or as a text.
 *
 * @param input - the parameters of a tool that a plugin brought
 * @returns the full names of their locks, each once
 */
// TEST:plugins.test.ts[devices]
export function devicesOf(input: Record<string, unknown>): string[] {
  const found = new Set<string>();
  const look = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    for (const [name, each] of Object.entries(value)) {
      if (name === "device" && typeof each === "string" && each) found.add(deviceLock(each));
      look(each);
    }
  };
  look(input);
  if (typeof input.args === "string") {
    try {
      look(JSON.parse(input.args));
    } catch {
      // The gateway cannot read it either.
    }
  }
  return [...found];
}

/**
 * Tells which further calls could be allowed together with one. Trying out an app takes dozens of small steps, and a question about each
 * of them costs more than it protects from. So it is offered only for a call that names a device and has nothing but plain values: a list
 * of steps or an object can hold anything. A call belongs to the same row when this function gives the same for it.
 *
 * @param plugin - the plugin of the tool
 * @param tool - the name of the tool
 * @param input - its parameters
 * @returns what the calls have in common, or undefined when every call has to be looked at
 */
// TEST:plugins.test.ts[repeat], worker.test.ts[further]
export function repeatOf(plugin: Plugin, tool: string, input: Record<string, unknown>): Repeat | undefined {
  // Those have a check of their own, and what stands in the place of a tool of pi could reach any file.
  if (Object.hasOwn(plugin.free, tool) || OF_PI.includes(tool)) return undefined;
  const through = plugin.name === GATEWAY && (tool === "mcp" || modeOf(input) === "tool");
  // Something beside the three known parameters of the gateway would not be compared.
  if (through && Object.keys(input).some((key) => !["tool", "server", "args"].includes(key))) return undefined;
  const call = through ? behind(tool, input) : { tool, args: input };
  if (!call || typeof call.args !== "object" || call.args === null || Array.isArray(call.args)) return undefined;
  const args = call.args as Record<string, unknown>;
  if (typeof args.device !== "string" || !args.device || commandsIn(args).length) return undefined;
  if (Object.values(args).some((value) => typeof value === "object" && value !== null)) return undefined;
  return { tool: call.tool, same: Object.fromEntries(Object.entries(args).filter(([name]) => !LOOSE.has(name))) };
}

/**
 * Knows which calls of the gateway were allowed. The gateway hands such a call on to the tool that it names, and pi asks about that one as
 * well, so without this everybody would have to allow the same step twice.
 */
// TEST:plugins.test.ts[handed on], worker.test.ts[gateway], extension.test.ts[gateway]
export class HandedOn {
  /** The tool that may follow and its parameters, by the id of the call that was allowed. */
  #open = new Map<string, { tool: string; args: unknown }>();

  /**
   * Notes that a call was allowed. Only one that names the server and the tool counts: without the server nobody saw where it goes.
   *
   * @param plugin - the plugin of the tool
   * @param id - the id of the call
   * @param tool - the name of the tool
   * @param input - its parameters
   */
  allow(plugin: Plugin, id: string, tool: string, input: Record<string, unknown>): void {
    const step = plugin.name === GATEWAY ? behind(tool, input) : undefined;
    if (step) this.#open.set(id, step);
  }

  /**
   * Tells whether a call is the step that was allowed already. That counts once, and only for the same tool with the same parameters.
   *
   * @param plugin - the plugin of the tool
   * @param parent - the id of the call that made this one, as pi names it; missing for a call of the model
   * @param tool - the name of the tool
   * @param input - its parameters
   * @returns whether nobody has to be asked
   */
  covers(plugin: Plugin, parent: string | undefined, tool: string, input: Record<string, unknown>): boolean {
    const open = parent === undefined ? undefined : this.#open.get(parent);
    if (!open || plugin.name !== GATEWAY || open.tool !== tool || !isDeepStrictEqual(open.args, input)) return false;
    return this.#open.delete(parent!);
  }

  /** @param id - the id of a call that is over */
  over(id: string): void {
    this.#open.delete(id);
  }
}
