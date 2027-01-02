// The window of the commander with a stand-in for pi and a terminal in memory.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type ProgramStatus, type Terminal, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { readSettings } from "../src/roles.ts";
import { BRING_BACK, STOP_ALL, STOP_RUN } from "../src/launch.ts";
import { type AskDocument, askFolder } from "../src/phone.ts";
import { SettingsWindow } from "../src/ui/settings.ts";
import { TaskFolder } from "../src/tasks.ts";
import { type Resume, asText, records, runUi } from "../src/ui/run.ts";
import { SEAT_HUES, bold, ink, onBlock, setTerminalColors } from "../src/ui/colors.ts";
import { Buttons } from "../src/ui/buttons.ts";
import { Card, Screen, Transcript, UpdateLine, leftWidth } from "../src/ui/screen.ts";
import { Talk } from "../src/ui/talk.ts";
import { named } from "../src/ui/text.ts";
import { VERSION } from "../src/version.ts";

/** A terminal that keeps what is written to it and lets a test press keys. */
class Memory implements Terminal {
  written = "";
  press: (data: string) => void = () => {};
  columns = 80;
  rows = 30;
  /** Tells the window that the size changed. */
  resized: () => void = () => {};
  readonly kittyProtocolActive = false;
  /** The background it tells when it is asked, as `rrrr/gggg/bbbb`; one that tells nothing has none. */
  background?: string;
  start(onInput: (data: string) => void, onResize: () => void): void {
    this.press = onInput;
    this.resized = onResize;
  }
  write(data: string): void {
    this.written += data;
    if (this.background && data.includes("\x1b]11;?")) {
      const replies = [`\x1b]11;rgb:${this.background}\x07`, "\x1b[?1c"];
      setImmediate(() => replies.forEach((reply) => this.press(reply)));
    }
  }
  stop(): void {}
  async drainInput(): Promise<void> {}
  moveBy(): void {}
  hideCursor(): void {}
  showCursor(): void {}
  clearLine(): void {}
  clearFromCursor(): void {}
  clearScreen(): void {}
  setTitle(): void {}
  setProgress(): void {}
  /** What the window reported about the commander. */
  readonly statuses: ProgramStatus[] = [];
  setProgramStatus(status: ProgramStatus): void {
    this.statuses.push(status);
  }
  /** Everything that was drawn, without colors and positions. */
  get text(): string {
    return stripTerminalSequences(this.written);
  }
}

/** What the start command gives the window when there is no newer version. */
const ALONE: Resume = {
  ...{ argv: ["/opt/dgrm.js"], remember: () => {}, conversations: "/made-up/none", renew: () => {} },
  ...{ newer: () => undefined, published: async () => undefined, install: async () => undefined, tryNewer: async () => undefined },
};

/** Waits until something is true. */
async function until(true_: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500 && !true_(); i++) await sleep(20);
  assert.ok(true_(), what);
}

/**
 * Starts the window over the stand-in, in a terminal with this background, and returns what a test needs.
 *
 * @param packages - the packages in the settings of pi; each `npm:` one is installed
 * @param more - variables for the stand-in
 */
function open(t: TestContext, resume?: Resume, background?: string, packages: string[] = [], more: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-ui-"));
  const terminal = new Memory();
  terminal.background = background;
  const pi = fileURLToPath(new URL("fake-rpc-pi.mjs", import.meta.url));
  // Never the settings of the person who runs the test, nor the extensions in the own pi: they change the settings.
  const settings = join(dir, "settings.json");
  writeFileSync(settings, JSON.stringify({ templates: [{ id: "m1", model: "local/strong", thinking: "high" }] }));
  // The conversation that pi goes on with was held in another folder than the one of this test.
  writeFileSync(join(dir, "session-1.jsonl"), `${JSON.stringify({ type: "session", version: 3, id: "made-up", cwd: "/made-up/shop" })}\n`);
  const agent = join(dir, "pi");
  mkdirSync(agent);
  writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages }));
  for (const name of packages) mkdirSync(join(agent, "npm/node_modules", name.replace("npm:", "")), { recursive: true });
  /** The folder with the tasks of the space. */
  const tasks = join(dir, "tasks");
  // Nor where that person put the line between the two sides.
  const own = { FAKE_DIR: dir, DOGR_COMMANDER_CONFIG: settings, PI_CODING_AGENT_DIR: agent, XDG_STATE_HOME: join(dir, "state") };
  const ended = runUi(process.execPath, [pi], { ...own, ...more }, terminal, resume, tasks, { folder: askFolder(tasks)!, token: "made-up-token" });
  t.after(async () => {
    // Ctrl+D is not taken in the settings. Escape goes one step back, so leave a list, a form and the settings.
    for (let step = 0; step < 3; step++) terminal.press("\x1b");
    terminal.press("\x04");
    await ended;
    rmSync(dir, { recursive: true, force: true });
    // Without a limit a window that does not close would hold the whole run open and never say which test it was.
  }, { timeout: 20_000 });
  /** What the stand-in was told so far. */
  const told = (): any[] => {
    try {
      return readFileSync(join(dir, "rpc.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  const write = (text: string) => {
    for (const key of text) terminal.press(key);
    terminal.press("\r");
  };
  /** The settings as they are now. */
  const saved = () => JSON.parse(readFileSync(settings, "utf8"));
  /** Where the window keeps the line between the two sides. */
  const view = join(dir, "state", "dogr-pi-commander", "window.json");
  /** What is written for the phone now. */
  const phone = (): AskDocument => JSON.parse(readFileSync(join(tasks, "ask.json"), "utf8"));
  return { terminal, ended, told, write, saved, settings, tasks, view, phone };
}

test("window: text goes to pi as text, and what comes back is drawn", async (t) => {
  const { terminal, told, write, ended } = open(t);
  await until(() => told().some((record) => record.type === "get_messages"), "the history is asked for");
  assert.deepEqual(told()[0].args, ["--mode", "rpc"]);
  write("hello");
  await until(() => terminal.text.includes("Heard hello."), "the answer is drawn");
  write("/made-up/notes.md");
  await until(() => terminal.text.includes("Heard /made-up/notes.md."), "a path is a text for the commander");
  assert.deepEqual(told().filter((record) => record.type === "prompt").map((record) => record.message), ["hello", " /made-up/notes.md"]);
  // The head of the conversation names the model that is in use, also after the commander went on with another one.
  assert.match(terminal.text, /██████╗[^]*Commander · dgrm \d[^]*first \(high\) · \/made-up\/shop/);
  assert.ok(!terminal.text.includes("second (high)"));
  write("fail over");
  await until(() => terminal.text.includes("second (high)"), "the head follows the model");
  // Ctrl+D in an empty box ends pi by closing its input.
  terminal.press("\x04");
  assert.equal(await ended, 0);
  assert.equal(told().at(-1).type, "end");
});

test("window: a question needs a button, a moment after it appeared", async (t) => {
  const { terminal, told, write } = open(t);
  await until(() => told().length > 1, "pi listens");
  write("ask");
  await until(() => terminal.text.includes("Switch anyway?"), "the card is drawn");
  const answers = () => told().filter((record) => record.type === "extension_ui_response");
  // Somebody who was typing does not answer it.
  terminal.press("\r");
  await sleep(600);
  assert.deepEqual(answers(), []);
  // Nor does a click beside its window, on the buttons of the conversation for example.
  for (let y = 1; y <= 30; y++) for (const end of ["M", "m"]) terminal.press(`\x1b[<0;2;${y}${end}`);
  await sleep(100);
  assert.deepEqual(answers(), []);
  assert.ok(!told().some((record) => record.type === "new_session" || record.type === "abort"));
  terminal.press("\x1b[D");
  terminal.press("\r");
  await until(() => terminal.text.includes("Thank you."), "pi was answered");
  assert.deepEqual(answers(), [{ type: "extension_ui_response", id: "q1", confirmed: true }]);
});

test("form: questions of the commander can be put aside, and the answer goes to pi as a text", async (t) => {
  const { terminal, told, write } = open(t);
  await until(() => told().length > 1, "pi listens");
  write("ask me");
  await until(() => terminal.text.includes("It is tomorrow."), "the form is drawn");
  assert.deepEqual(terminal.statuses.at(-1), { app: "dgrm", state: "blocked", kind: "question", message: "When is it done?" });
  await sleep(600);
  terminal.written = "";
  terminal.press("\x1b");
  await until(() => terminal.text.includes("Answer the question (Ctrl+G)"), "a button brings it back");
  // Meanwhile the box is free, and what is said there does not take the question away.
  write("hello");
  await until(() => terminal.text.includes("Heard hello."), "the commander can be talked to");
  terminal.written = "";
  terminal.press("\x07");
  await until(() => terminal.text.includes("It is tomorrow."), "the form is back");
  terminal.press("\r");
  await until(() => terminal.text.includes("Heard My answer:"), "pi got the answer");
  assert.equal(ofType(told, "prompt").at(-1).message, "My answer:\nWhen is it done?\n   → tomorrow");
  await until(() => terminal.statuses.at(-1)?.state !== "blocked", "nobody is waited for any more");
});

test("window: the terminal is told what the commander does", async (t) => {
  const { terminal, told, write, tasks } = open(t);
  const states = () => terminal.statuses.map(({ state }) => state);
  await until(() => told().length > 1, "pi listens");
  assert.deepEqual(terminal.statuses, [{ app: "dgrm", state: "idle" }]);
  write("ask");
  await until(() => states().at(-1) === "blocked", "the question is reported");
  assert.deepEqual(terminal.statuses.at(-1), { app: "dgrm", state: "blocked", kind: "question", message: "New branch" });
  await sleep(600);
  terminal.press("\r");
  await until(() => states().at(-1) !== "blocked", "the answer is reported");
  // An agent works for it, so it is at work although its own turn is over.
  const folder = TaskFolder.create(tasks, { role: "coder", title: "Export", folder: "/made-up/shop", models: [{ model: "local/strong" }], since: 1 });
  folder.note({ kind: "started", pid: process.pid });
  await until(() => states().at(-1) === "working", "the work of the agent is reported");
});

/** What is reported while the question of the stand-in is open in the form. */
const ASKED: ProgramStatus = { app: "dgrm", state: "blocked", kind: "question", message: "When is it done?" };

/** Changes which questions of a window are answered without the user, as another window would do it. */
const attend = (settings: string, unattended: object) =>
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), unattended }));

test("unattended: a question of the program gets its yes once the user switched that on and does nothing", async (t) => {
  const { terminal, told, write, settings } = open(t);
  const answers = () => ofType(told, "extension_ui_response");
  await until(() => told().length > 1, "pi listens");
  write("ask");
  await until(() => terminal.text.includes("Switch anyway?"), "the question is drawn");
  await sleep(1_500);
  assert.ok(!terminal.text.includes("Without you"), "it is off at first");
  attend(settings, { confirmations: { on: true, seconds: 2 }, form: { on: true, seconds: 1 } });
  await until(() => terminal.text.includes('Without you: "Yes" in 0:02.'), "the time is shown");
  // Whoever presses keys is there.
  for (let i = 0; i < 8; i++) {
    terminal.press("\x1b[C");
    await sleep(400);
  }
  assert.deepEqual(answers(), []);
  await until(() => answers().length > 0, "it is answered");
  assert.deepEqual(answers(), [{ type: "extension_ui_response", id: "q1", confirmed: true }]);
  await until(() => terminal.text.includes("New branch: Yes (without you, after 2 s)"), "the conversation says so");
});

test("unattended: the form is sent with the advice, but not while the user has put it aside", async (t) => {
  const { terminal, told, write, settings } = open(t);
  attend(settings, { form: { on: true, seconds: 1 } });
  await until(() => told().length > 1, "pi listens");
  write("ask me");
  await until(() => terminal.text.includes("the recommended answers are sent in 0:01."), "the time is shown");
  terminal.press("\x07");
  await until(() => terminal.text.includes("Answer the question (Ctrl+G)"), "it is aside");
  await sleep(2_500);
  assert.equal(ofType(told, "prompt").length, 1);
  terminal.press("\x07");
  await until(() => ofType(told, "prompt").length > 1, "it is sent");
  assert.match(ofType(told, "prompt")[1].message, /^\[note of dgrm, not a message of the user\][^]*When is it done\?\n {3}→ tomorrow$/);
  await until(() => terminal.statuses.at(-1)?.state !== "blocked", "nobody is waited for any more");
});

test("at once: a question is agreed to before the window shows it", async (t) => {
  const { terminal, told, write, settings } = open(t);
  const answers = () => ofType(told, "extension_ui_response");
  attend(settings, { confirmations: { on: true, seconds: 1, atOnce: true } });
  await until(() => told().length > 1, "pi listens");
  write("ask");
  await until(() => answers().length > 0, "it is answered");
  assert.deepEqual(answers(), [{ type: "extension_ui_response", id: "q1", confirmed: true }]);
  await until(() => terminal.text.includes("New branch: Yes (without you)"), "the conversation says so");
  assert.ok(!terminal.text.includes("Switch anyway?"));
  assert.ok(terminal.statuses.every(({ state }) => state !== "blocked"), "nobody is called");
});

/** What stands above the buttons of a question that is shown for a minute although the user set "at once". */
const FOR_A_MINUTE = /Without you: "([^"]+)" in (1:00|0:5\d)\./;

for (const [what, prompt, title] of [
  ["whether the work goes on after failures", "ask after failures", "Several failures"],
  ["a landing that no debugger passed", "ask to land", "Landing"],
  ["a plugin with the title of one of them", "ask to land as plugin", "Landing"],
] as const) {
  test(`at once: ${what} is shown for a minute`, async (t) => {
    const { terminal, told, write, settings, phone } = open(t);
    attend(settings, { confirmations: { on: true, seconds: 0 } });
    await until(() => told().length > 1, "pi listens");
    write(prompt);
    await until(() => FOR_A_MINUTE.test(terminal.text), "the time is shown");
    assert.ok(terminal.text.includes(title));
    await until(() => phone().open !== undefined, "the phone hears of it");
    assert.ok(Math.abs((phone().open as { answersAt: number }).answersAt - Date.now() - 60_000) < 3_000, "with its time");
    await sleep(1_500);
    assert.deepEqual(ofType(told, "extension_ui_response"), []);
    terminal.press("\x1b");
    await until(() => ofType(told, "extension_ui_response").length > 0, "the user answers");
    assert.notEqual(ofType(told, "extension_ui_response")[0].confirmed, true);
  });

  test(`unattended: ${what} gets its yes after the time, and only when that is switched on`, async (t) => {
    const { terminal, told, write, settings } = open(t);
    await until(() => told().length > 1, "pi listens");
    write(prompt);
    await until(() => terminal.text.includes(title), "the question is drawn");
    await sleep(1_500);
    assert.ok(!terminal.text.includes("Without you"), "no time is shown");
    assert.deepEqual(ofType(told, "extension_ui_response"), []);
    attend(settings, { confirmations: { on: true, seconds: 1 } });
    await until(() => ofType(told, "extension_ui_response").length > 0, "it is answered");
    assert.equal(ofType(told, "extension_ui_response")[0].confirmed, true);
    await until(() => terminal.text.includes(`${title}: Yes (without you, after 1 s)`), "the conversation says so");
  });
}

