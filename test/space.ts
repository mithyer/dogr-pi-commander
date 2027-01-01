// The extension of the commander in a space with stand-ins for pi, the backend, the agents and the user.

import assert from "node:assert/strict";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import commander from "../extensions/commander.ts";
import { OURS, declaredBy } from "../src/ask.ts";
import { claimSpace } from "../src/claim.ts";
import { handOver } from "../src/launch.ts";
import { openScope } from "../src/scope.ts";
import { crewRig, until } from "./fixture.ts";

/**
 * Loads the extension into a stand-in for pi and returns what it registered.
 *
 * @param foreign - the names and files of tools that others brought
 * @param askWait - how long a call waits for an answer that may come later, in milliseconds
 */
export function load(foreign: [string, string][] = [], askWait?: number) {
  const handlers = new Map<string, (event: any, ctx?: any) => Promise<any>>();
  const tools = new Map<string, any>();
  const commands = new Map<string, any>();
  const sent: string[] = [];
  /** The facts beside each line, for the window of the commander. */
  const details: any[] = [];
  /** How each message was sent: whether it starts a turn. */
  const options: any[] = [];
  /** Each message whole, as pi gets it. */
  const messages: any[] = [];
  /** The models the commander itself was switched to. */
  const models: string[] = [];
  commander({
    // Like pi, which calls every handler of an event.
    on: (name: string, handler: any) => {
      const before = handlers.get(name);
      handlers.set(name, before ? async (event, ctx) => (await before(event, ctx), handler(event, ctx)) : handler);
    },
    setModel: async ({ provider, id }: any) => (models.push(`${provider}/${id}`), true),
    setThinkingLevel: () => {},
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerCommand: (name: string, command: any) => commands.set(name, command),
    getThinkingLevel: () => "low",
    getAllTools: () => [...foreign.map(([name, path]) => ({ name, sourceInfo: { source: "cli", path } })), ...[...tools.keys()].map((name) => ({ name, sourceInfo: { source: "cli", path: "/made-up/commander.ts" } }))],
    sendMessage: (message: any, how?: any) => (messages.push(message), options.push(how), details.push(message.details), sent.push(message.content)),
  } as any, askWait);
  return { handlers, tools, commands, sent, options, details, messages, models };
}

/** Writes the models of each role as templates in its places, in the order main, backup, and for the debugger's B main2, backup2. */
function inFile({ roles = {}, limits = {} }: Parameters<typeof inSpace>[1]) {
  const templates: object[] = [];
  const seats = Object.entries(roles).map(([role, choices]) => {
    // The debugger's list is read as A, B, A's backup, B's backup, so that two models are its two main ones.
    const places = role === "debugger" ? ["main", "main2", "backup", "backup2"] : ["main", "backup"];
    const ids = choices.map((choice) => `m${templates.push({ id: `m${templates.length + 1}`, ...choice })}`);
    return [role, Object.fromEntries(ids.map((id, at) => [places[at], id]))];
  });
  return { templates, roles: Object.fromEntries(seats), limits };
}

/**
 * Opens the extension in a space it holds, with stand-ins for the backend, the agents and the user. With `hidden` the backend cannot
 * answer when the session begins, until `show` is called. With `backend` the terminal of the commander belongs to that backend.
 * `askWait` is as for {@link load}.
 */
