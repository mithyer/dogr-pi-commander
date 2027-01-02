// The samples in contracts/ against the code that writes and reads the same data. Other programs test their readers with these files, so
// what fails here would fail there. contracts/README.md says how a sample is added; one that was published is never changed.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Claim, SpaceTaken, claimSpace, holdsSpace, releaseSpace } from "../src/claim.ts";
import type { AgentFacts } from "../src/crew.ts";
import { ASK_FILE, type Ask, type AskDocument, AskFile, type Change, type How, type Move, type OpenRenewal } from "../src/phone.ts";
import type { Asked } from "../src/questions.ts";
import { type Why, parseReply } from "../src/reply.ts";
import { ROLES } from "../src/roles.ts";
import { SpaceScope } from "../src/scope.ts";
import { type Note, type Report, TaskFolder, tasksPlace } from "../src/tasks.ts";
import { Talk } from "../src/ui/talk.ts";
import { ALWAYS, NO, YES } from "../src/unattended.ts";
import { factsOf } from "../src/world.ts";
import { pane, rig, until, world } from "./fixture.ts";
import { inSpace } from "./space.ts";

/** Reads a file of samples. */
const read = (name: string): any => JSON.parse(readFileSync(new URL(`../contracts/${name}.json`, import.meta.url), "utf8"));

const claims = read("claims");
const ask = read("ask");
const reply = read("reply");
const news = read("agent-news");
const labels = read("labels");

/**
 * Samples, as `<file>/<name>`, from before a field was added that is always written now. They stay for the readers that are out, so what
 * they hold still has to be written, beside whatever came later.
 */
const OUTGROWN: string[] = [
  // `version`, since 0.9.63: see "nothing, with the version".
  ...["nothing", "buttons", "buttons beside the work", "buttons of a plugin", "form", "form put aside", "local", "how questions ended", "what became of requests"].map((name) => `ask/${name}`),
];

/** Compares what the code writes with a sample. */
function same(file: string, name: string, actual: unknown, sample: unknown): void {
  const compare: typeof assert.deepEqual = OUTGROWN.includes(`${file}/${name}`) ? assert.partialDeepStrictEqual : assert.deepEqual;
  compare(actual, sample, `${file}/${name}: dgrm writes something else now:\n${JSON.stringify(actual, undefined, 2)}`);
}

/** Checks that each sample has its test and the other way around. */
const complete = (samples: object, tested: object) => assert.deepEqual(Object.keys(tested).sort(), Object.keys(samples).sort());

/** A value with the type in place of everything that is no object or list. */
const shape = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(shape) : typeof value === "object" && value ? Object.fromEntries(Object.entries(value).map(([key, each]) => [key, shape(each)])) : typeof value;

/** A space whose `dgrs` holds this document, and what was written into it. */
function backend(space: string, value: unknown = null) {
  const doc = { version: 1, value };
  const names = new Set<string>();
  const run = async ([, what, name, ...more]: string[]) => {
    names.add(name!);
    if (what === "set") Object.assign(doc, { version: doc.version + 1, value: JSON.parse(more[more.indexOf("--value") + 1]!) });
    return { result: { ...doc } };
  };
  return { doc, names, claims: new SpaceScope(run, { machine: "local", space }, "t1", "made-up").claimDoc() };
}

test("claims: they are written as in the samples, in the document that the readers follow", async () => {
  for (const [name, sample] of Object.entries<any>(claims.samples)) {
    const { doc, names, claims: mine } = backend("sp-home");
    // Somebody was there and left, so that the document is written also when nobody holds a space.
    const old: Claim = { terminal: "t0", pid: 1, token: "made-up-old", since: 0 };
    await claimSpace(mine, old, async () => true);
    await releaseSpace(mine, old.token);
    for (const [space, claim] of Object.entries<Claim>(sample.spaces)) await claimSpace({ ...mine, space }, claim, async () => true);
    same("claims", name, doc.value, sample);
    assert.deepEqual([...names], [claims.document]);
  }
});