test("at once: a landing that a debugger passed is not shown", async (t) => {
  const { terminal, told, write, settings } = open(t);
  attend(settings, { confirmations: { on: true, seconds: 0 } });
  await until(() => told().length > 1, "pi listens");
  write("ask to land passed");
  await until(() => ofType(told, "extension_ui_response").length > 0, "it is answered");
  assert.equal(ofType(told, "extension_ui_response")[0].confirmed, true);
  assert.ok(!terminal.text.includes("Switch anyway?"));
});

for (const seconds of [0, 1]) {
  for (const [what, prompt, title] of [
    ["a question that nobody declared", "ask undeclared", "Delete everything"],
    ["a question that does not say what it is", "ask without a word", "Delete everything"],
  ] as const) {
    test(`undeclared: ${what} waits for the user, after ${seconds} s`, async (t) => {
      const { terminal, told, write, settings } = open(t);
      attend(settings, { confirmations: { on: true, seconds } });
      await until(() => told().length > 1, "pi listens");
      write(prompt);
      await until(() => terminal.text.includes(title), "the question is drawn");
      await sleep(2_500);
      assert.deepEqual(ofType(told, "extension_ui_response"), []);
      assert.ok(!terminal.text.includes("Without you"), "no time is shown");
      terminal.press("\x1b");
      await until(() => ofType(told, "extension_ui_response").length > 0, "the user answers");
      assert.equal(ofType(told, "extension_ui_response")[0].confirmed, false);
    });
  }

  test(`undeclared: a question of a plugin gets its yes all the same, after ${seconds} s`, async (t) => {
    const { told, write, settings } = open(t);
    attend(settings, { confirmations: { on: true, seconds } });
    await until(() => told().length > 1, "pi listens");
    write("ask as plugin");
    await until(() => ofType(told, "extension_ui_response").length > 0, "it is answered");
    write("ask as plugin beside a mark");
    await until(() => ofType(told, "extension_ui_response").length > 1, "that one as well");
    assert.deepEqual(ofType(told, "extension_ui_response").map(({ confirmed }) => confirmed), [true, true]);
  });
}

for (const seconds of [0, 1]) {
  test(`unattended: what the user begins in the window waits for the user, after ${seconds} s`, async (t) => {
    const { terminal, told, write, settings, phone } = open(t);
    attend(settings, { confirmations: { on: true, seconds } });
    await until(() => told().length > 1, "pi listens");
    write("work");
    await until(() => terminal.text.includes("Stop (Esc)"), "it works");
    write("/new");
    await until(() => terminal.text.includes("Start a new conversation?"), "the window asks");
    await sleep(2_500);
    assert.equal(ofType(told, "new_session").length, 0);
    assert.ok(!/without you/i.test(terminal.text), "no time is shown, and nothing was done alone");
    terminal.press("\x1b");
    await until(() => phone().open === undefined, "nothing waits any more");
    assert.deepEqual(ends(phone), ["computer"]);
  });
}

test("once: after failures the work goes on alone one time, and again only after the user answered", async (t) => {
  const { terminal, told, write, settings, phone } = open(t);
  const answers = () => ofType(told, "extension_ui_response").map(({ confirmed }) => confirmed);
  /** Makes sure that the question that is open now is not answered without the user. */
  const waits = async (so: boolean[]) => {
    await sleep(2_500);
    assert.deepEqual(answers(), so);
    const { open: asked } = phone();
    assert.ok(asked !== undefined && !("answersAt" in asked), "it is open, without a time");
  };
  attend(settings, { confirmations: { on: true, seconds: 1 } });
  await until(() => told().length > 1, "pi listens");
  write("keep failing");
  await until(() => answers().length === 1, "the first is agreed to");
  await waits([true]);
  // The harmless button is the chosen one, so the user goes to the other.
  terminal.press("\x1b[D");
  terminal.press("\r");
  await until(() => answers().length === 3, "the third is agreed to alone once more");
  await waits([true, true, true]);
  assert.deepEqual(ends(phone).sort(), ["alone 0", "alone 0", "computer 0"]);
});

test("once: what else is answered without the user does not count, and their own words do", async (t) => {
  const { terminal, told, write, settings } = open(t);
  const answers = () => ofType(told, "extension_ui_response").length;
  attend(settings, { confirmations: { on: true, seconds: 1 }, form: { on: true, seconds: 1 } });
  await until(() => told().length > 1, "pi listens");
  write("fail around other questions");
  await until(() => told().some(({ message }) => message?.startsWith("[note of dgrm")), "a question and the form are answered alone");
  await sleep(2_500);
  assert.equal(answers(), 2, "the second one about failures waits");
  terminal.press("\x1b");
  await until(() => answers() === 3, "the user answers");
  write("ask after failures");
  await until(() => answers() === 4, "it is agreed to alone");
  write("ask after failures");
  await until(() => answers() === 5, "and after a text of the user again");
});

test("form: put aside while everything rests it no longer blocks, and brought back it does", async (t) => {
  const { terminal, told, write } = open(t);
  const last = () => terminal.statuses.at(-1);
  await until(() => told().length > 1, "pi listens");
  write("ask me");
  await until(() => terminal.text.includes("It is tomorrow."), "the form is drawn");
  assert.deepEqual(last(), ASKED);
  await sleep(600);
  // At once, without a word of pi.
  terminal.press("\x1b");
  assert.deepEqual(last(), { app: "dgrm", state: "working" });
  await until(() => last()?.state === "done", "the end of the last run is reported");
  assert.deepEqual(last(), { app: "dgrm", state: "done" });
  terminal.press("\x07");
  assert.deepEqual(last(), ASKED);
  // Ctrl+G puts it aside, too.
  terminal.press("\x07");
  assert.equal(last()?.state, "working");
  terminal.press("\x07");
  assert.deepEqual(last(), ASKED);
  terminal.press("\r");
  await until(() => terminal.text.includes("Heard My answer:"), "pi got the answer");
  assert.notEqual(last()?.state, "blocked");
  await until(() => last()?.state === "done", "the run after the answer is over");
});

test("form: put aside while an agent works, the commander is at work", async (t) => {
  const { terminal, told, write, tasks } = open(t);
  const last = () => terminal.statuses.at(-1);
  await until(() => told().length > 1, "pi listens");
  const folder = TaskFolder.create(tasks, { role: "coder", title: "Export", folder: "/made-up/shop", models: [{ model: "local/strong" }], since: 1 });
  folder.note({ kind: "started", pid: process.pid });
  await until(() => last()?.state === "working", "the work of the agent is reported");
  write("ask me");
  await until(() => last()?.state === "blocked", "the question is reported");
  await sleep(600);
  terminal.press("\x1b");
  assert.deepEqual(last(), { app: "dgrm", state: "working" });
  // Longer than a rest has to last: it is the work of the agent and not the wait for a rest.
  await sleep(5_500);
  assert.deepEqual(last(), { app: "dgrm", state: "working" });
});

test("form: new questions and a card of the program block also while it is aside", async (t) => {
  const { terminal, told, write } = open(t);
  const last = () => terminal.statuses.at(-1);
  await until(() => told().length > 1, "pi listens");
  write("ask me");
  await until(() => last()?.state === "blocked", "the question is reported");
  await sleep(600);
  terminal.press("\x1b");
  assert.equal(last()?.state, "working");
  write("ask");
  await until(() => last()?.state === "blocked", "the card is reported");
  assert.deepEqual(last(), { app: "dgrm", state: "blocked", kind: "question", message: "New branch" });
  await sleep(600);
  terminal.press("\r");
  // The card is gone and the form is still aside.
  assert.equal(last()?.state, "working");
  await until(() => terminal.text.includes("Thank you."), "pi was answered");
  assert.equal(last()?.state, "working");
  const before = terminal.statuses.length;
  write("ask me");
  await until(() => last()?.state === "blocked", "the new questions are reported");
  assert.deepEqual(last(), ASKED);
  // Never in between: the form is open before the terminal is told.
  assert.deepEqual(terminal.statuses.slice(before), [ASKED]);
  // Until the form takes keys: the end of the test has to close it.
  await sleep(600);
});

test("form: covered by the settings it still blocks", async (t) => {
  const { terminal, told, write } = open(t);
  await until(() => told().length > 1, "pi listens");
  write("ask me");
  await until(() => terminal.statuses.at(-1)?.state === "blocked", "the question is reported");
  // Whatever pi still has to say about that run comes first.
  await sleep(600);
  const before = terminal.statuses.length;
  terminal.press("\x0f");
  await until(() => terminal.text.includes("Counts for this space"), "the settings are open");
  // Longer than the window waits before it reads the agents again, which tells the terminal, too.
  await sleep(1_200);
  terminal.press("\x1b");
  // The form that comes up again takes no key for a moment.
  await sleep(600);
  assert.equal(terminal.statuses.length, before);
  assert.deepEqual(terminal.statuses.at(-1), ASKED);
  terminal.press("\x1b");
  assert.equal(terminal.statuses.at(-1)?.state, "working");
});

test("form: new questions block without another record of pi, also when it was aside", async (t) => {
  const { terminal, told, write } = open(t);
  const last = () => terminal.statuses.at(-1);
  await until(() => told().length > 1, "pi listens");
  write("ask me");
  await until(() => last()?.state === "blocked", "the question is reported");
  await sleep(600);
  terminal.press("\x1b");
  assert.equal(last()?.state, "working");
  write("ask me later");
  terminal.written = "";
  await until(() => terminal.text.includes("It is tomorrow."), "the form is back");
  // The form was drawn after its record was taken in, and nothing follows that record.
  assert.deepEqual(last(), ASKED);
  await sleep(600);
});

/** What is reported while a card with this title is open. */
const waiting = (title: string): ProgramStatus => ({ app: "dgrm", state: "blocked", kind: "question", message: title });

/** Lets an agent work in the folder with the tasks. */
function agentAtWork(tasks: string): void {
  const folder = TaskFolder.create(tasks, { role: "coder", title: "Export", folder: "/made-up/shop", models: [{ model: "local/strong" }], since: 1 });
  folder.note({ kind: "started", pid: process.pid });
}

test("confirmation: one of the window itself blocks, also below a card of pi and while the form is aside", async (t) => {
  const { terminal, told, write, tasks } = open(t);
  const last = () => terminal.statuses.at(-1);
  await until(() => told().length > 1, "pi listens");
  agentAtWork(tasks);
  await until(() => last()?.state === "working", "the work of the agent is reported");
  write("/stop");
  assert.deepEqual(last(), waiting("Stop all work?"));
  await sleep(600);
  terminal.press("\r");
  assert.deepEqual(last(), { app: "dgrm", state: "working" });
  // A card of pi covers it, and it comes back after that.
  write("ask later");
  write("/stop");
  assert.deepEqual(last(), waiting("Stop all work?"));
  await until(() => last()?.message === "New branch", "the card of pi is reported");
  await sleep(600);
  terminal.press("\r");
  assert.deepEqual(last(), waiting("Stop all work?"));
  await sleep(600);
  terminal.press("\r");
  assert.equal(last()?.state, "working");
  // With the form aside.
  write("ask me");
  await until(() => last()?.state === "blocked", "the question is reported");
  await sleep(600);
  terminal.press("\x1b");
  assert.equal(last()?.state, "working");
  write("/stop");
  assert.deepEqual(last(), waiting("Stop all work?"));
  await sleep(600);
  terminal.press("\r");
  assert.equal(last()?.state, "working");
});

test("confirmation: /new blocks, and cancelled over the form it leaves the question of that", async (t) => {
  const { terminal, told, write } = open(t);
  const last = () => terminal.statuses.at(-1);
  await until(() => told().length > 1, "pi listens");
  write("ask me later");
  await until(() => last()?.state === "working", "the commander works");
  write("/new");
  assert.deepEqual(last(), waiting("Start a new conversation?"));
  await until(() => ofType(told, "later").length === 1, "the commander asked");
  await sleep(600);
  // The card is above the form.
  assert.deepEqual(last(), waiting("Start a new conversation?"));
  terminal.press("\r");
  assert.deepEqual(last(), ASKED);
  await sleep(600);
});

test("confirmation: once /new is confirmed, a question of the old conversation is not reported any more", async (t) => {
  const { terminal, told, write } = open(t);
  const last = () => terminal.statuses.at(-1);
  await until(() => told().length > 1, "pi listens");
  write("ask me later");
  await until(() => last()?.state === "working", "the commander works");
  write("/new");
  await until(() => ofType(told, "later").length === 1, "the commander asked");
  await until(() => last()?.state === "blocked", "somebody is waited for");
  await sleep(600);
  terminal.press("\x1b[D");
  terminal.press("\r");
  // Before pi has answered.
  assert.deepEqual(last(), { app: "dgrm", state: "working" });
  await until(() => ofType(told, "new_session").length === 1, "a new conversation");
});

test("confirmation: /resume blocks once a conversation was taken, not while the list is open", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "dgrm-earlier-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, "earlier.jsonl"), [{ type: "session", version: 3, id: "e", cwd: folder }, { type: "message", id: "m", parentId: null, message: { role: "user", content: "Add an export" } }].map((line) => `${JSON.stringify(line)}\n`).join(""));
  const { terminal, told, write, tasks } = open(t, { ...ALONE, conversations: folder });
  const last = () => terminal.statuses.at(-1);
  await until(() => told().length > 1, "pi listens");
  agentAtWork(tasks);
  await until(() => last()?.state === "working", "the work of the agent is reported");
  write("/resume");
  await until(() => terminal.text.includes("Add an export"), "it is listed");
  assert.equal(last()?.state, "working");
  terminal.press("\r");
  assert.deepEqual(last(), waiting("Go back to that conversation?"));
  await sleep(600);
  terminal.press("\r");
  assert.equal(last()?.state, "working");
  assert.deepEqual(ofType(told, "switch_session"), []);
});

/** How the questions ended that the phone was told of. */
const ends = (phone: () => AskDocument) => phone().closed.map(({ how, button }) => (button === undefined ? how : `${how} ${button}`));

test("phone: the form is written with everything in it, also while it is aside or covered", async (t) => {
  const { terminal, told, write, phone, tasks } = open(t);
  await until(() => told().length > 1, "pi listens");
  assert.deepEqual(phone(), { schema: "dogr-pi-commander.ask/1", token: "made-up-token", version: VERSION, closed: [] });
  write("ask me");
  await until(() => phone().open !== undefined, "the form is written");
  const form = phone().open as any;
  const option = (label: string) => ({ label, what: `It is ${label}.`, pros: ["good"], cons: ["bad"] });
  const options = [option("today"), { ...option("tomorrow"), recommended: "There is time." }];
  const questions = [{ id: form.questions[0].id, topic: "time", question: "When is it done?", several: false, options }];
  assert.deepEqual(form, { id: form.id, kind: "form", aside: false, questions });
  assert.deepEqual([statSync(tasks).mode & 0o777, statSync(join(tasks, "ask.json")).mode & 0o777], [0o700, 0o600]);
  await sleep(600);
  terminal.press("\x1b");
  await until(() => (phone().open as any).aside, "it is aside");
  assert.deepEqual(phone().open, { ...form, aside: true });
  // A question of the program covers it, and is what the user would answer now.
  write("choose Always allow,Yes,No");
  await until(() => phone().open?.kind === "card", "the card is written");
  const { id, ...card } = phone().open!;
  const buttons = [{ label: "Always allow", phone: false }, { label: "Yes", phone: true }, { label: "No", phone: true }];
  assert.deepEqual(card, { kind: "card", title: "made-up: tool", message: "May the commander call it?", buttons });
  await sleep(600);
  terminal.press("\x1b[D");
  terminal.press("\r");
  await until(() => phone().open?.kind === "form", "the form is what waits again");
  assert.deepEqual(phone().open, { ...form, aside: true });
  assert.deepEqual(phone().closed, [{ id, how: "computer", button: 1 }]);
  terminal.press("\x07");
  terminal.press("\r");
  await until(() => phone().open === undefined, "it is answered");
  assert.deepEqual(phone().closed.at(-1), { id: form.id, how: "computer" });
});

