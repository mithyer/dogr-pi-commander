// The lock around agy, the program behind the models of Antigravity. agy is a harness of its own: its tools write files and run commands
// without pi seeing them, and it runs hooks and servers that a repository brings. So it is started through `bin/dgrm-agy.ts`, which takes
// all of that away. What is left are the tools of pi, which agy reaches through the bridge and which our extensions judge as usual.

import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

/** The variable that names the real agy. */
export const REAL_AGY = "DOGR_COMMANDER_AGY";

/** The name under which the bridge offers the tools of pi to agy. */
const SERVER = "pi-bridge";

/** The names of the private homes the bridge makes for agy. */
const PRIVATE_HOME = /^(?:acp|agy)-home-\d+-/;

/** What a hook of agy answers. */
export interface AgyVerdict {
  decision: "allow" | "deny";
  /** What the model reads after a refusal. */
  reason?: string;
}

/** Tells whether a call, as agy describes it, goes to a tool of pi. */
function isOfPi(call: any): boolean {
  // The tools of pi itself (`write`, `bash`, ...) have names of their own for agy, the other ones are reached through one tool. No other
  // server can take such a name: they are all left out, see `lockHome` and `redirect`.
  return call?.name === "call_mcp_tool" ? call.args?.ServerName === SERVER : String(call?.name).startsWith(`mcp_${SERVER}_`);
}

/**
 * Judges a call of a tool for the hook of agy: only the way to the tools of pi is open.
 *
 * @param body - what agy hands to its hook, as JSON
 * @returns the verdict; whatever cannot be read is refused
 */
// TEST:agy.test.ts[verdict]
export function verdictOf(body: string): AgyVerdict {
  let call: any;
  try {
    call = JSON.parse(body)?.toolCall;
  } catch {
    // Refused below.
  }
  if (isOfPi(call)) return { decision: "allow" };
  const reason = `This tool is switched off here. Use the tools of the MCP server ${SERVER}; bridge_tool_info describes them.`;
  return { decision: "deny", reason };
}

/** Puts a text into quotes for the shell. */
const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * Empties the private home of agy of everything the user set up for the own agy (servers, plugins, rules, hooks) and puts our hook in.
 * The gate of the bridge stays as a second lock.
 *
 * @param home - the home the bridge made
 * @param hook - the program and its arguments that answer for {@link verdictOf}
 * @returns an empty folder in it, for agy to work in
 * @throws Error when it is not such a private home: in the user's own one this would delete the user's settings
 */
// TEST:agy.test.ts[home]
export function lockHome(home: string, hook: string[]): string {
  if (!PRIVATE_HOME.test(basename(home))) throw new Error(`${home} is not a private home of the bridge.`);
  const config = join(home, "config");
  const hooksFile = join(config, "hooks.json");
  let found: Record<string, unknown> = {};
  try {
    found = JSON.parse(readFileSync(hooksFile, "utf8"));
  } catch {
    // Without a readable file there is no gate to keep; our own hook refuses more than it does.
  }
  const gate = Object.fromEntries(Object.entries(found).filter(([name]) => name.startsWith(`${SERVER}-gate`)));

  for (const name of readdirSync(config)) {
    const path = join(config, name);
    // A link leads into the user's own folder: only the link may go, never what is behind it.
    if (lstatSync(path).isSymbolicLink()) unlinkSync(path);
    else rmSync(path, { recursive: true });
  }
  rmSync(join(home, "GEMINI.md"), { force: true });

  // agy takes a hook that says nothing for a yes, so the shell says no when the program fails.
  const no = quoted(JSON.stringify({ decision: "deny", reason: "The lock of the commander failed." }));
  const command = `${hook.map(quoted).join(" ")} || echo ${no}`;
  const own = { enabled: true, PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command, timeout: 60 }] }] };
  writeFileSync(join(config, "mcp_config.json"), JSON.stringify({ mcpServers: {} }), { mode: 0o600 });
  writeFileSync(hooksFile, JSON.stringify({ ...gate, "dogr-commander": own }), { mode: 0o600 });

  const empty = join(home, "empty");
  mkdirSync(empty, { recursive: true, mode: 0o700 });
  return empty;
}

/**
 * Changes a message of the bridge to agy: agy is to work in an empty folder, because it runs the hooks and servers it finds in
 * `.agents` of a project. It needs no project: the tools of pi work in the right folder anyway.
 *
 * @param line - one message, a line of JSON
 * @param folder - the empty folder
 * @returns the message for agy, or undefined for a line that is none
 */
// TEST:agy.test.ts[messages]
export function redirect(line: string, folder: string): string | undefined {
  let message: any;
  try {
    message = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof message !== "object" || message === null || Array.isArray(message)) return undefined;
  const { params } = message;
  if (typeof params === "object" && params !== null) {
    if ("cwd" in params) params.cwd = folder;
    delete params.additionalDirectories;
    if (Array.isArray(params.mcpServers)) params.mcpServers = params.mcpServers.filter((server: any) => server?.name === SERVER);
  }
  return JSON.stringify(message);
}

/**
 * Answers agy when it asks for permission to call a tool of pi. After the hook allowed a call agy sometimes asks once more, by a rule of
 * its own, and the bridge says no to everything as long as its gate refuses agy's own tools. The extensions of the commander judge the
 * call afterwards, as they do for any other model.
 *
 * @param line - one message of agy, a line of JSON
 * @returns the answer for agy, or undefined when the message is for the bridge; it refuses what is left
 */
// TEST:agy.test.ts[permission]
export function permit(line: string): string | undefined {
  let message: any;
  try {
    message = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (message?.method !== "session/request_permission" || !isOfPi(message.params?.toolCall)) return undefined;
  // Only for this one call: a permission that lasts could reach further than the call that was looked at.
  const { options } = message.params;
  const once = Array.isArray(options) ? options.find((option: any) => option?.kind === "allow_once") : undefined;
  if (!once) return undefined;
  return JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { outcome: { outcome: "selected", optionId: once.optionId } } });
}

/**
 * Tells what a start of agy is for. Any other start is refused: it would run without the lock.
 *
 * @param args - the arguments the bridge gave
 * @returns `ask` for a question that starts no agent, or the private home for a session
 * @throws Error for everything else
 */
// TEST:agy.test.ts[starts]
export function startOf(args: string[]): "ask" | { home: string } {
  const [first, second, home] = args;
  if (args.length === 3 && first === "acp" && second === "--gemini-dir" && home) return { home };
  const asks = first === "models" || args.at(-1) === "--version" || args.join(" ") === "login --status";
  if (asks) return "ask";
  throw new Error("agy can only be started as a locked session here.");
}