test("claims: the samples are read", async () => {
  for (const sample of Object.values<any>(claims.samples)) {
    const spaces = Object.entries<Claim>(sample.spaces);
    for (const [space, { token, terminal }] of spaces) {
      const { claims: mine } = backend(space, sample);
      assert.equal(await holdsSpace(mine, token), true);
      await assert.rejects(claimSpace(mine, { terminal: "t0", pid: 1, token: "made-up-new", since: 0 }, async () => true), (error) => error instanceof SpaceTaken && error.message.includes(terminal));
    }
    if (!spaces.length) assert.equal(await holdsSpace(backend("sp-home", sample).claims, ""), false);
  }
});

test("claims: the start command writes such a claim, with a window and without one", async (t) => {
  const program = fileURLToPath(new URL("../bin/dgrm.js", import.meta.url));
  const fake = fileURLToPath(new URL("fake-rpc-pi.mjs", import.meta.url));
  for (const [name, inTerminal] of [["with a window", true], ["without a window", false]] as const) {
    const r = rig();
    const pi = join(r.dir, "pi");
    writeFileSync(pi, `#!/bin/sh\n[ "$1" = --version ] && echo 1.11.0 && exit\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 });
    // Never the settings, the plugins and the state of the person who runs the test.
    const own = { DOGR_COMMANDER_CONFIG: join(r.dir, "settings.json"), PI_CODING_AGENT_DIR: join(r.dir, "agent"), XDG_STATE_HOME: join(r.dir, "state") };
    const env = { ...r.env, ...own, ...(inTerminal ? { DOGR_PI: pi, TERM: "xterm-256color" } : {}) } as NodeJS.ProcessEnv;
    // Node.js has no way to open a terminal.
    const words = inTerminal ? ["python3", "-c", "import pty, sys; pty.spawn(sys.argv[1:])", process.execPath, program] : [process.execPath, program];
    const child = spawn(words[0]!, words.slice(1), { env, stdio: ["pipe", "ignore", "ignore"] });
    const ended = new Promise((resolve) => child.on("close", resolve));
    // Also when the test fails before it ends them itself: the stand-in for pi waits for this file.
    const end = () => {
      child.kill();
      writeFileSync(join(r.dir, "stop"), "0");
      return ended;
    };
    t.after(async () => {
      await end();
      r.remove();
    });
    const file = join(r.dir, `doc-${claims.document}.json`);
    // The stand-in for dgrs does not replace its file in one step.
    const written = await until(() => {
      try {
        return JSON.parse(readFileSync(file, "utf8")).value;
      } catch {
        return undefined;
      }
    });
    await end();
    assert.deepEqual(shape(written), shape(claims.samples[name]), name);
    assert.equal(written.spaces["sp-home"].terminal, "t1");
    if (inTerminal) assert.ok(existsSync(written.spaces["sp-home"].folder));
  }
});

/** The time in the samples, and the token of the claim in them. */
const AT = 1_798_000_000_000;
const TOKEN: string = ask.samples.nothing.token;

/** The version that runs in the samples. */
const RUNS: string = ask.samples["nothing, with the version"].version;

/** The form of the ids that dgrm and Collie make. */
const ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

/** Tells which id of a sample stands for which random one, by the places where they are. */
function idsOf(actual: any, sample: any, found = new Map<string, string>()): Map<string, string> {
  if (typeof actual === "string" && typeof sample === "string") {
    if (actual.match(ID)?.[0] === actual && !found.has(actual)) found.set(actual, sample);
  } else if (actual && sample && typeof actual === "object" && typeof sample === "object") {
    for (const key of Object.keys(actual)) idsOf(actual[key], sample[key], found);
  }
  return found;
}

/** Puts other ids into a value. */
const withIds = (value: unknown, ids: Map<string, string>) => JSON.parse(JSON.stringify(value).replace(ID, (id) => ids.get(id) ?? id));

/** The window of a commander with its question file, and a phone that answers. */
function desk(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-contracts-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = new AskFile(dir, TOKEN, () => AT, undefined, RUNS);
  let open: Ask[] = [];
  let change: Change = {};
  const moves: Move[] = [];
  let requests = 0;
  const document = (): AskDocument => JSON.parse(readFileSync(join(dir, ask.file), "utf8"));
  /** Shows these questions, the one on top first. */
  const show = (...asks: Ask[]) => file.show((open = asks), change.renewal);
  /** A newer version is installed, or the change to it goes on. */
  const renewal = (next: Omit<OpenRenewal, "version">) => {
    change = { renewal: { version: reply.samples.restart.renew, ...next }, underWay: next.step !== "offered" };
    show(...open);
  };
  /** Puts a request there, by default as a file with this text, and lets the window look. An answer ends the question on top. */
  const send = (text: string, put: (path: string) => void = (path) => writeFileSync(path, text)) => {
    const id = `00000000-0000-4000-9000-${String(++requests).padStart(12, "0")}`;
    put(join(dir, reply.file.replace("<request>", id)));
    file.look(
      () => open,
      (move, request) => {
        moves.push(move);
        if (move.kind === "renew" && !change.underWay) renewal({ step: "trying" });
        if (move.kind === "touch" || move.kind === "renew") return;
        const [top] = open;
        open = open.slice(1);
        file.ended(top!.about, { how: "phone", request, ...(move.kind === "card" ? { button: move.button } : {}) });
      },
      () => change,
    );
    return document().replies?.at(-1);
  };
  return { file, document, show, renewal, send, moves };
}

type Desk = ReturnType<typeof desk>;

/** A question with buttons; `ours` tells it from one of a plugin. */
const card = (title: string, message: string, buttons: string[], ours = true): Extract<Ask, { kind: "card" }> => ({
  kind: "card",
  about: { title, message, choices: buttons.map((label) => ({ label })), ...(ours ? { ours } : {}) },
});

const push = () => card("Push the branch made-up/export?", "Two commits go to origin.", [YES, NO]);

/** The questions of the commander in the samples. */
const FORM: Asked[] = [
  {
    topic: "format",
    question: "Which format does the export have?",
    background: "The made-up report is opened in a spreadsheet.",
    options: [
      { label: "CSV", what: "One plain file.", pros: ["Every program opens it"], cons: ["No colors"], recommended: "It is enough for a spreadsheet." },
      { label: "PDF", what: "A page to print.", pros: [], cons: ["Nobody can calculate with it", "It takes longer"] },
    ],
  },
  {
    topic: "columns",
    question: "Which columns are in it?",
    several: true,
    options: [
      { label: "Date", what: "The day of each entry.", pros: ["Can be sorted"], cons: [] },
      { label: "Note", what: "The text of each entry.", pros: [], cons: [] },
    ],
  },
];
const form = (about: Asked[], aside = false): Extract<Ask, { kind: "form" }> => ({ kind: "form", about, aside });

/** A request with these fields in place of the usual ones. */
const request = (fields: object): string => JSON.stringify({ schema: reply.samples.button.schema, at: AT, token: TOKEN, button: 0, ...fields });

/** What happens in the window for each sample of `ask.json`. */
const ASKED: Record<string, (at: Desk) => void> = {
  nothing: ({ show }) => show(),
  buttons: ({ show }) => show({ ...card("made-up: note", "The commander wants to use a tool of a plugin.", [ALWAYS, YES, NO]), answersAt: AT + 300_000, answersWith: 1 }),
  "buttons beside the work": ({ show }) => show({ ...card("Landing", "The commander goes on with other work, and the user has put this question aside.", [YES, NO]), aside: true }),
  "buttons of a plugin": ({ show }) => show(card("Go on?", "A plugin asks this by itself.", [YES, NO], false)),
  form: ({ show }) => show({ ...form(FORM), answersAt: AT + 300_000 }),
  "form put aside": ({ show }) => show(form(FORM, true)),
  local: ({ show }) => show({ kind: "local", about: {} }),
  "how questions ended": ({ file, show, send, document }) => {
    // The compiler asks for every way there is.
    const ends: Record<How, () => void> = {
      computer: () => file.ended(ending(), { how: "computer", button: 1 }),
      phone: () => assert.equal((ending(), send(request({ ask: document().open!.id })))?.outcome, "taken"),
      alone: () => file.ended(ending(), { how: "alone", button: 0 }),
      replaced: () => (show(form(FORM)), show(form(FORM.slice(1)))),
      gone: () => show(),
    };
    /** Asks something that is about to end. */
    const ending = () => {
      const one = push();
      show(one);
      return one.about;
    };
    for (const end of Object.values(ends)) end();
  },
  "what became of requests": ({ show, send, document }) => {
    show(push());
    const closed = document().open!.id;
    assert.equal(send(request({ ask: closed }))?.outcome, "taken");
    const below = form(FORM);
    show(below);
    const covered = document().open!.id;
    show(card("made-up: note", "The commander wants to use a tool of a plugin.", [ALWAYS, YES, NO]), below);
    const { id } = document().open!;
    const refused: Record<Exclude<Why, "open" | "none">, Parameters<typeof send>> = {
      file: ["", (path) => symlinkSync("made-up", path)],
      large: [" ".repeat(64 * 1024 + 1)],
      schema: [request({ schema: "dogr-pi-commander.reply/0", ask: id })],
      invalid: ["{"],
      token: [request({ token: "made-up-old", ask: id })],
      late: [request({ at: AT - 60_000, ask: id })],
      closed: [request({ ask: closed })],
      covered: [request({ ask: covered })],
      unknown: [request({ ask: "made-up" })],
      computer: [request({ ask: id })],
      unfit: [request({ ask: id, button: 3 })],
    };
    for (const [why, sent] of Object.entries(refused)) assert.equal((send(...sent) as { why?: Why }).why, why);
  },
  "nothing, with the version": ({ show }) => show(),
  "a newer version is installed": ({ renewal }) => renewal({ step: "offered" }),
  "a newer version is being installed": ({ renewal }) => renewal({ step: "installing" }),
  "a newer version is tried out": ({ renewal }) => renewal({ step: "trying" }),
  "the restart waits for the commander": ({ renewal }) => renewal({ step: "waiting" }),
  "a newer version does not start": ({ renewal }) => renewal({ step: "offered", failed: "check" }),
  "the change to a newer version failed": ({ renewal }) => renewal({ step: "offered", failed: "restart" }),
  "what became of requests to restart": ({ show, renewal, send }) => {
    const restart = () => send(JSON.stringify(reply.samples.restart));
    restart();
    renewal({ step: "offered" });
    show(push());
    restart();
    show();
    restart();
    // Under way already.
    restart();
  },
};

test("ask.json: every question, its end and the receipts are written as in the samples", (t) => {
  assert.equal(ask.file, ASK_FILE);
  complete(ask.samples, ASKED);
  for (const [name, happens] of Object.entries(ASKED)) {
    const at = desk(t);
    happens(at);
    const [actual, sample] = [at.document(), ask.samples[name]];
    const ids = idsOf(actual, sample);
    assert.equal(new Set(ids.values()).size, ids.size, `${name}: two ids of dgrm are one in the sample`);
    same("ask", name, withIds(actual, ids), sample);
    // Nothing else may have come to an outgrown one.
    const { version, ...others } = withIds(actual, ids);
    assert.equal(version, RUNS);
    if (!("version" in sample)) assert.deepEqual(others, sample, name);
  }
});

/** For each request: the sample of `ask.json` that it answers, and what the window does. */
const ANSWERED: Record<string, [string, Move]> = {
  button: ["buttons", { kind: "card", button: 1 }],
  answers: ["form", { kind: "form", answers: [{ chosen: ["CSV"] }, { chosen: ["Date", "Note"], own: "The name of who wrote it" }] }],
  "own words, and a question left open": ["form", { kind: "form", answers: [{ chosen: [], own: "Both, in two files" }, { chosen: [] }] }],
  "more time": ["form", { kind: "touch" }],
  restart: ["a newer version is installed", { kind: "renew" }],
};

test("reply: the answers from the phone in the samples are read and carried out", (t) => {
  complete(reply.samples, ANSWERED);
  for (const [name, [question, move]] of Object.entries(ANSWERED)) {
    const sample = reply.samples[name];
    assert.equal(typeof parseReply(Buffer.from(JSON.stringify(sample))), "object", name);
    const { document, send, moves, ...at } = desk(t);
    ASKED[question]!({ document, send, moves, ...at });
    // The sample names the question as the sample of `ask.json` does; here it has a random id.
    const ids = new Map([...idsOf(document(), ask.samples[question])].map(([random, id]) => [id, random]));
    assert.ok("renew" in sample || ids.has(sample.ask), `${name} answers the question "${question}"`);
    assert.equal(send(JSON.stringify(withIds(sample, ids)))?.outcome, "taken", name);
    assert.deepEqual(moves, [move], name);
  }
});

const report = (outcome: Report["outcome"]): Note[] => [{ kind: "report", report: { outcome, summary: "made up" }, at: AT }, { kind: "rest", why: "report", at: AT }];

/** For each piece of news: what the agent notes after it began, what the news means for the user, and whether all but the last note was told. */
const NEWS: Record<string, { notes: Note[]; sense: string; took?: number; cold?: true; known?: true }> = {
  "report: done": { notes: report("done"), sense: "good" },
  "report: rejected": { notes: report("rejected"), sense: "attention" },
  "report: failed": { notes: report("failed"), sense: "bad" },
  "report: question": { notes: report("question"), sense: "attention" },
  "stopped without a report": { notes: [{ kind: "rest", why: "silent" }], sense: "attention" },
  "interrupted, without a goal": { notes: [{ kind: "rest", why: "stopped" }], sense: "plain" },
  "the model failed": { notes: [{ kind: "rest", why: "error", error: "made up" }], sense: "bad" },
  "the user took over": { notes: [{ kind: "user" }, { kind: "rest", why: "unreported" }], sense: "attention" },
  "pi was closed": { notes: [{ kind: "ended" }], sense: "bad" },
  "takes long": { notes: [], sense: "attention", took: 31 * 60_000 },
  "a tool call waits": { notes: [{ kind: "ask", question: { id: 1, tool: "bash", what: "made up", reason: "made up" }, at: AT }], sense: "attention" },
  "from before the commander was opened": { notes: report("done"), sense: "good", cold: true },
  "pi was closed after its work was over": { notes: [...report("done"), { kind: "ended" }], sense: "plain", known: true },
};

test("agent-news: every state of an agent is told as in the samples", async (t) => {
  complete(news.samples, NEWS);
  const { handlers, ctx, messages, r, scope } = await inSpace(t, {});
  /** Writes the files of the agents of these samples, as the commander and the worker extension do. */
  const work = (cold: boolean) => {
    const some = Object.entries(NEWS).filter(([, each]) => (each.cold === true) === cold);
    for (const [name, { notes, took = 0, known }] of some) {
      const { task: id, role, title, thread } = news.samples[name].details;
      const path = join(tasksPlace(r.env, scope.key), id);
      mkdirSync(path, { recursive: true });
      const folder = new TaskFolder(path);
      const now = Date.now();
      folder.save({ id, role, title, folder: r.dir, models: [{ model: "made-up/fake" }], terminal: `t-${id}`, since: now });
      folder.order({ kind: "instruction", text: "made up", at: now, ...(thread ? { thread } : {}) });
      for (const note of [{ kind: "started", pid: process.pid, at: now }, { kind: "took", order: 0, at: now - took }, { kind: "busy", by: "commander" }, ...notes] as Note[]) folder.note(note);
      if (known) folder.markSeen({ notes: folder.notes().length - 1, gone: false });
    }
    return some.length;
  };
  /** The news so far. The conversation is a file, so what is undefined is not there for its readers. */
  const told = () => messages.filter(({ details }) => details?.task).map(({ content: _, ...message }) => JSON.parse(JSON.stringify(message)));
  await handlers.get("session_shutdown")!({});
  const first = work(true);
  await handlers.get("session_start")!({}, { ...ctx, sessionManager: { getBranch: () => [] } });
  assert.equal(told().length, first);
  const all = first + work(false);
  await until(() => told().length >= all);
  for (const [name, sample] of Object.entries<any>(news.samples)) {
    same("agent-news", name, told().find(({ details }) => details.task === sample.details.task), sample);
  }

  // The compiler asks for every state and outcome there is. A run that the user began and that ended is no news.
  const states: Record<AgentFacts["state"], boolean> = { working: true, gone: true, report: true, silent: true, stopped: true, error: true, unreported: true, user: false };
  const outcomes: Record<Report["outcome"], true> = { done: true, rejected: true, failed: true, question: true };
  const has = (key: string) => [...new Set(Object.values<any>(news.samples).flatMap(({ details }) => details[key] ?? []))].sort();
  assert.deepEqual(has("state"), Object.entries(states).flatMap(([state, isNews]) => (isNews ? [state] : [])).sort());
  assert.deepEqual(has("outcome"), Object.keys(outcomes).sort());
});

test("agent-news: the window reads the samples", () => {
  for (const [name, sample] of Object.entries<any>(news.samples)) {
    const talk = new Talk();
    talk.apply({ type: "message_end", message: { role: "custom", content: "made up", ...sample } });
    const entry = talk.entries.at(-1);
    assert.ok(entry?.kind === "news", name);
    const { role, task, title } = sample.details;
    assert.ok(entry.text.startsWith(`${role} ${task} (${title}) `), entry.text);
    assert.equal(entry.sense, NEWS[name]!.sense, name);
  }
});

test("labels: the terminal of an agent gets those of the samples, and is found by them", async (t) => {
  t.mock.method(Date, "now", () => AT);
  const home = { machine: "local", space: "sp-home" };
  for (const [name, sample] of Object.entries<Record<string, string>>(labels.samples)) {
    let words: string[] = [];
    const run = async (args: string[]) => ((words = args), { result: { herdr: { machine: {}, native: "t20" } } });
    const [space, role, task] = [sample["herdr.space"]!, sample["dogr.role"]!, sample["dogr.task"]!];
    await new SpaceScope(run, home, "t1", "made-up").startAgent(task, role, "/work/app", ["pi"], space);
    const given = words.slice(0, words.indexOf("--")).flatMap((word, at, all) => (all[at - 1] === "--label" ? [word] : []));
    same("labels", name, Object.fromEntries(given.map((each) => [each.slice(0, each.indexOf("=")), each.slice(each.indexOf("=") + 1)])), sample);

    const picture = world();
    const { workspaces } = picture.machines[1]!;
    const tab = { label: "3", panes: [pane("t20", { labels: sample })] };
    const there = workspaces.find(({ id }) => id.native === space);
    if (there) there.tabs.push(tab);
    else workspaces.push({ id: { native: space }, tabs: [tab] });
    const found = factsOf(picture, home, "t1").panes.find(({ terminal }) => terminal === "t20");
    assert.deepEqual([found?.owner, found?.task], ["directed", task], name);
  }
  assert.deepEqual(Object.values<any>(labels.samples).map((each) => each["dogr.role"]).sort(), [...ROLES].sort());
});