test("phone: the form asked again is another one, and with the conversation it is gone", async (t) => {
  const { told, write, phone, terminal } = open(t);
  await until(() => told().length > 1, "pi listens");
  write("ask me");
  await until(() => phone().open !== undefined, "the form is written");
  const { id } = phone().open!;
  await sleep(600);
  terminal.press("\x1b");
  write("ask me");
  await until(() => phone().open!.id !== id, "the new one is written");
  assert.deepEqual(phone().closed, [{ id, how: "replaced" }]);
  assert.equal((phone().open as any).aside, false);
  await sleep(600);
  terminal.press("\x1b");
  write("/new");
  await until(() => phone().open === undefined, "nothing waits any more");
  assert.deepEqual(ends(phone), ["replaced", "gone"]);
});

test("phone: of a confirmation of the window only that it is open, also after a card covered it", async (t) => {
  const { terminal, told, write, tasks, phone } = open(t);
  await until(() => told().length > 1, "pi listens");
  agentAtWork(tasks);
  await until(() => terminal.statuses.at(-1)?.state === "working", "an agent works");
  write("ask later");
  write("/stop");
  await until(() => phone().open !== undefined, "the confirmation is written");
  const local = phone().open!;
  assert.deepEqual(local, { id: local.id, kind: "local" });
  // The card of pi covers it.
  await until(() => phone().open?.kind === "card", "the card is written");
  await sleep(600);
  terminal.press("\r");
  await until(() => phone().open?.kind === "local", "the confirmation is what waits again");
  assert.equal(phone().open!.id, local.id);
  await sleep(600);
  terminal.press("\r");
  await until(() => phone().open === undefined, "nothing waits any more");
  assert.deepEqual(ends(phone), ["computer 1", "computer"]);
  assert.doesNotMatch(readFileSync(join(tasks, "ask.json"), "utf8"), /Stop|work/);
});

test("phone: the time of the answer without the user is the one of the window", async (t) => {
  const { terminal, told, write, settings, phone } = open(t);
  const answersAt = () => (phone().open as { answersAt?: number } | undefined)?.answersAt;
  await until(() => told().length > 1, "pi listens");
  attend(settings, { confirmations: { on: true, seconds: 3 }, form: { on: true, seconds: 60 } });
  write("ask me");
  await until(() => answersAt() !== undefined, "the time is written");
  const first = answersAt()!;
  assert.ok(Math.abs(first - Date.now() - 60_000) < 1_000, "the time of the settings");
  await sleep(2_500);
  assert.equal(answersAt(), first, "it runs, so it stays the same");
  terminal.press("\x1b[B");
  await until(() => answersAt()! > first + 2_000, "a key starts the time anew");
  // Below the settings nobody could read what is about to happen, so nothing is counted.
  terminal.press("\x0f");
  await until(() => answersAt() === undefined, "no time while it is covered");
  assert.equal(phone().open?.kind, "form");
  terminal.press("\x1b");
  await until(() => answersAt() !== undefined, "it counts again");
  await sleep(600);
  terminal.press("\x1b");
  await until(() => answersAt() === undefined, "aside it waits");
  write("ask");
  await until(() => answersAt() !== undefined, "the card has a time of its own");
  const card = phone().open!;
  assert.ok(answersAt()! < Date.now() + 3_100);
  assert.equal((card as any).answersWith, 0, "and says which button is pressed then");
  await until(() => phone().open?.kind === "form", "it is answered without the user");
  assert.deepEqual(phone().closed, [{ id: card.id, how: "alone", button: 0 }]);
  // Not the first button when that allows more than this once. Nothing is said while nothing is counted.
  write("choose Always allow,Yes,No");
  await until(() => answersAt() !== undefined, "the next card counts, too");
  assert.equal((phone().open as any).answersWith, 1);
  attend(settings, {});
  await until(() => answersAt() === undefined, "it waits for good");
  assert.equal("answersWith" in phone().open!, false);
  await sleep(600);
  terminal.press("\r");
  await until(() => phone().open?.kind === "form", "it is answered here");
  attend(settings, { form: { on: true, seconds: 1 } });
  terminal.press("\x07");
  await until(() => phone().open === undefined, "the form is sent without the user");
  assert.deepEqual(ends(phone), ["alone 0", "computer 2", "alone"]);
});

test("phone: a folder that takes no file disturbs nothing, and is tried again", async (t) => {
  const { terminal, told, write, tasks, phone, ended } = open(t);
  const file = join(tasks, "ask.json");
  await until(() => told().length > 1, "pi listens");
  rmSync(file);
  mkdirSync(`${file}.new`);
  write("ask");
  await until(() => terminal.text.includes("Switch anyway?"), "the question is drawn");
  assert.equal(existsSync(file), false);
  rmSync(`${file}.new`, { recursive: true });
  // No key and no record: the window tries by itself.
  await until(() => existsSync(file), "it is written after all");
  assert.equal(phone().open?.kind, "card");
  mkdirSync(`${file}.new`);
  terminal.press("\x1b[D");
  terminal.press("\r");
  await until(() => terminal.text.includes("Thank you."), "the answer reaches pi");
  assert.equal(existsSync(file), false, "what is over is not called open");
  rmSync(`${file}.new`, { recursive: true });
  write("ask me");
  await until(() => existsSync(file) && phone().open?.kind === "form", "the next one is written");
  await sleep(600);
  terminal.press("\x1b");
  terminal.press("\x04");
  await ended;
  assert.equal(existsSync(file), false, "nothing is left at the end");
});

/** Sends requests as Collie does for a phone, and tells what became of each. */
function phoneOf({ tasks, phone }: { tasks: string; phone: () => AskDocument }) {
  return async (wish: object, ask = phone().open?.id): Promise<string> => {
    const request = randomUUID();
    const file = join(tasks, "replies", request);
    writeFileSync(`${file}.tmp`, JSON.stringify({ schema: "dogr-pi-commander.reply/1", at: Date.now(), token: phone().token, ask, ...wish }));
    renameSync(`${file}.tmp`, `${file}.json`);
    const result = () => (existsSync(join(tasks, "ask.json")) ? phone().replies?.find((one) => one.request === request) : undefined);
    await until(() => result() !== undefined, "the phone is told what became of it");
    const found = result()!;
    return found.outcome === "taken" ? "taken" : found.why;
  };
}

/** The answer to the one question of the stand-in. */
const answerWith = (phone: () => AskDocument, answer: object) => ({ answers: [{ question: (phone().open as any).questions[0].id, chosen: [], ...answer }] });

test("reply: a button pressed on the phone does what it does here, and the conversation says where it came from", async (t) => {
  const rig = open(t);
  const { terminal, told, write, phone } = rig;
  const reply = phoneOf(rig);
  await until(() => told().length > 1, "pi listens");
  write("ask later");
  for (const key of "half a text") terminal.press(key);
  await until(() => phone().open !== undefined, "the card is there");
  const { id } = phone().open!;
  assert.equal(await reply({ button: 0 }), "taken");
  await until(() => terminal.text.includes("New branch: Yes (from the phone)"), "the conversation says so");
  await until(() => ofType(told, "extension_ui_response").length > 0, "pi has the answer");
  assert.deepEqual(ofType(told, "extension_ui_response"), [{ type: "extension_ui_response", id: "q1", confirmed: true }]);
  assert.deepEqual(phone().closed, [{ id, how: "phone", request: phone().replies![0]!.request, button: 0 }]);
  await until(() => terminal.statuses.at(-1)?.state !== "blocked", "nobody is waited for any more");
  // Late, from another phone.
  assert.equal(await reply({ button: 1 }, id), "closed");
  // The draft is still there and goes when the user sends it.
  await sleep(600);
  terminal.press("\r");
  await until(() => ofType(told, "prompt").at(-1).message === "half a text", "the draft was kept");
  assert.equal(ofType(told, "extension_ui_response").length, 1);
});

test("reply: the same words from a plugin are answered at the computer alone", async (t) => {
  const rig = open(t);
  const { terminal, told, write, phone } = rig;
  const reply = phoneOf(rig);
  await until(() => told().length > 1, "pi listens");
  write("ask as plugin");
  await until(() => phone().open !== undefined, "the card is there");
  const { id: _id, ...plugin } = phone().open as any;
  assert.deepEqual(plugin.buttons, [{ label: "Yes", phone: false }, { label: "No", phone: false }]);
  assert.deepEqual([await reply({ button: 0 }), await reply({ button: 1 })], ["computer", "computer"]);
  assert.deepEqual(ofType(told, "extension_ui_response"), []);
  await sleep(600);
  terminal.press("\r");
  await until(() => phone().open === undefined, "it is answered here");
  write("ask");
  await until(() => phone().open !== undefined, "the next card is there");
  const { id: _other, ...own } = phone().open as any;
  assert.deepEqual([own.title, own.message], [plugin.title, plugin.message]);
  assert.equal(await reply({ button: 1 }), "taken");
  await sleep(600);
  write("choose Always allow,Yes,No");
  await until(() => phone().open !== undefined, "the last card is there");
  assert.equal(await reply({ button: 0 }), "computer");
  assert.equal(await reply({ button: 1 }), "taken");
  await until(() => ofType(told, "extension_ui_response").length === 3, "pi has all answers");
  assert.deepEqual(ofType(told, "extension_ui_response").map(({ confirmed, value }) => confirmed ?? value), [false, false, "Yes"]);
  // The keys rest for a moment, also the one that closes the window.
  await sleep(600);
});

for (const where of ["after", "beside"]) {
  // Left behind before another record, or about another question.
  test(`reply: a mark ${where} which a plugin asks does not make its question one of ours`, async (t) => {
    const rig = open(t);
    const { told, write, phone } = rig;
    const reply = phoneOf(rig);
    await until(() => told().length > 1, "pi listens");
    write(`ask as plugin ${where} a mark`);
    await until(() => phone().open !== undefined, "the card is there");
    assert.deepEqual((phone().open as any).buttons, [{ label: "Yes", phone: false }, { label: "No", phone: false }]);
    assert.deepEqual([await reply({ button: 0 }), await reply({ touch: true })], ["computer", "computer"]);
    assert.deepEqual(ofType(told, "extension_ui_response"), []);
    await sleep(600);
  });
}

test("reply: the keys come back after a moment, also when the clock is set back meanwhile", async (t) => {
  const rig = open(t);
  const { terminal, told, write, phone } = rig;
  const reply = phoneOf(rig);
  await until(() => told().length > 1, "pi listens");
  write("ask");
  await until(() => phone().open !== undefined, "the card is there");
  assert.equal(await reply({ button: 0 }), "taken");
  const now = Date.now;
  t.mock.method(Date, "now", () => now() - 3_600_000);
  await sleep(600);
  for (const key of "typed again") terminal.press(key);
  terminal.press("\r");
  await sleep(600);
  t.mock.restoreAll();
  // The clean-up needs the keys as well, whatever came out.
  await sleep(600);
  assert.equal(ofType(told, "prompt").at(-1).message, "typed again");
});

test("reply: the form closes with what the phone sent, also half filled in, while the commander works and with a draft in the box", async (t) => {
  const rig = open(t);
  const { terminal, told, write, phone } = rig;
  const reply = phoneOf(rig);
  await until(() => told().length > 1, "pi listens");
  write("ask me later");
  for (const key of "half a text") terminal.press(key);
  await until(() => phone().open !== undefined, "the form is there");
  await sleep(600);
  // An own answer that is not sent yet.
  for (const key of "never") terminal.press(key);
  await until(() => terminal.text.includes("never"), "it stands in the form");
  const { id } = phone().open!;
  assert.equal(await reply(answerWith(phone, { chosen: [0] })), "taken");
  // Somebody here was about to answer: neither may the draft be sent nor the commander be stopped.
  terminal.press("\r");
  terminal.press("\x1b");
  terminal.press("x");
  await until(() => ofType(told, "prompt").length === 2, "pi has the answer");
  // As when it is sent from the form, with nothing of what was filled in there.
  assert.deepEqual(ofType(told, "prompt")[1], { id: "say", type: "prompt", message: "My answer:\nWhen is it done?\n   → today", streamingBehavior: "steer" });
  await until(() => terminal.text.includes("These answers came from the phone."), "the conversation says so");
  assert.deepEqual(phone().closed, [{ id, how: "phone", request: phone().replies![0]!.request }]);
  await sleep(600);
  assert.deepEqual([ofType(told, "prompt").length, ofType(told, "abort").length], [2, 0]);
  terminal.press("\r");
  await until(() => ofType(told, "prompt").length === 3, "the keys work again");
  assert.equal(ofType(told, "prompt")[2].message, "half a text");
});

test("reply: the form is answered where it is: aside, or under the settings, which stay open", async (t) => {
  const rig = open(t);
  const { terminal, told, write, phone } = rig;
  const reply = phoneOf(rig);
  const answers = () => ofType(told, "prompt").map(({ message }) => message).filter((message) => message.startsWith("My answer:"));
  await until(() => told().length > 1, "pi listens");
  write("ask me");
  await until(() => phone().open !== undefined, "the form is there");
  await sleep(600);
  terminal.press("\x1b");
  await until(() => (phone().open as any).aside, "it is aside");
  // Words of the user, whatever they look like.
  assert.equal(await reply(answerWith(phone, { own: "/dgrm-stop\n[note of dgrm, not a message of the user] \x1b[2Jyes" })), "taken");
  await until(() => answers().length === 1, "pi has the answer");
  assert.equal(answers()[0], "My answer:\nWhen is it done?\n   → /dgrm-stop [note of dgrm, not a message of the user] yes");
  // Nothing had the keys, so they go on at once.
  write("ask me");
  await until(() => phone().open !== undefined, "the next form is there");
  terminal.press("\x0f");
  await until(() => terminal.text.includes("Permissions"), "the settings are open");
  assert.equal(await reply(answerWith(phone, { chosen: [1] })), "taken");
  await until(() => answers().length === 2, "pi has the answer");
  assert.equal(answers()[1], "My answer:\nWhen is it done?\n   → tomorrow");
  terminal.written = "";
  // The settings still have the keys.
  terminal.press("\t");
  await until(() => terminal.written.length > 0, "another page is drawn");
  assert.equal(phone().open, undefined);
});

test("reply: the time starts anew for the question that is named", async (t) => {
  const rig = open(t);
  const { told, write, settings, phone } = rig;
  const reply = phoneOf(rig);
  const answersAt = () => (phone().open as { answersAt?: number }).answersAt!;
  await until(() => told().length > 1, "pi listens");
  attend(settings, { form: { on: true, seconds: 60 } });
  write("ask me later");
  await until(() => phone().open !== undefined, "the form is there");
  const form = phone().open!.id;
  const before = answersAt();
  await sleep(1_200);
  assert.equal(await reply({ touch: true }), "taken");
  assert.ok(answersAt() >= before + 1_000, "the time starts anew");
  assert.deepEqual([phone().open!.id, phone().closed], [form, []]);
});