export async function inSpace(t: TestContext, settings: { roles?: Record<string, { model: string; thinking?: string }[]>; limits?: object }, { hidden = false, backend = "herdr", askWait }: { hidden?: boolean; backend?: string; askWait?: number } = {}) {
  const r = crewRig(t);
  if (backend === "dogr-backend") {
    delete r.env.HC_TERMINAL_ID;
    delete r.env.HC_TERMINAL_SOCKET;
    Object.assign(r.env, { DGRN_TERMINAL_ID: "t1", DGRN_TERMINAL_SOCKET: "/made-up/dogr.sock" });
  }
  const file = join(r.dir, "settings.json");
  writeFileSync(file, JSON.stringify(inFile(settings)));
  const scope = await openScope(r.env);
  await claimSpace(scope.claimDoc(), { terminal: "t1", pid: process.pid, token: "made-up", since: 1 }, async () => false);
  const before = { ...process.env };
  // The tests may themselves run in a terminal of the other backend, so the backend is named.
  Object.assign(process.env, r.env, handOver(scope.home, "made-up"), { DOGR_COMMANDER_CONFIG: file, DOGR_COMMANDER_BACKEND: backend });
  // Else the tasks of the test would lie in the real state folder of whoever has set this.
  delete process.env.XDG_STATE_HOME;
  // Registered at once, so that a test whose setting up fails does not leave the variables to the next one.
  t.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
    Object.assign(process.env, before);
  });
  const pi = load([], askWait);
  const asked: string[] = [];
  /** The whole text of every question and menu. */
  const texts: string[] = [];
  /** What was shown to the user beside the questions, and what the footer said. */
  const notified: string[] = [];
  const statuses: string[] = [];
  /** The menus that were shown, each with what could be picked. */
  const menus: string[][] = [];
  /** What the user answers: `confirm` to every yes-or-no question, `picks` to the menus in their order. `idle`: whether the model is at rest. */
  const user = { confirm: true, picks: [] as string[], idle: true };
  // The stand-in of dgrs cannot start the last one.
  const known = ["own/model", "a/one", "a/two", "made-up/norun"].map((name) => ({ provider: name.split("/")[0]!, id: name.split("/")[1]! }));
  /** What the call before told the window about the question that comes next. */
  let declared: string | undefined;
  /** Notes a question. Every one has to be declared, or no phone could answer it. */
  const question = (title: string) => {
    const before = { type: "extension_ui_request", method: "setStatus", statusKey: OURS, statusText: declared };
    assert.equal(declaredBy(before, { title }).ours, true, "the window was not told what this question is");
    declared = undefined;
  };
  const ctx = {
    cwd: r.dir,
    isIdle: () => user.idle,
    model: known[0],
    modelRegistry: {
      find: (provider: string, id: string) => known.find((model) => model.provider === provider && model.id === id),
      hasConfiguredAuth: () => true,
      getAvailable: () => known,
    },
    ui: {
      notify: (text: string) => notified.push(text),
      setStatus: (key: string, text: string) => void (key === OURS ? (declared = text) : statuses.push(text)),
      confirm: async (title: string, text: string) => (question(title), asked.push(title), texts.push(text), user.confirm),
      select: async (title: string, options: string[]) => (question(title), texts.push(title), menus.push(options), options.find((option) => option.startsWith(user.picks[0] ?? "?") && user.picks.shift())),
    },
  };
  const world = join(r.dir, "world.json");
  if (hidden) renameSync(world, `${world}.away`);
  const show = () => renameSync(`${world}.away`, world);
  await pi.handlers.get("session_start")!({}, ctx);
  t.after(() => pi.handlers.get("session_shutdown")!({}));
  const call = async (name: string, params: object = {}): Promise<string> => (await pi.tools.get(name).execute("1", params, undefined, undefined, ctx)).content[0].text;
  const start = (role: string, instruction: string, more: object = {}) => call("agent_start", { role, title: "made-up", instruction, ...more });
  return { ...pi, r, scope, file, ctx, user, asked, texts, menus, notified, statuses, show, call, start };
}

/**
 * Has the user of a space answer only when the test says so.
 *
 * @param space - the space, opened with a short `askWait`
 * @returns what answers the newest question and waits until the model hears of it; with `heard` false it waits a moment in which it may not
 */
export function answersLater({ ctx, sent }: Pick<Awaited<ReturnType<typeof inSpace>>, "ctx" | "sent">): (yes: boolean, heard?: boolean) => Promise<void> {
  const open: ((yes: boolean) => void)[] = [];
  const { confirm } = ctx.ui;
  ctx.ui.confirm = async (...words) => (await confirm(...words), new Promise<boolean>((resolve) => open.push(resolve)));
  return async (yes, heard = true) => {
    const before = sent.length;
    open.at(-1)!(yes);
    if (!heard) return new Promise((resolve) => setTimeout(resolve, 20));
    await until(() => sent.slice(before).some((line) => (yes ? /was answered with yes/ : /The user said no to this/).test(line)));
  };
}