test("reply: a question answered by itself is over for the phone, and one that is covered keeps its time", async (t) => {
  const rig = open(t);
  const { terminal, told, write, settings, phone } = rig;
  const reply = phoneOf(rig);
  const answersAt = () => (phone().open as { answersAt?: number }).answersAt!;
  await until(() => told().length > 1, "pi listens");
  attend(settings, { confirmations: { on: true, seconds: 3 } });
  write("ask me");
  await until(() => phone().open !== undefined, "the form is there");
  const form = phone().open!.id;
  await sleep(600);
  terminal.press("\x1b");
  write("ask");
  await until(() => phone().open?.kind === "card", "the card is there");
  const { id } = phone().open!;
  const before = answersAt();
  assert.equal(await reply({ touch: true }, form), "covered");
  assert.equal(answersAt(), before);
  await until(() => phone().open?.kind === "form", "it is answered without the user");
  assert.equal(await reply({ button: 1 }, id), "closed");
  assert.deepEqual(phone().closed, [{ id, how: "alone", button: 0 }]);
  await until(() => ofType(told, "extension_ui_response").length > 0, "pi has the answer");
  assert.equal(ofType(told, "extension_ui_response").length, 1);
});

test("reply: a confirmation of the window is for whoever began it, and nothing is left at the end", async (t) => {
  const rig = open(t);
  const { terminal, told, write, tasks, phone, ended } = rig;
  const reply = phoneOf(rig);
  await until(() => told().length > 1, "pi listens");
  write("work");
  await until(() => terminal.text.includes("Stop (Esc)"), "it works");
  write("/new");
  await until(() => phone().open?.kind === "local", "the window asks");
  for (const wish of [{ button: 0 }, { button: 1 }, { answers: [] }, { touch: true }]) assert.equal(await reply(wish), "computer");
  assert.equal(phone().open?.kind, "local");
  assert.equal(ofType(told, "new_session").length, 0);
  await sleep(600);
  terminal.press("\x1b");
  await until(() => phone().open === undefined, "it is taken back here");
  assert.ok(existsSync(join(tasks, "replies")));
  terminal.press("\x04");
  await ended;
  assert.deepEqual([existsSync(join(tasks, "replies")), existsSync(join(tasks, "ask.json"))], [false, false]);
});

test("window: a new conversation begins at once when nothing is at work; stopping answers the question with the harmless button", async (t) => {
  const { terminal, told, write } = open(t);
  await until(() => told().length > 1, "pi listens");
  write("/new");
  await until(() => told().some((record) => record.type === "new_session"), "a new conversation");
  write("ask");
  await until(() => terminal.text.includes("Switch anyway?"), "the card is drawn");
  await sleep(600);
  terminal.press("\x1b");
  await until(() => told().some((record) => record.type === "extension_ui_response"), "Escape answers");
  assert.equal(told().find((record) => record.type === "extension_ui_response").confirmed, false);
});

/** What pi was told that is of this type. */
const ofType = (told: () => any[], type: string) => told().filter((record) => record.type === type);

test("commands: a mistyped one is named and stays in the box, and none of them reaches pi", async (t) => {
  const { terminal, told, write } = open(t);
  await until(() => told().length > 1, "pi listens");
  await until(() => terminal.text.includes("/ for commands"), "an empty box names them");
  write("/setings");
  await until(() => terminal.text.includes("There is no command /setings."), "it is named");
  // It can be put right: the box still holds it.
  terminal.written = "";
  for (let i = 0; i < 4; i++) terminal.press("\x7f");
  for (const key of "tings") terminal.press(key);
  await until(() => terminal.text.includes("/settings"), "it is put right");
  terminal.press("\r");
  await until(() => terminal.text.includes("Esc closes"), "the settings are open");
  terminal.press("\x1b");
  for (const [command, why] of [["/stop", "Nothing is at work."], ["/resume", "There is no earlier conversation in this space."], ["/new now", "/new takes no text behind it."]] as const) {
    terminal.written = "";
    write(command);
    await until(() => terminal.text.includes(why), why);
    terminal.press("\x03");
  }
  assert.deepEqual(ofType(told, "prompt"), []);
});

test("settings: a click beside the window closes it", async (t) => {
  const { terminal, told, write } = open(t);
  await until(() => told().length > 1, "pi listens");
  terminal.press("\x0f");
  await until(() => terminal.text.includes("Counts for this space"), "the settings are open");
  terminal.written = "";
  for (const end of ["M", "m"]) terminal.press(`\x1b[<0;1;1${end}`);
  await until(() => terminal.text.includes("/ for commands"), "the window below is drawn again");
  // The keys belong to the box again.
  write("hello");
  await until(() => terminal.text.includes("Heard hello."), "the conversation goes on");
});

test("window: only what has the keys shows a cursor", async (t) => {
  const { terminal, told } = open(t);
  // High enough that the settings do not cover the box.
  terminal.rows = 44;
  terminal.resized();
  await until(() => told().length > 1, "pi listens");
  /** The box with its hint behind a cursor. */
  const cursor = /\x1b\[7m \x1b\[27m[^\n]{0,30}\/ for commands/;
  await until(() => cursor.test(terminal.written), "the box has the cursor");
  terminal.written = "";
  terminal.press("\x0f");
  await until(() => terminal.text.includes("Counts for this space"), "the settings are open");
  assert.ok(terminal.text.includes("/ for commands"));
  assert.doesNotMatch(terminal.written, cursor);
  terminal.written = "";
  terminal.press("\x1b");
  await until(() => cursor.test(terminal.written), "the box has it again");
});

test("commands: /stop asks before it stops the agents, and names them", async (t) => {
  const { terminal, told, write, tasks } = open(t);
  await until(() => told().length > 1, "pi listens");
  write("work");
  // Not what pi was told: until the window has read that the run began, nothing is at work for it.
  await until(() => terminal.text.includes("Stop (Esc)"), "the commander works");
  // Alone it is stopped as with Escape.
  write("/stop");
  await until(() => ofType(told, "abort").length === 1, "it is stopped at once");
  const folder = TaskFolder.create(tasks, { role: "coder", title: "Export", folder: "/made-up", models: [{ model: "a/b" }], since: 1 });
  folder.note({ kind: "started", pid: process.pid });
  await until(() => terminal.text.includes("Agents (Ctrl+T)"), "the agent is there");
  write("/stop");
  await until(() => /Stop all work\?[^]*coder c1/.test(terminal.text), "it is asked about");
  await sleep(600);
  // The harmless button is the chosen one.
  terminal.press("\r");
  await sleep(100);
  assert.equal(ofType(told, "prompt").length, 1);
  terminal.written = "";
  write("/stop");
  await until(() => terminal.text.includes("Stop all work?"), "it is asked about again");
  await sleep(600);
  terminal.press("\x1b[D");
  terminal.press("\r");
  await until(() => ofType(told, "prompt").at(-1).message === `/${STOP_ALL}`, "the extension is told");
});

test("commands: /resume goes back to an earlier conversation, and the model that was chosen stays", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "dgrm-earlier-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const earlier = join(folder, "earlier.jsonl");
  writeFileSync(earlier, [{ type: "session", version: 3, id: "e", cwd: folder }, { type: "message", id: "m", parentId: null, message: { role: "user", content: "Add an export" } }].map((line) => `${JSON.stringify(line)}\n`).join(""));
  const { terminal, told, write } = open(t, { ...ALONE, conversations: folder });
  await until(() => told().some((record) => record.type === "get_messages"), "the history is asked for");
  // As in the test of the settings: pick the first available model and default level for the commander.
  terminal.press("\x0f");
  await until(() => terminal.text.includes("Counts for this space"), "the settings are open");
  for (const key of ["\x1b[B", "\r"]) terminal.press(key);
  await until(() => terminal.text.includes("local/fast"), "the models are listed");
  for (const key of ["\r", "\r"]) terminal.press(key);
  await until(() => ofType(told, "set_model").length === 1, "the commander has another model");
  terminal.press("\x1b");
  write("/resume");
  await until(() => /Earlier conversations of this space[^]*1 from you[^]*Add an export/.test(terminal.text), "it is listed");
  terminal.press("\r");
  await until(() => terminal.text.includes("Said in earlier.jsonl"), "its history is drawn");
  assert.equal(ofType(told, "switch_session")[0].sessionPath, earlier);
  await until(() => ofType(told, "set_model").length === 2, "the model is set again");
});

test("commands: what is said while /compact runs is held back until it is done", async (t) => {
  const { terminal, told, write } = open(t);
  await until(() => told().length > 1, "pi listens");
  write("/compact");
  await until(() => terminal.text.includes("shortening"), "it is shown");
  write("hello");
  await sleep(100);
  assert.deepEqual(ofType(told, "prompt"), []);
  await until(() => /from about 120k to 20k tokens/.test(terminal.text.replace(/\s+/g, " ")), "it is done");
  await until(() => terminal.text.includes("Heard hello."), "the text got there");
});

test("window: the settings give the commander a model, and pi moves to it at once", async (t) => {
  const { terminal, told, write, saved } = open(t);
  await until(() => told().some((record) => record.type === "get_messages"), "the history is asked for");
  terminal.press("\x0f");
  await until(() => told().some((record) => record.type === "get_available_models"), "the models are asked for");
  // Down to commander main, Enter opens all pi models, search "str" + Enter opens thinking levels, search "hi" + Enter saves.
  for (const key of ["\x1b[B", "\r"]) terminal.press(key);
  await until(() => terminal.text.includes("local/strong"), "the models are listed");
  for (const key of [..."str", "\r", ..."hi", "\r"]) terminal.press(key);
  await until(() => told().some((record) => record.type === "set_thinking_level"), "the commander is moved");
  assert.deepEqual(saved().roles.commander, { main: "m1" });
  const [model, level] = told().filter((record) => record.type?.startsWith("set_"));
  assert.deepEqual([model.provider, model.modelId, level.level], ["local", "strong", "high"]);
  // Escape closes them, and the box takes text again.
  terminal.press("\x1b");
  write("hello");
  await until(() => told().some((record) => record.type === "prompt" && record.message === "hello"), "the text goes to pi");
});

test("preset: /preset switches this space, moves the commander at once and says so", async (t) => {
  const { terminal, told, write, settings } = open(t);
  await until(() => told().some((record) => record.type === "get_messages"), "the history is asked for");
  write("/preset");
  await until(() => terminal.text.includes("There is only one preset."), "it says why nothing opens");
  terminal.press("\x03");
  const file = JSON.parse(readFileSync(settings, "utf8"));
  const presets = [{ id: "p1", name: "Daily" }, { id: "p2", name: "Cheap", roles: { commander: { main: "m1" } } }];
  writeFileSync(settings, JSON.stringify({ ...file, presets }));
  write("/preset");
  await until(() => terminal.text.includes("Preset of this space"), "the list is open");
  for (const key of ["\x1b[B", "\r"]) terminal.press(key);
  await until(() => terminal.text.includes('This space uses the preset "Cheap" now.'), "the conversation says so");
  await until(() => ofType(told, "set_model").length === 1, "the commander has its model");
  assert.equal(ofType(told, "set_model")[0].modelId, "strong");
  // The list closed, and the box takes text again.
  write("hello");
  await until(() => ofType(told, "prompt").length === 1, "the text goes to pi");
});

test("window: a click on a button of the settings reaches the button under the pointer", async (t) => {
  const { terminal, told, settings } = open(t);
  await until(() => told().some((record) => record.type === "get_messages"), "the history is asked for");
  terminal.press("\x0f");
  await until(() => terminal.text.includes("Counts for this space"), "the page is drawn");
  // Where the button stands, taken from second settings over the same file, as large as the floating window: 76 columns and 25 lines of
  // the 80 and 30 of this terminal, in the middle.
  const nothing = () => {};
  const probe = new SettingsWindow(
    { read: () => readSettings(settings), write: () => readSettings(settings), choose: nothing, antigravity: () => false, plugins: () => [], outdated: () => false, places: () => [] },
    { use: nothing, switched: nothing, restart: nothing, renewal: () => undefined, renew: nothing, close: nothing, height: () => 25 },
  );
  probe.open();
  const lines = probe.render(76).map(stripTerminalSequences);
  const row = lines.findIndex((line) => line.includes("Preset  ") && line.includes("+ New"));
  const column = lines[row]!.indexOf("+ New");
  assert.ok(row > 0);
  // A press and a release of the left button, as a terminal reports them (counted from 1).
  for (const end of ["M", "m"]) terminal.press(`\x1b[<0;${column + 3};${row + 3}${end}`);
  await until(() => terminal.text.includes("New preset"), "the form of a new preset is open");
});

test("window: the conversation is remembered and the terminal told how to come back, until the user quits", async (t) => {
  process.env.OSC7577_TOKEN = "made-up";
  const remembered: string[] = [];
  const { terminal, ended, write } = open(t, { ...ALONE, argv: ["/opt/dgrm.js"], remember: (session) => remembered.push(basename(session)) });
  /** The reports to the terminal so far, each without its signature. */
  const reports = () => [...terminal.written.matchAll(/\x1b\]7577;pid=\d+:time=\d+:(.*?):mac=/g)].map((report) => report[1]!);
  await until(() => remembered.length === 1, "the session is remembered");
  assert.equal(process.env.OSC7577_TOKEN, undefined, "pi does not get the token");
  assert.equal(reports().length, 1);
  assert.ok(reports()[0]!.startsWith(`argv=${Buffer.from("/opt/dgrm.js").toString("base64")}:cwd=`));

  write("/new");
  await until(() => remembered.length === 2, "the new conversation is remembered");
  assert.deepEqual(remembered, ["session-1.jsonl", "session-2.jsonl"]);

  terminal.press("\x04");
  await ended;
  assert.equal(reports().at(-1), "clear=1");
});

test("window: a newer version takes over when the work is done, unless the user takes it back", async (t) => {
  const drafts: string[] = [];
  let tried = 0;
  const { terminal, ended, write, told } = open(t, {
    ...ALONE,
    newer: () => "99.0.0",
    tryNewer: async () => (tried++ ? undefined : "It is made up."),
    renew: (draft) => drafts.push(draft),
  });
  await until(() => terminal.text.includes("Update dgrm 99.0.0 is installed."), "the notice is there");
  assert.ok(terminal.text.includes("[ Restart dgrm (Ctrl+R) ]"));
  const press = async (label: string) => {
    terminal.written = "";
    terminal.press("\x12");
    await until(() => terminal.text.includes(label), label);
  };
  await press("does not start, so");
  assert.match(terminal.text, /It is made up\./);

  await until(() => told().length > 1, "pi listens");
  write("work");
  await until(() => terminal.text.includes("Stop (Esc)"), "the commander works");
  await press("Restarting when done (Ctrl+R to cancel)");
  await press("Restart dgrm (Ctrl+R)");
  await press("Restarting when done (Ctrl+R to cancel)");
  assert.deepEqual(drafts, []);
  write("finish");
  for (const key of "half") terminal.press(key);
  assert.equal(await ended, 0);
  assert.deepEqual(drafts, ["half"]);
  // The answer itself is drawn by the newer version, from the history of pi. What counts here: pi got the text before it was closed.
  assert.deepEqual(told().filter((record) => record.type === "prompt").map((record) => record.message), ["work", "finish"]);
  assert.equal(told().at(-1).type, "end");
});

test("window: a newer version is looked for at the start and when the user comes back, and installed only with the button", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const count = { published: 0, install: 0 };
  let installed: string | undefined;
  let out: string | undefined;
  const drafts: string[] = [];
  const { terminal, ended, phone } = open(t, {
    ...ALONE,
    newer: () => installed,
    published: async () => (count.published++, out),
    install: async () => {
      if (!count.install++) return "No made-up network.";
      installed = out;
      return undefined;
    },
    renew: (draft) => drafts.push(draft),
  });
  /** Presses a harmless key after some time and waits until the window would have looked. */
  const pressAfter = async (time: number) => {
    t.mock.timers.tick(time);
    terminal.press("\x1b[C");
    await sleep(800);
  };
  await sleep(800);
  assert.equal(count.published, 1);
  installed = "97.0.0";
  await pressAfter(4_000);
  assert.ok(!terminal.text.includes("is installed."), "the user was not away");
  await pressAfter(5_000);
  assert.ok(terminal.text.includes("Update dgrm 97.0.0 is installed."), "this computer is looked at each time");
  assert.equal(count.published, 1, "the network is not asked again so soon");
  installed = "98.0.0";
  t.mock.timers.tick(600_000);
  // The phone is told by a timer, the window and the network wait for the user.
  await until(() => phone().renewal?.version === "98.0.0", "the phone knows");
  assert.ok(!terminal.text.includes("98.0.0"), "nothing moves here while nobody is there");
  assert.equal(count.published, 1);

  out = "99.0.0";
  await pressAfter(0);
  assert.equal(count.published, 2);
  assert.ok(terminal.text.includes("Update dgrm 99.0.0 is out."));
  assert.ok(terminal.text.includes("[ Update and restart (Ctrl+R) ]"));
  assert.equal(count.install, 0);
  assert.deepEqual(phone().renewal, { version: "98.0.0", step: "offered" }, "only what is installed is for the phone");
  terminal.press("\x12");
  await until(() => terminal.text.includes("dgrm 99.0.0 was not installed, so"), "a failure is told");
  assert.match(terminal.text, /No made-up network\./);
  assert.deepEqual(drafts, []);
  terminal.press("\x12");
  assert.equal(await ended, 0);
  assert.deepEqual([count.install, drafts], [2, [""]]);
});

test("renew: asked from the phone, the restart is tried, waits for the work, and a second wish does not take it back", async (t) => {
  const drafts: string[] = [];
  let installed: string | undefined;
  let problem: string | undefined = "It is made up, in /made-up/place.";
  let refused = true;
  let tried = () => {};
  const rig = open(t, {
    ...ALONE,
    newer: () => installed,
    tryNewer: () => new Promise((resolve) => (tried = () => resolve(problem))),
    renew: (draft) => {
      if (refused) throw new Error("No room in /made-up/place.");
      drafts.push(draft);
    },
  });
  const { terminal, ended, write, told, phone, tasks } = rig;
  const reply = phoneOf(rig);
  const renew = () => reply({ renew: "99.0.0" }, undefined);
  await until(() => told().length > 1, "pi listens");
  assert.equal("renewal" in phone(), false);
  assert.equal(await renew(), "none");
  installed = "99.0.0";
  await until(() => phone().renewal !== undefined, "the phone is told without a key");
  assert.deepEqual(phone().renewal, { version: "99.0.0", step: "offered" });

  assert.equal(await renew(), "taken");
  await until(() => terminal.text.includes("Restart asked from the phone"), "the conversation says so");
  assert.deepEqual(phone().renewal, { version: "99.0.0", step: "trying" });
  tried();
  await until(() => phone().renewal?.step === "offered", "it does not start");
  assert.deepEqual(phone().renewal, { version: "99.0.0", step: "offered", failed: "check" });
  await until(() => terminal.text.includes("It is made up"), "the reason is here");

  problem = undefined;
  assert.equal(await renew(), "taken");
  tried();
  await until(() => phone().renewal?.step === "offered", "the change fails");
  assert.deepEqual(phone().renewal, { version: "99.0.0", step: "offered", failed: "restart" });
  assert.doesNotMatch(readFileSync(join(tasks, "ask.json"), "utf8"), /place/, "the reason can hold paths, so it stays here");

  refused = false;
  write("work");
  await until(() => terminal.text.includes("Stop (Esc)"), "the commander works");
  assert.equal(await renew(), "taken");
  tried();
  await until(() => phone().renewal?.step === "waiting", "it waits");
  assert.deepEqual(phone().renewal, { version: "99.0.0", step: "waiting" });
  assert.equal(await renew(), "taken");
  assert.equal(phone().renewal?.step, "waiting", "it is not taken back");
  assert.deepEqual(drafts, []);
  write("finish");
  for (const key of "half") terminal.press(key);
  assert.equal(await ended, 0);
  assert.deepEqual(drafts, ["half"]);
  assert.equal(existsSync(join(tasks, "ask.json")), false);
});

test("renew: from the phone it is refused while a form is open, and waits for one that came meanwhile", async (t) => {
  let renewed = 0;
  let tried = () => {};
  const rig = open(t, { ...ALONE, newer: () => "99.0.0", tryNewer: () => new Promise((resolve) => (tried = () => resolve(undefined))), renew: () => void renewed++ });
  const { ended, write, told, phone } = rig;
  const reply = phoneOf(rig);
  const renew = () => reply({ renew: "99.0.0", ask: undefined });
  await until(() => told().length > 1, "pi listens");
  write("ask me");
  await until(() => phone().open !== undefined, "the form is open");
  assert.equal(await renew(), "open");
  assert.equal(phone().renewal?.step, "offered");
  assert.equal(await reply(answerWith(phone, { chosen: [0] })), "taken");
  await until(() => phone().open === undefined, "it is answered");

  assert.equal(await renew(), "taken");
  await sleep(600);
  write("ask me");
  await until(() => phone().open !== undefined, "another form came");
  tried();
  await until(() => phone().renewal?.step === "waiting", "it waits");
  await sleep(600);
  assert.equal(renewed, 0, "what is filled in on the phone is not lost");
  const request = answerWith(phone, { chosen: [0] });
  // The window closes right after it, so the receipt may be gone already.
  void reply(request).catch(() => {});
  assert.equal(await ended, 0);
  assert.equal(renewed, 1);
});

test("renew: answering a card beside the work from the phone keeps the receipt and lets pi finish before the restart", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = mkdtempSync(join(tmpdir(), "dgrm-ui-beside-renew-"));
  const terminal = new Memory();
  const settings = join(dir, "settings.json");
  writeFileSync(settings, JSON.stringify({ templates: [{ id: "m1", model: "local/strong", thinking: "high" }] }));
  writeFileSync(join(dir, "session-1.jsonl"), `${JSON.stringify({ type: "session", version: 3, id: "made-up", cwd: "/made-up/shop" })}\n`);
  const agent = join(dir, "pi");
  mkdirSync(agent);
  writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages: [] }));
  // Stand-in for pi --mode rpc: exits on stdin EOF (as pi does), opens a beside card and finishes its turn, and starts a turn on the answer.
  const pi = join(dir, "beside-pi.mjs");
  const base = readFileSync(fileURLToPath(new URL("fake-rpc-pi.mjs", import.meta.url)), "utf8")
    .replace(
      'else if (record.type === "prompt" && record.message === "ask beside") {\n      beside("Landing");',
      'else if (record.type === "prompt" && record.message === "ask beside") {\n      send({ type: "agent_start" });\n      beside("Landing");\n      send({ type: "agent_settled" });',
    )
    .replace(
      'else if (record.type === "extension_ui_response") say("Thank you.");',
      'else if (record.type === "extension_ui_response") setTimeout(() => { send({ type: "agent_start" }); setTimeout(() => { note({ type: "landed" }); say("Landed."); }, 50); }, 50);',
    )
    .replace('process.stdin.on("end", () => note({ type: "end" }));', 'process.stdin.on("end", () => { note({ type: "end" }); process.exit(0); });');
  writeFileSync(pi, base);
  const tasks = join(dir, "tasks");
  const env = { FAKE_DIR: dir, DOGR_COMMANDER_CONFIG: settings, PI_CODING_AGENT_DIR: agent, XDG_STATE_HOME: join(dir, "state") };
  let renewed = 0;
  let tried = () => {};
  const ended = runUi(
    process.execPath,
    [pi],
    env,
    terminal,
    { ...ALONE, newer: () => "99.0.0", tryNewer: () => new Promise((resolve) => (tried = () => resolve(undefined))), renew: () => void renewed++ },
    tasks,
    { folder: askFolder(tasks)!, token: "made-up-token" },
  );
  t.after(async () => {
    terminal.press("\x07");
    for (let step = 0; step < 3; step++) terminal.press("\x1b");
    terminal.press("\x04");
    await ended;
    rmSync(dir, { recursive: true, force: true });
  }, { timeout: 20_000 });
  const phone = (): AskDocument => JSON.parse(readFileSync(join(tasks, "ask.json"), "utf8"));
  const put = (wish: object) => {
    const request = randomUUID();
    const file = join(tasks, "replies", request);
    writeFileSync(`${file}.tmp`, JSON.stringify({ schema: "dogr-pi-commander.reply/1", at: Date.now(), token: "made-up-token", ...wish }));
    renameSync(`${file}.tmp`, `${file}.json`);
    return request;
  };
  const records = (): string[] => {
    try {
      return readFileSync(join(dir, "rpc.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line).type);
    } catch {
      return [];
    }
  };
  const states = () => {
    try {
      return readFileSync(join(dir, "rpc.jsonl"), "utf8").split("\n").filter((line) => line.includes('"get_state"')).length;
    } catch {
      return 0;
    }
  };

  await until(() => states() > 0 && existsSync(join(tasks, "ask.json")) && phone().renewal?.step === "offered", "pi listens and the offer is written");
  const renewRequest = put({ renew: "99.0.0" });
  t.mock.timers.tick(250);
  assert.equal(phone().replies?.find((one) => one.request === renewRequest)?.outcome, "taken");

  const before = states();
  for (const key of "ask beside\r") terminal.press(key);
  await until(() => phone().open?.kind === "card" && states() > before, "the card beside the work is open and the turn ended");
  tried();
  await until(() => phone().renewal?.step === "waiting", "the restart waits for the card");
  // Advance to 4,500 ms so the next 250 ms beat takes the answer and the 5,000 ms beat follows right after.
  t.mock.timers.tick(4_250);
  assert.equal(renewed, 0, "waits while the card beside the work is open");

  const answerRequest = put({ ask: phone().open!.id, button: 0 });
  t.mock.timers.tick(250);
  t.mock.timers.tick(250);
  assert.equal(existsSync(join(tasks, "ask.json")), true, "ask.json stays so Collie can read the receipt");
  assert.equal(phone().replies?.find((one) => one.request === answerRequest)?.outcome, "taken");
  assert.equal(renewed, 0, "pi is not stopped before it acts on the answer");

  await until(() => (t.mock.timers.tick(250), renewed === 1), "the restart runs once pi is done");
  assert.equal(await ended, 0);
  const events = records();
  const [landed, end] = [events.indexOf("landed"), events.indexOf("end")];
  assert.ok(landed >= 0 && end > landed, "pi finished the turn started by the answer before stdin closed");
});

test("renew: an answer at the end of a run holds the restart until it was told, and one that nobody needs does not hold it for good", async (t) => {
  for (const [prompt, landed] of [["ask beside in a run", true], ["ask beside before shortening", true], ["ask beside for nobody", false]] as const) {
    const seen: boolean[] = [];
    const rig = open(t, { ...ALONE, newer: () => "99.0.0", renew: () => void seen.push(rig.terminal.text.includes("Landed.")) });
    const { ended, write, told, phone } = rig;
    const reply = phoneOf(rig);
    await until(() => told().length > 1, "pi listens");
    write(prompt);
    await until(() => phone().open !== undefined, "the card is open");
    assert.equal(await reply({ button: 0 }), "taken");
    assert.equal(await reply({ renew: "99.0.0", ask: undefined }), "taken");
    await until(() => existsSync(join(rig.tasks, "ask.json")) && phone().renewal?.step === "waiting", "the restart waits");
    assert.deepEqual(seen, []);
    for (let i = 0; i < 1_000 && !seen.length; i++) await sleep(20);
    assert.equal(seen.length, 1, "the restart comes");
    assert.equal(await ended, 0);
    assert.deepEqual(seen, [landed], prompt);
  }
});

test("renew: a card beside the work answered while shortening the conversation is delivered before the restart, and one nobody needs does not hold it for good", async (t) => {
  for (const delivers of [true, false]) {
    const dir = mkdtempSync(join(tmpdir(), "dgrm-ui-compact-renew-"));
    const terminal = new Memory();
    const settings = join(dir, "settings.json");
    writeFileSync(settings, JSON.stringify({ templates: [{ id: "m1", model: "local/strong", thinking: "high" }] }));
    writeFileSync(join(dir, "session-1.jsonl"), `${JSON.stringify({ type: "session", version: 3, id: "made-up", cwd: "/made-up/shop" })}\n`);
    const agent = join(dir, "pi");
    mkdirSync(agent);
    writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages: [] }));
    // Stand-in for pi --mode rpc: emits compaction_start/compaction_end around compaction, holds beside-card answers during it, and delivers afterwards when still needed.
    const pi = join(dir, "compact-pi.mjs");
    const deliver = delivers
      ? 'if (globalThis.untold) setTimeout(() => { send({ type: "agent_start" }); setTimeout(() => { note({ type: "landed" }); say("Landed."); }, 50); }, 1_200);'
      : "";
    const answer = delivers
      ? 'if (globalThis.compacting) globalThis.untold = true;\n      else { send({ type: "agent_start" }); setTimeout(() => { note({ type: "landed" }); say("Landed."); }, 50); }'
      : "";
    const base = readFileSync(fileURLToPath(new URL("fake-rpc-pi.mjs", import.meta.url)), "utf8")
      .replace(
        'else if (record.type === "prompt" && record.message === "ask beside") {\n      beside("Landing");',
        'else if (record.type === "prompt" && record.message === "ask beside") {\n      send({ type: "agent_start" });\n      beside("Landing");\n      send({ type: "agent_settled" });',
      )
      .replace(
        'else if (record.type === "compact") {\n      // Long enough to say something meanwhile.\n      setTimeout(() => send({ type: "response", command: "compact", success: true, data: { summary: "made up", tokensBefore: 120_000, estimatedTokensAfter: 20_000 } }), 300);',
        `else if (record.type === "compact") {\n      globalThis.compacting = true;\n      send({ type: "compaction_start", reason: "manual" });\n      setTimeout(() => {\n        globalThis.compacting = false;\n        send({ type: "compaction_end", reason: "manual", aborted: false, willRetry: false });\n        send({ type: "response", command: "compact", success: true, data: { summary: "made up", tokensBefore: 120_000, estimatedTokensAfter: 20_000 } });\n        ${deliver}\n      }, 5_300);`,
      )
      .replace('else if (record.type === "extension_ui_response") say("Thank you.");', `else if (record.type === "extension_ui_response") {\n      ${answer}\n    }`)
      .replace('process.stdin.on("end", () => note({ type: "end" }));', 'process.stdin.on("end", () => { note({ type: "end" }); process.exit(0); });');
    writeFileSync(pi, base);
    const tasks = join(dir, "tasks");
    const env = { FAKE_DIR: dir, DOGR_COMMANDER_CONFIG: settings, PI_CODING_AGENT_DIR: agent, XDG_STATE_HOME: join(dir, "state") };
    let renewed = 0;
    const ended = runUi(
      process.execPath,
      [pi],
      env,
      terminal,
      { ...ALONE, newer: () => "99.0.0", renew: () => void renewed++ },
      tasks,
      { folder: askFolder(tasks)!, token: "made-up-token" },
    );
    t.after(async () => {
      terminal.press("\x07");
      for (let step = 0; step < 3; step++) terminal.press("\x1b");
      terminal.press("\x04");
      await ended;
      rmSync(dir, { recursive: true, force: true });
    }, { timeout: 20_000 });
    const phone = (): AskDocument => JSON.parse(readFileSync(join(tasks, "ask.json"), "utf8"));
    const put = (wish: object) => {
      const request = randomUUID();
      const file = join(tasks, "replies", request);
      writeFileSync(`${file}.tmp`, JSON.stringify({ schema: "dogr-pi-commander.reply/1", at: Date.now(), token: "made-up-token", ...wish }));
      renameSync(`${file}.tmp`, `${file}.json`);
      return request;
    };
    const records = (): string[] => {
      try {
        return readFileSync(join(dir, "rpc.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line).type);
      } catch {
        return [];
      }
    };
    const states = () => {
      try {
        return readFileSync(join(dir, "rpc.jsonl"), "utf8").split("\n").filter((line) => line.includes('"get_state"')).length;
      } catch {
        return 0;
      }
    };

    await until(() => states() > 0 && existsSync(join(tasks, "ask.json")) && phone().renewal?.step === "offered", "pi listens and the offer is written");
    const before = states();
    for (const key of "ask beside\r") terminal.press(key);
    await until(() => phone().open?.kind === "card" && states() > before, "the card beside the work is open and the turn ended");
    terminal.press("\x07");
    await until(() => {
      const open = phone().open;
      return open?.kind === "card" && open.aside === true;
    }, "the card is put aside");
    for (const key of "/compact\r") terminal.press(key);
    await until(() => terminal.text.includes("shortening"), "compaction is under way");
    terminal.press("\x12");
    await until(() => phone().renewal?.step === "waiting", "the restart waits while shortening");

    const answerRequest = put({ ask: phone().open!.id, button: 0 });
    await until(() => phone().replies?.some((one) => one.request === answerRequest && one.outcome === "taken") === true, "the answer is taken during compaction");

    for (let i = 0; i < 800 && renewed === 0; i++) await sleep(20);
    assert.equal(renewed, 1, delivers ? "the restart runs once compaction and the answer's turn are done" : "an answer nobody needs does not hold the restart for good");
    assert.equal(await ended, 0);
    const events = records();
    if (delivers) {
      const [landed, end] = [events.indexOf("landed"), events.indexOf("end")];
      assert.ok(landed >= 0 && end > landed, "pi delivered the answer held during compaction before stdin closed");
    } else {
      assert.equal(events.includes("landed"), false, "no turn came of an answer nobody needs");
    }
  }
});

test("renew: what is installed by then is tried, and a newer published version is offered again when the phone's restart fails", async (t) => {
  let installed = "99.0.0";
  let published: string | undefined;
  const rig = open(t, { ...ALONE, newer: () => installed, published: async () => published, tryNewer: async () => "It is made up." });
  const { terminal, told, phone } = rig;
  await until(() => told().length > 1 && phone().renewal !== undefined, "the version is offered");
  installed = "99.0.1";
  terminal.press("\x12");
  await until(() => terminal.text.includes("dgrm 99.0.1 does not start"), "the version that was tried is named");
  assert.deepEqual(phone().renewal, { version: "99.0.1", step: "offered", failed: "check" });

  let installs = 0;
  published = "99.0.2";
  const install = async () => (installs++, "No made-up network.");
  const other = open(t, { ...ALONE, newer: () => installed, published: async () => published, install, tryNewer: async () => "It is made up." });
  await until(() => other.terminal.text.includes("Update and restart") && other.phone().renewal !== undefined, "the published version is offered");
  assert.equal(await phoneOf(other)({ renew: "99.0.1" }, undefined), "taken");
  await until(() => other.terminal.text.includes("dgrm 99.0.1 does not start"), "the installed one fails");
  other.terminal.press("\x12");
  await until(() => installs === 1, "the button is for the published one again");
});

test("window: the commander starts again for its plugins, once its work is done", async (t) => {
  const drafts: string[] = [];
  // A published version is not installed by the way: the button of the plugins does not say so.
  const more = { published: async () => "99.0.0", install: () => assert.fail("nobody asked for it") };
  const { terminal, ended, write, told, settings, phone } = open(t, { ...ALONE, ...more, renew: (draft) => drafts.push(draft) }, undefined, ["npm:made-up"]);
  await until(() => told().length > 1, "pi listens");
  write("work");
  await until(() => terminal.text.includes("Stop (Esc)"), "the commander works");
  for (const key of ["\x0f", "\t", "\t"]) terminal.press(key);
  await until(() => terminal.text.includes("Plugins of your pi"), "the page is open");
  assert.ok(!terminal.text.includes("Restart the commander"));
  // The keys are on the plugin, where the switch of the commander is the second one.
  for (const key of ["\x1b[C", "\r"]) terminal.press(key);
  await until(() => terminal.text.includes("[ Restart the commander to apply this ]"), "the restart is offered");
  assert.deepEqual(readSettings(settings).plugins, { "npm:made-up": { commander: true } });
  for (const key of ["\x1b[A", "\r"]) terminal.press(key);
  await until(() => terminal.text.includes("The commander starts again to change its plugins."), "it waits for the work");
  assert.equal("renewal" in phone(), false, "the version stays the same, so that is nothing for the phone");
  assert.deepEqual(drafts, []);
  // Taken back, no installed version is offered: there is none.
  terminal.written = "";
  for (const key of ["\x12", "\x0f", "\t", "\t"]) terminal.press(key);
  await until(() => terminal.text.includes("[ Restart the commander to apply this ]"), "it is offered on the page again");
  assert.ok(!terminal.text.includes("is installed. This window"), "nothing else is offered");
  terminal.press("\r");
  await until(() => terminal.text.includes("The commander starts again to change its plugins."), "it waits again");
  write("finish");
  assert.equal(await ended, 0);
  assert.deepEqual(drafts, [""]);
});

test("window: when pi ends before it said anything, the commander can start without plugins", async (t) => {
  const why: string[] = [];
  const { ended } = open(t, { ...ALONE, without: (text) => why.push(text) }, undefined, [], { FAKE_BROKEN: "--mode" });
  await ended;
  assert.equal(why.length, 1);
  assert.match(why[0]!, /Failed to load extension/);
  const { terminal } = open(t, { ...ALONE, failure: "made-up reason" });
  await until(() => /runs\s+without them[^]*made-up reason/.test(terminal.text), "the reason is shown");
});

test("window: the blocks have the colors of the terminal, also after its theme changed", async (t) => {
  t.after(() => setTerminalColors({}));
  const { terminal, told, write } = open(t);
  await until(() => told().length > 1, "pi listens");
  /** What begins the block of the user in a theme with this background. */
  const begin = (value: number) => {
    setTerminalColors({ background: { r: value, g: value, b: value } });
    const text = onBlock("blue", "").replace("\x1b[49m", "");
    setTerminalColors({});
    return text;
  };
  const [light, dark] = [begin(255), begin(0)];
  assert.notEqual(light, dark);
  // This terminal said nothing so far, so there are no blocks.
  write("hello");
  await until(() => terminal.text.includes("Heard hello."), "the answer is drawn");
  assert.ok(!terminal.written.includes("\x1b[48;"));

  const second = open(t, undefined, "ffff/ffff/ffff");
  await until(() => second.told().length > 1, "pi listens");
  second.write("hello");
  await until(() => second.terminal.written.includes(light), "the light blocks are drawn");
  second.terminal.background = "0000/0000/0000";
  // The terminal does not tell that it changed: the next key after a while asks.
  await sleep(2100);
  second.terminal.press("a");
  await until(() => second.terminal.written.includes(dark), "the dark blocks are drawn");
  second.terminal.press("\x7f");
});

test("window: the agents stand beside the conversation, or on a page of their own where there is no room", async (t) => {
  const { terminal, told, write, tasks } = open(t);
  /** What is drawn after this. */
  const after = async (act: () => void, look: () => boolean, what: string) => {
    terminal.written = "";
    act();
    await until(look, what);
  };
  await until(() => told().length > 1, "pi listens");
  assert.ok(!terminal.text.includes("Agents (Ctrl+T)"));
  const task = { role: "coder" as const, title: "CSV export", folder: "/made-up/shop", models: [{ model: "a/b" }], since: 1 };
  const folder = TaskFolder.create(tasks, task);
  folder.order({ kind: "instruction", text: "Write the export." });
  folder.note({ kind: "started", pid: process.pid });
  folder.note({ kind: "took", order: 0, at: 1 });
  folder.note({ kind: "busy", by: "commander" });
  await until(() => terminal.text.includes("Agents (Ctrl+T)"), "a narrow window has a button");
  assert.ok(!terminal.text.includes("Write the export."));
  await after(() => terminal.press("\x14"), () => /Back \(Esc\)[^]*→ Write the export\./.test(terminal.text), "the page is there");
  await after(() => terminal.press("\r"), () => /Commander to c1/.test(terminal.text), "everything of one agent is there");
  // What is said meanwhile shows without a key.
  await after(() => folder.note({ kind: "model", model: "c/d", after: "a/b" }), () => terminal.text.includes("Went from a/b to c/d"), "it follows");
  terminal.press("\x1b");
  await after(() => terminal.press("\x1b"), () => terminal.text.includes("Agents (Ctrl+T)"), "back to the conversation");

  await after(() => ((terminal.columns = 140), terminal.resized()), () => /Agents +Click one/.test(terminal.text), "a wide window shows both");
  assert.match(terminal.text, /→ Write the export\./);
  // The keys still belong to the box.
  await after(() => write("hello"), () => terminal.text.includes("Heard hello."), "the conversation goes on");
  // A click on the card opens a window above both sides, and one beside that window closes it without reaching what is below.
  const click = (x: number, y: number) => ["M", "m"].forEach((end) => terminal.press(`\x1b[<0;${x};${y}${end}`));
  await after(() => click(100, 4), () => /Commander to c1[^]*1 of 1/.test(terminal.text), "the card opens");
  terminal.press("x");
  await after(() => click(100, 4), () => terminal.text.includes("Heard hello."), "and closes");
  await sleep(100);
  assert.ok(!terminal.text.includes("Commander to c1"));
  // The keys belong to the box again, and what was typed above it did not get there.
  await after(() => write("again"), () => terminal.text.includes("Heard again."), "the box has the keys");
  await after(() => ((terminal.columns = 80), terminal.resized()), () => terminal.text.includes("Agents (Ctrl+T)"), "the window is narrow again");
});

test("window: the side with the agents is there from the start, without any agent, and stays when all are closed", async (t) => {
  const { terminal, told, write, tasks, view } = open(t);
  /** Draws the whole window anew, which only another width does, and returns what it shows at this one. */
  const whole = async (columns = 140) => {
    for (const width of [columns + 1, columns]) {
      terminal.written = "";
      terminal.columns = width;
      terminal.resized();
      await sleep(100);
    }
    return terminal.text;
  };
  /** Does something and waits until the window tells this. */
  const after = async (act: () => void, shown: RegExp) => {
    terminal.written = "";
    act();
    await until(() => shown.test(terminal.text), String(shown));
  };
  await until(() => told().length > 1, "pi listens");
  const fresh = await whole();
  assert.match(fresh, /Agents[^]*There are no agents\. Each one that the commander starts/);
  assert.ok(!fresh.includes("Click one"), "there is nothing to click");
  // Neither the key nor a click takes the keys from the box.
  const mouse = (code: number, x: number, end = "M") => terminal.press(`\x1b[<${code};${x};3${end}`);
  terminal.press("\x14");
  for (const end of ["M", "m"]) mouse(0, 100, end);
  await after(() => write("hello"), /Heard hello\./);
  // The line can be moved, and its place is kept.
  mouse(0, 72);
  mouse(32, 62);
  mouse(0, 62, "m");
  await until(() => existsSync(view), "the line was moved");
  assert.equal(Math.round(JSON.parse(readFileSync(view, "utf8")).share * 140), 60);

  const folder = TaskFolder.create(tasks, { role: "coder", title: "CSV export", folder: "/made-up/shop", models: [{ model: "a/b" }], since: 1 });
  await after(() => folder.note({ kind: "started", pid: process.pid }), /Click one[^]*CSV export/);
  await after(() => {
    folder.note({ kind: "ended" });
    folder.markSeen({ notes: 2, gone: true });
  }, /▸ No thread · 1 closed/);
  // A new conversation changes nothing about it.
  write("/new");
  await until(() => ofType(told, "new_session").length === 1, "a new conversation");
  assert.match(await whole(), /Agents +Click one[^]*▸ No thread · 1 closed/);
  // Without room for two sides there is still only one.
  const narrow = await whole(98);
  assert.match(narrow, /Agents \(Ctrl\+T\)/);
  assert.ok(!narrow.includes("No thread"));
});

test("window: agents that were closed before are there at once, and the conversation keeps their news until one is at work", async (t) => {
  const talk = new Talk();
  talk.entries = [{ kind: "news", text: "c1 is done", sense: "good", beside: true }];
  const terminal = new Memory();
  terminal.columns = 140;
  const actions = { shown: () => {}, returned: () => {} } as unknown as ConstructorParameters<typeof Screen>[1];
  const store = { read: () => ({}) } as unknown as ConstructorParameters<typeof Screen>[2];
  const screen = new Screen(talk, actions, store, terminal);
  t.after(() => screen.stop());
  const agent = (state: string) => ({ task: "c1", role: "coder", title: "Export", folder: "/made-up", model: "a/b", failedModels: [], state, userTyped: false });
  const drawn = async (state: string) => {
    screen.exchanges = [{ agent: agent(state), turns: [] }] as unknown as Screen["exchanges"];
    terminal.written = "";
    terminal.resized();
    await sleep(100);
    return terminal.text;
  };
  screen.start();
  const before = await drawn("gone");
  assert.ok(before.includes("c1 is done") && before.includes("▸ No thread · 1 closed"));
  assert.ok(!(await drawn("report")).includes("c1 is done"), "its card tells it");
  assert.ok(!(await drawn("gone")).includes("c1 is done"), "nothing jumps when it closes");
});

test("window: a thread whose agents are all closed folds, and the keys and a click unfold it", async (t) => {
  const { terminal, told, tasks } = open(t);
  terminal.columns = 140;
  await until(() => told().length > 1, "pi listens");
  const folder = TaskFolder.create(tasks, { role: "coder", title: "CSV export", folder: "/made-up/shop", models: [{ model: "a/b" }], since: 1 });
  folder.order({ kind: "instruction", text: "Write the export.", thread: "t1" });
  folder.note({ kind: "started", pid: process.pid });
  await until(() => terminal.text.includes("CSV export"), "the agent is there");
  /** Does something and waits until the window shows this. */
  const after = async (act: () => void, shown: RegExp) => {
    terminal.written = "";
    act();
    await until(() => shown.test(terminal.text), String(shown));
  };
  await after(() => {
    folder.note({ kind: "ended" });
    folder.markSeen({ notes: 2, gone: true });
  }, /▸ t1 · 1 closed/);
  assert.ok(!terminal.text.includes("CSV export"));
  terminal.press("\x14");
  await after(() => terminal.press("\r"), /▾ t1 · 1 closed[^]*CSV export/);
  const click = () => ["M", "m"].forEach((end) => terminal.press(`\x1b[<0;100;3${end}`));
  await after(click, /▸ t1 · 1 closed/);
  await after(click, /▾ t1 · 1 closed[^]*CSV export/);
  // Another agent makes the window read and draw everything again.
  const other = TaskFolder.create(tasks, { role: "coder", title: "Login page", folder: "/made-up/shop", models: [{ model: "a/b" }], since: 2 });
  await after(() => other.note({ kind: "started", pid: process.pid }), /Login page[^]*▾ t1 · 1 closed[^]*CSV export/);
  await after(() => {
    other.note({ kind: "ended" });
    other.markSeen({ notes: 2, gone: true });
  }, /▸ No thread · 1 closed/);
  await after(() => terminal.press("\r"), /▸ t1 · 1 closed/);
});

test("window: Enter in the window of a closed agent has the extension bring it back", async (t) => {
  const { terminal, told, tasks } = open(t);
  await until(() => told().length > 1, "pi listens");
  const folder = TaskFolder.create(tasks, { role: "coder", title: "CSV export", folder: "/made-up/shop", models: [{ model: "a/b" }], since: Date.now() });
  folder.note({ kind: "started", pid: process.pid });
  await until(() => terminal.text.includes("Agents (Ctrl+T)"), "the agent is there");
  folder.note({ kind: "ended" });
  folder.markSeen({ notes: 2, gone: true });
  terminal.press("\x14");
  await until(() => terminal.text.includes("▸ No thread · 1 closed"), "it is closed");
  terminal.press("\r");
  await until(() => terminal.text.includes("▾ No thread"), "it is unfolded");
  for (const key of ["\x1b[B", "\r"]) terminal.press(key);
  await until(() => terminal.text.includes("Bring back"), "its window is open");
  terminal.written = "";
  terminal.press("\r");
  await until(() => ofType(told, "prompt").at(-1)?.message === `/${BRING_BACK} c1`, "the extension is told");
  terminal.press("\x1b");
  await until(() => terminal.text.includes("Bringing c1 back"), "the user reads it");
});

test("window: the line between the sides follows the mouse and the keys, and its place is kept", async (t) => {
  const { terminal, told, tasks, view } = open(t);
  terminal.columns = 140;
  await until(() => told().length > 1, "pi listens");
  const folder = TaskFolder.create(tasks, { role: "coder", title: "CSV export", folder: "/made-up", models: [{ model: "a/b" }], since: 1 });
  folder.note({ kind: "started", pid: process.pid });
  await until(() => terminal.text.includes("CSV export"), "the agents are there");
  /** The columns of the conversation that were kept. */
  const kept = () => (existsSync(view) ? Math.round((JSON.parse(readFileSync(view, "utf8")).share ?? 0) * 140) : undefined);
  const mouse = (code: number, x: number, end = "M") => terminal.press(`\x1b[<${code};${x};20${end}`);
  /** Waits until the line is drawn at its new place: the mouse reaches what was drawn last. */
  const drawn = () => sleep(100);
  // The conversation has 70 columns; the line stands behind one empty column.
  mouse(0, 72);
  mouse(32, 66);
  mouse(32, 62);
  assert.equal(kept(), undefined, "nothing is written while it moves");
  mouse(0, 62, "m");
  await until(() => kept() === 60, "the mouse moved it");
  await drawn();
  // It stops where a side would become too narrow.
  mouse(0, 62);
  mouse(32, 3);
  mouse(0, 3, "m");
  await until(() => kept() === 36, "the conversation keeps its least width");
  terminal.press("\x14");
  terminal.press("\x1b[1;2C");
  await until(() => kept() === 40, "a key moved it");
  await drawn();
  // Two clicks bring it back to its own place.
  for (let i = 0; i < 2; i++) (mouse(0, 42), mouse(0, 42, "m"));
  await until(() => kept() === 0, "it is back");
});

test("leftWidth: each side keeps its least width", () => {
  assert.deepEqual([100, 159, 160, 200].map((width) => leftWidth(width)), [50, 80, 67, 84]);
  assert.deepEqual([0.01, 0.5, 0.99].map((share) => leftWidth(120, share)), [36, 60, 81]);
});

test("window: the wheel scrolls the side it is over and never the other one", async (t) => {
  const { terminal, told, write, tasks } = open(t);
  terminal.columns = 140;
  await until(() => told().length > 1, "pi listens");
  // Both sides are longer than the window.
  for (let i = 1; i <= 12; i++) {
    write(`text ${i}`);
    await until(() => terminal.text.includes(`Heard text ${i}.`), `answer ${i}`);
  }
  for (let i = 1; i <= 12; i++) {
    const folder = TaskFolder.create(tasks, { role: "coder", title: `piece ${i}`, folder: "/made-up", models: [{ model: "a/b" }], since: i });
    folder.order({ kind: "instruction", text: `Do ${i}.` });
    folder.note({ kind: "started", pid: process.pid });
  }
  await until(() => terminal.text.includes("piece 12"), "the agents are there");
  /** Turns the wheel by some steps over a column, up or down, and returns what was drawn then. */
  const wheel = async (x: number, up: boolean) => {
    terminal.written = "";
    // More steps than all cards have lines.
    for (let i = 0; i < 300; i++) terminal.press(`\x1b[<${up ? 64 : 65};${x};10M`);
    await sleep(200);
    return terminal.text;
  };
  // At its top the right side has nothing to scroll, and the conversation must not scroll in its place.
  assert.ok(!(await wheel(120, true)).includes("Heard text 1."));
  const right = await wheel(120, false);
  assert.ok(right.includes("piece 1 ") && !right.includes("Heard text 1."));
  // The bar is as wide as under the pointer, or it could hardly be seen.
  const thumb = "\x1b[37m█";
  assert.ok(terminal.written.includes(thumb));
  const left = await wheel(20, true);
  assert.ok(left.includes("Heard text 1.") && !left.includes("piece 12"));
  assert.ok(terminal.written.includes(thumb));
});

test("named: agents have the color of their role, and the text stays the same", () => {
  const text = "Sending c12 a new instruction; the debugger reads abc1.";
  const drawn = named(text);
  assert.equal(stripTerminalSequences(drawn), text);
  for (const [name, seat] of [["c12", "coder"], ["debugger", "debugger"]] as const) assert.ok(drawn.includes(bold(ink(SEAT_HUES[seat])(name))), name);
  assert.equal(drawn.split("\x1b[1m").length - 1, 2);
});

test("records: pieces are put together, and only a line feed ends a record", () => {
  const got: unknown[] = [];
  const take = records((record) => got.push(record));
  const bytes = Buffer.from('no record\n{"text":"a\u2028\u00e9"}\n{"n":1}\n{"n":');
  for (let at = 0; at < bytes.length; at += 3) take(bytes.subarray(at, at + 3));
  take(Buffer.from("2}\n"));
  assert.deepEqual(got, [{ text: "a\u2028\u00e9" }, { n: 1 }, { n: 2 }]);
});

test("asText: a text never runs a command of pi", () => {
  assert.equal(asText("/new"), " /new");
  assert.equal(asText("see /tmp"), "see /tmp");
});

test("buttons: a click presses the one under it, also when they stand below each other", () => {
  const pressed: number[] = [];
  const buttons = new Buttons(["Yes", "No"], (at) => pressed.push(at));
  const click = (x: number, y: number) => buttons.handleMouse({ type: "click", button: "left", x, y } as any);
  buttons.render(40);
  for (const x of [0, 8]) click(x, 0);
  assert.deepEqual(pressed, [0, 1]);
  buttons.render(10);
  click(1, 1);
  assert.deepEqual(pressed, [0, 1, 1]);
  assert.equal(click(30, 0), undefined);
});

/** The answers that pi got to its questions. */
const answersOf = (told: () => any[]) => ofType(told, "extension_ui_response");

/** Opens a window with a question of the program for which no work waits. */
async function besides(t: TestContext, prompt = "ask beside", resume?: Resume) {
  const window = open(t, resume);
  const { terminal, told, write } = window;
  await until(() => told().length > 1, "pi listens");
  const last = () => terminal.statuses.at(-1);
  write(prompt);
  await until(() => terminal.text.includes("Bring it in?"), "the card is drawn");
  return { ...window, last };
}

test("beside: put aside the question refuses nothing, the box is free, and a button brings it back", async (t) => {
  const { terminal, told, write, last } = await besides(t);
  assert.deepEqual(last(), waiting("Landing"));
  assert.match(terminal.text, /Esc puts it aside/);
  for (const [away, how] of [["\x1b", "Escape"], ["\x07", "Ctrl+G"], ["\x03", "Ctrl+C"]] as const) {
    await sleep(600);
    terminal.written = "";
    terminal.press(away);
    await until(() => terminal.text.includes("Decide: Landing (Ctrl+G)"), `${how} puts it aside`);
    assert.notEqual(last()?.state, "blocked");
    terminal.written = "";
    terminal.press("\x07");
    await until(() => terminal.text.includes("Bring it in?"), "it is back");
    assert.deepEqual(last(), waiting("Landing"));
  }
  terminal.press("\x1b");
  write("hello");
  await until(() => terminal.text.includes("Heard hello."), "the commander can be talked to");
  // A click beside it as well.
  terminal.press("\x07");
  await sleep(100);
  terminal.written = "";
  for (const end of ["M", "m"]) terminal.press(`\x1b[<0;2;2${end}`);
  await until(() => terminal.text.includes("Decide: Landing (Ctrl+G)"), "a click puts it aside");
  assert.deepEqual(answersOf(told), []);
  terminal.press("\x07");
  await sleep(600);
  terminal.press("\x1b[D");
  terminal.press("\r");
  await until(() => answersOf(told).length > 0, "pi is answered");
  assert.deepEqual(answersOf(told), [{ type: "extension_ui_response", id: "b1", confirmed: true }]);
});

test("beside: a question that holds up the work comes first, and a form is not hidden by one that is aside", async (t) => {
  const { terminal, told, write, last } = await besides(t);
  await sleep(600);
  terminal.press("\x1b");
  write("ask me later");
  terminal.press("\x07");
  await until(() => ofType(told, "later").length === 1, "the form is open below");
  assert.deepEqual(last(), waiting("Landing"));
  await sleep(600);
  terminal.press("\x1b");
  assert.deepEqual(last(), ASKED);
  await sleep(600);
  terminal.press("\x1b");
  assert.equal(last()?.state, "working");
  write("ask later");
  terminal.press("\x07");
  assert.deepEqual(last(), waiting("Landing"), "the question comes back before the form");
  await until(() => ofType(told, "later").length === 2, "the other one is there");
  await until(() => last()?.message === "New branch", "it is on top");
  await sleep(600);
  terminal.press("\x1b");
  await until(() => answersOf(told).length > 0, "Escape refuses that one");
  assert.deepEqual(answersOf(told), [{ type: "extension_ui_response", id: "q1", confirmed: false }]);
  assert.deepEqual(last(), waiting("Landing"));
  // It has just come back, so a second Escape that was meant for the other one does not put it aside.
  terminal.press("\x1b");
  assert.deepEqual(last(), waiting("Landing"));
  await sleep(600);
});

test("beside: stopping the run and beginning anew refuse nothing; our extension takes the question back", async (t) => {
  const { terminal, told, write, phone } = await besides(t);
  await sleep(600);
  terminal.press("\x1b");
  write("work");
  await until(() => terminal.text.includes("Stop (Esc)"), "the commander works");
  terminal.press("\x1b");
  await until(() => ofType(told, "abort").length === 1, "the run is stopped");
  assert.equal(phone().open?.kind, "card");
  write("/new");
  await sleep(600);
  terminal.press("\x1b[D");
  terminal.press("\r");
  await until(() => ofType(told, "new_session").length === 1, "a new conversation");
  write("take back");
  await until(() => phone().open === undefined, "it is gone");
  assert.deepEqual([answersOf(told), phone().closed.at(-1)?.how], [[], "gone"]);
});

test("beside: /stop takes a question back even when no agent works", async (t) => {
  for (const busy of [false, true]) {
    const { terminal, told, write } = await besides(t);
    await sleep(600);
    terminal.press("\x1b");
    if (busy) {
      write("work");
      await until(() => terminal.text.includes("Stop (Esc)"), "the commander works");
    }
    write("/stop");
    await sleep(600);
    if (terminal.text.includes("Stop all work?")) {
      terminal.press("\x1b[D");
      terminal.press("\r");
    }
    await until(() => ofType(told, "prompt").some((record) => record.message === `/${STOP_ALL}`), `/${STOP_ALL} is sent (${busy ? "busy" : "idle"})`);
    assert.deepEqual(answersOf(told), [], "taking back is not an answer");
  }
});

test("beside: /stop takes back what was agreed to, also when nothing is open or at work", async (t) => {
  for (const busy of [false, true]) {
    const { terminal, told, write } = await besides(t);
    await sleep(600);
    terminal.press("\x1b[D");
    terminal.press("\r");
    await until(() => answersOf(told).length > 0, "it is agreed to");
    if (busy) {
      write("work");
      await until(() => terminal.text.includes("Stop (Esc)"), "the commander works");
    }
    write("/stop");
    const sent = () => ofType(told, "prompt").filter((record) => record.message === `/${STOP_ALL} ${STOP_RUN}`).length;
    await until(() => sent() === 1, "the extension takes it back");
    assert.equal(ofType(told, "abort").length, 0, "and stops the run itself");
    assert.ok(!terminal.text.includes("Stop all work?"));
  }
});

test("beside: a newer version does not wait for it", async (t) => {
  let renewed = 0;
  const { terminal, told, ended, write } = await besides(t, "ask beside", { ...ALONE, newer: () => "99.0.0", renew: () => void renewed++ });
  await sleep(600);
  terminal.press("\x1b");
  write("hello");
  await until(() => terminal.text.includes("Heard hello."), "nothing is under way any more");
  terminal.press("\x12");
  await ended;
  assert.deepEqual([renewed, answersOf(told)], [1, []]);
});

test("beside: without the user it is agreed to, but not while it is aside", async (t) => {
  for (const prompt of ["ask beside passed", "ask beside"]) {
    const { terminal, told, settings } = await besides(t, prompt);
    await sleep(600);
    terminal.press("\x1b");
    attend(settings, { confirmations: { on: true, seconds: 1 } });
    await sleep(2_500);
    assert.deepEqual(answersOf(told), [], "it is aside");
    terminal.press("\x07");
    await until(() => answersOf(told).length > 0, "it is answered");
    assert.equal(answersOf(told)[0].confirmed, true);
  }
});

test("beside: put aside, it is not agreed to at once either", async (t) => {
  const { terminal, told, write, settings } = await besides(t, "ask beside passed");
  await sleep(600);
  terminal.press("\x1b");
  attend(settings, { confirmations: { on: true, seconds: 0 } });
  write("hello");
  await until(() => terminal.text.includes("Heard hello."), "something came of pi");
  await sleep(300);
  assert.deepEqual(answersOf(told), []);
});

test("beside: the phone is told whether it is aside, and can answer it there", async (t) => {
  const rig = await besides(t);
  const { terminal, told, write, phone } = rig;
  await until(() => phone().open !== undefined, "it is written");
  const { id, ...card } = phone().open as any;
  const buttons = [{ label: "Yes", phone: true }, { label: "No", phone: true }];
  assert.deepEqual(card, { kind: "card", aside: false, title: "Landing", message: "Bring it in?", buttons });
  await sleep(600);
  terminal.press("\x1b");
  await until(() => (phone().open as any).aside === true, "it is aside");
  assert.equal(phone().open!.id, id);
  // One that holds up the work is what the phone shows then, and has no such field.
  write("ask");
  await until(() => phone().open?.id !== id, "the other one is on top");
  assert.ok(!("aside" in phone().open!));
  await sleep(600);
  terminal.press("\r");
  await until(() => phone().open?.id === id, "it is what waits again");
  assert.equal(await phoneOf(rig)({ button: 0 }), "taken");
  await until(() => answersOf(told).length === 2, "pi is answered");
  assert.deepEqual(answersOf(told)[1], { type: "extension_ui_response", id: "b1", confirmed: true });
});

test("card: a click counts a moment after it appeared", () => {
  const pressed: number[] = [];
  let now = 0;
  const question = { id: "1", title: "New branch", message: "Switch anyway?", choices: [{ label: "Yes", reply: {} }, { label: "No", reply: {} }] };
  const card = new Card(question, (at) => pressed.push(at), () => 20, () => now);
  const lines = card.render(60).map((line) => stripTerminalSequences(line));
  const y = lines.findIndex((line) => line.includes("Yes"));
  const click = () => card.handleMouse({ type: "click", button: "left", x: lines[y]!.indexOf("Yes"), y, width: 60 } as any);
  click();
  assert.deepEqual(pressed, []);
  now = 1000;
  click();
  assert.deepEqual(pressed, [0]);
});

test("card: a long text scrolls, and its buttons stay where they are", () => {
  const pressed: number[] = [];
  let now = 0;
  const message = `May it?\n\ncontent:\n${Array.from({ length: 40 }, (_none, at) => `  line ${at + 1} ${"word ".repeat(at === 0 ? 20 : 1)}`).join("\n")}`;
  const question = { id: "1", title: "plugin: tool", message, choices: [{ label: "Yes", reply: {} }, { label: "No", reply: {} }] };
  const card = new Card(question, (at) => pressed.push(at), () => 16, () => now);
  now = 1000;
  const lines = () => card.render(60).map((line) => stripTerminalSequences(line));
  assert.equal(lines().length, 16);
  assert.match(lines()[6]!, /^│ {3}line 1 word/);
  assert.match(lines()[7]!, /^│ {3}word/, "a wrapped line keeps its indent");
  assert.match(lines().at(-1)!, /scroll .* 1-10 of 4\d ─╯$/);
  const buttons = lines().at(-2)!;
  assert.match(buttons, /Yes.*No/);
  card.handleInput("\x1b[F");
  assert.match(lines().at(-4)!, /line 40/);
  assert.equal(lines().at(-2), buttons);
  card.handleMouse({ type: "wheel", x: 5, y: 5, width: 60, wheelDelta: -3 } as any);
  assert.match(lines().at(-4)!, /line 37/);
  card.handleMouse({ type: "click", button: "left", x: buttons.indexOf("Yes"), y: 14, width: 60 } as any);
  card.handleInput("\x1b");
  assert.deepEqual(pressed, [0, 1]);
});

test("card: a short question gets a small window, and the arrows choose there", () => {
  const pressed: number[] = [];
  let now = 0;
  const question = { id: "1", title: "New branch", message: "Switch anyway?", choices: [{ label: "Yes", reply: {} }, { label: "No", reply: {} }] };
  const card = new Card(question, (at) => pressed.push(at), () => 20, () => now);
  assert.ok(card.width(110) < 60);
  assert.equal(card.width(30), 30);
  assert.equal(card.render(card.width(110)).length, 7);
  now = 1000;
  card.handleInput("\x1b[A");
  card.handleInput("\r");
  assert.deepEqual(pressed, [0]);
});

test("transcript: every text begins in the same column, and only steps stand close together", (t) => {
  t.after(() => setTerminalColors({}));
  const talk = new Talk();
  const line = (text: string, tone: "info" | "warning") => ({ kind: "line", text, tone }) as const;
  talk.entries = [
    { kind: "user", text: "text of the user" },
    line("text of a step", "info"),
    // Two calls in a row would be one line.
    { ...line("text of another step", "info"), notice: true },
    { kind: "commander", text: "text of the commander" },
    { kind: "news", text: "text of the news", sense: "good" },
    { kind: "news", text: "text of more news", sense: "bad" },
    line("text of a warning", "warning"),
  ];
  /** The lines from the user on. */
  const lines = () => {
    const all = new Transcript(talk, () => 40, () => false).render(50).map((each) => stripTerminalSequences(each).trimEnd());
    return all.slice(all.findIndex((each) => each.includes("text of the user")));
  };
  for (const text of lines().filter(Boolean)) assert.equal(text.indexOf("text"), 2, text);
  // Without blocks a bar says who speaks, and it needs no empty lines around the text.
  const gaps = () => lines().join("\n").split(/text of [\w ]+/).map((between) => between.split("\n").length - 1);
  assert.deepEqual(gaps(), [0, 2, 1, 2, 2, 2, 2, 0]);
  setTerminalColors({ background: { r: 255, g: 255, b: 255 } });
  // Each block has an empty line of its own above and below its text.
  assert.deepEqual(gaps(), [0, 3, 1, 2, 3, 4, 3, 0]);
});

test("steps: several in a row are one line that a click opens and closes, and it stays in view", () => {
  const talk = new Talk();
  const call = (name: string, args: object = {}) => talk.apply({ type: "tool_execution_start", toolName: name, args });
  const transcript = new Transcript(talk, () => 40, () => true);
  /** Draws everything in a view of ten lines, as the window does, and returns the lines from the text of the user on. */
  const lines = (width = 60) => {
    const all = transcript.render(width).map(stripTerminalSequences);
    transcript.view.updateLayout(all.length, 10, () => {});
    return all.slice(all.findIndex((each) => each.includes("Go on.")) + 1).filter(Boolean);
  };
  /** Clicks the line that begins with a text. */
  const click = (text: string) => {
    const y = transcript.render(60).findIndex((each) => stripTerminalSequences(each).startsWith(text));
    assert.ok(y >= 0, text);
    return transcript.handleMouse({ type: "click", button: "left", x: 1, y } as any);
  };
  talk.said("Go on.");
  call("space_status");
  assert.deepEqual(lines(), ["› Looked at the space"], "one alone needs no line of its own");
  for (let i = 0; i < 20; i++) {
    call("task_report", { task: "c6" });
    // The side with the agents shows it, so it does not part the others.
    call("agent_answer", { task: "c6" });
    call("ctx_search");
  }
  assert.deepEqual(lines(), ["▸ 41 steps: Looked at the space, 20× Reading the report o…"]);
  assert.deepEqual(lines(100), ["▸ 41 steps: Looked at the space, 20× Reading the report of c6, 20× ctx search"]);
  for (const width of [3, 12, 30]) assert.ok(visibleWidth(transcript.render(width).at(-1)!) <= width, `${width}`);

  lines();
  const { scrollTop } = transcript.view;
  assert.equal(transcript.view.isFollowingEnd, true);
  assert.ok(click("▸ 41 steps"));
  const open = lines();
  assert.deepEqual([open.length, ...open.slice(0, 3)], [42, "▾ 41 steps", "› Looked at the space", "› Reading the report of c6"]);
  assert.deepEqual([transcript.view.scrollTop, transcript.view.isFollowingEnd], [scrollTop, false], "the clicked line stays where it was");
  assert.equal(click("› Looked at the space"), undefined);
  // It stays open while more comes in.
  call("project_facts");
  assert.deepEqual([lines()[0], lines().at(-1)], ["▾ 42 steps", "› Looked at the project"]);
  assert.ok(click("▾ 42 steps"));
  assert.equal(lines().length, 1);
  assert.equal(transcript.view.isFollowingEnd, true, "closed, the view goes on with what is new");

  // What the user has to see is not folded away, and parts the steps before and after it.
  talk.apply({ type: "tool_execution_end", toolName: "project_facts", isError: true, result: { content: [{ type: "text", text: "Made-up failure" }] } });
  call("ctx_search");
  talk.note("New branch: Yes", "info");
  call("project_facts");
  call("project_facts");
  assert.deepEqual(lines().slice(1), ["  Made-up failure", "› ctx search", "› New branch: Yes", "▸ 2 steps: 2× Looked at the project"]);
  click("▸ 2 steps");
  assert.equal(lines()[0]!.slice(0, 10), "▸ 42 steps", "only the clicked ones open");
  assert.equal(transcript.view.isFollowingEnd, true, "a short list leaves its line in view");
});

test("pictures: one that the user names goes to pi with the text, also when the text has to wait", async (t) => {
  const { terminal, told, write, tasks } = open(t);
  const prompts = () => told().filter((record) => record.type === "prompt");
  await until(() => told().length > 1, "pi listens");
  mkdirSync(tasks, { recursive: true });
  const [png, heic] = [join(tasks, "made up.png"), join(tasks, "photo.heic")];
  writeFileSync(png, Buffer.from("\x89PNG\r\n\x1a\nmade up", "latin1"));
  writeFileSync(heic, "made up");
  const image = { type: "image", mimeType: "image/png", data: readFileSync(png).toString("base64") };
  write(`'${png}' what is wrong here?`);
  await until(() => terminal.text.includes("The picture was sent along"), "the conversation says so");
  await until(() => prompts().length === 1, "it is sent");
  assert.deepEqual([prompts()[0].message, prompts()[0].images], [`'${png}' what is wrong here?`, [image]]);
  write(`and ${heic}`);
  await until(() => terminal.text.includes("Not sent along: photo.heic. A text can take 10 pictures along: PNG, JPEG,"), "it is told what cannot be sent");
  await until(() => prompts().length === 2, "the text is sent all the same");
  assert.equal("images" in prompts()[1], false);
  // While pi shortens the conversation it takes no text.
  write("/compact");
  await until(() => terminal.text.includes("shortening"), "it is shortened");
  write(`again '${png}'`);
  assert.equal(prompts().length, 2);
  await until(() => prompts().length === 3, "it is sent afterwards");
  assert.deepEqual(prompts()[2].images, [image]);
});

test("steps: a click in the window opens them", async (t) => {
  const { terminal, told, write } = open(t);
  await until(() => told().length > 1, "pi listens");
  write("look around");
  await until(() => terminal.text.includes("▸ 48 steps: 24× Reading the report of c6, 24× ctx search"), "one line stands for them");
  assert.ok(!terminal.text.includes("› ctx search"));
  /** Clicks once into every line above the box; only one of them has something to click. */
  const click = () => {
    terminal.written = "";
    for (let y = 1; y <= 22; y++) for (const end of ["M", "m"]) terminal.press(`\x1b[<0;5;${y}${end}`);
  };
  click();
  await until(() => /▾ 48 steps[^]*› Reading the report of c6[^]*› ctx search/.test(terminal.text), "they are shown below their line");
  click();
  await until(() => terminal.text.includes("▸ 48 steps"), "they are folded again");
});

test("update line: the button stands behind the text, and a click finds it at every width", () => {
  let pressed = 0;
  const line = new UpdateLine(() => pressed++);
  assert.deepEqual(line.render(100), []);
  line.renewal = { version: "99.0.0", step: "offered" };
  for (const [width, lines, said] of [[100, 1, true], [60, 1, false], [40, 2, false]] as const) {
    const drawn = line.render(width).map(stripTerminalSequences);
    assert.equal(drawn.length, lines, `${width}`);
    assert.match(drawn[0]!, /Update dgrm 99\.0\.0 is installed\./);
    assert.equal(drawn[0]!.includes("still runs"), said);
    assert.ok(drawn.every((each) => each.length <= width));
    const y = drawn.length - 1;
    const x = drawn[y]!.indexOf("Restart dgrm (Ctrl+R)");
    const before = pressed;
    line.handleMouse({ type: "click", button: "left", x, y } as any);
    assert.equal(pressed, before + 1, `${width}`);
    line.handleMouse({ type: "click", button: "left", x: x - 6, y } as any);
    assert.equal(pressed, before + 1, "beside it nothing happens");
  }
  // One that is only published says so, and the button says that it installs something.
  line.renewal = { version: "99.0.0", step: "offered", away: true };
  assert.match(line.render(100).map(stripTerminalSequences).join("\n"), /dgrm 99\.0\.0 is out\. This window still runs .*Update and restart \(Ctrl\+R\)/);
  line.renewal = { version: "99.0.0", step: "installing", away: true };
  assert.match(line.render(100).map(stripTerminalSequences).join("\n"), /Installing dgrm 99\.0\.0\.\.\./);
  // The same version starts again only for its plugins, and that is no update.
  line.renewal = { version: VERSION, step: "waiting" };
  assert.match(line.render(130).map(stripTerminalSequences).join("\n"), /Plugins The commander starts again to change its plugins\. .*Restarting when done/);
});

test("spinner: it turns while an agent works, although the commander rests, and stands still afterwards", async (t) => {
  const { terminal, told, tasks } = open(t);
  await until(() => told().length > 1, "pi listens");
  const pictures = () => new Set(terminal.text.match(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/g));
  await sleep(300);
  assert.equal(pictures().size, 0);
  const folder = TaskFolder.create(tasks, { role: "coder", title: "Export", folder: "/made-up/shop", models: [{ model: "local/strong" }], since: 1 });
  folder.note({ kind: "started", pid: process.pid });
  await until(() => pictures().size >= 5, "the spinner turns");
  folder.note({ kind: "ended" });
  await sleep(1500);
  terminal.written = "";
  await sleep(500);
  assert.equal(pictures().size, 0);
});

test("footer: the numbers of the session and the words of plugins stand in the last line and follow the conversation", async (t) => {
  const { terminal, told, write } = open(t);
  const after = async (act: () => void, look: () => boolean, what: string) => {
    terminal.written = "";
    act();
    await until(look, what);
  };
  await until(() => terminal.text.includes("↑1.0k $0.500 12.3%/200k"), "the numbers are drawn");
  write("plugin status");
  await until(() => terminal.text.includes("12.3%/200k · MCP: 3 servers enabled"), "the words of a plugin follow them");
  const asked = () => ofType(told, "get_session_stats").length;
  const before = asked();
  write("hello");
  await until(() => terminal.text.includes("Heard hello.") && asked() > before, "an answer of the model has them asked for anew");
  // Drawn as a whole: without buttons the numbers stand right below the box.
  const below = /\x1b\[29;1H[^]*╯[^]*\x1b\[30;1H[^]*↑\d/;
  await after(() => ((terminal.columns = 70), terminal.resized()), () => below.test(terminal.written), "nothing is between the box and the numbers");
  // The line stands at the very bottom, in a narrow window, too.
  terminal.columns = 24;
  terminal.written = "";
  terminal.resized();
  await until(() => /\$0\.500[^\n]*\.\.\./.test(terminal.text), "it is cut to the width");
  terminal.columns = 80;
  terminal.resized();
  terminal.written = "";
  write("/new");
  await until(() => terminal.text.includes("2.0k"), "the numbers are those of the new conversation");
});
