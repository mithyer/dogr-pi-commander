// The window of the commander with a stand-in for pi and a terminal in memory.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { type Terminal, stripTerminalSequences } from "@earendil-works/pi-tui";
import { asText, records, runUi } from "../src/ui/run.ts";
import { Buttons, Card } from "../src/ui/screen.ts";

/** A terminal that keeps what is written to it and lets a test press keys. */
class Memory implements Terminal {
  written = "";
  press: (data: string) => void = () => {};
  readonly columns = 80;
  readonly rows = 30;
  readonly kittyProtocolActive = false;
  start(onInput: (data: string) => void): void {
    this.press = onInput;
  }
  write(data: string): void {
    this.written += data;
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
  setProgramStatus(): void {}
  /** Everything that was drawn, without colors and positions. */
  get text(): string {
    return stripTerminalSequences(this.written);
  }
}

/** Waits until something is true. */
async function until(true_: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500 && !true_(); i++) await sleep(20);
  assert.ok(true_(), what);
}

/** Starts the window over the stand-in and returns what a test needs. */
function open(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-ui-"));
  const terminal = new Memory();
  const pi = fileURLToPath(new URL("fake-rpc-pi.mjs", import.meta.url));
  const ended = runUi(process.execPath, [pi], { FAKE_DIR: dir }, terminal);
  t.after(async () => {
    terminal.press("\x04");
    await ended;
    rmSync(dir, { recursive: true, force: true });
  });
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
  return { terminal, ended, told, write };
}

test("window: text goes to pi as text, and what comes back is drawn", async (t) => {
  const { terminal, told, write, ended } = open(t);
  await until(() => told().some((record) => record.type === "get_messages"), "the history is asked for");
  assert.deepEqual(told()[0].args, ["--mode", "rpc"]);
  write("hello");
  await until(() => terminal.text.includes("Heard hello."), "the answer is drawn");
  write("/quit");
  await until(() => terminal.text.includes("Heard /quit."), "a slash is only a sign");
  assert.deepEqual(told().filter((record) => record.type === "prompt").map((record) => record.message), ["hello", " /quit"]);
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
  terminal.press("\x1b[D");
  terminal.press("\r");
  await until(() => terminal.text.includes("Thank you."), "pi was answered");
  assert.deepEqual(answers(), [{ type: "extension_ui_response", id: "q1", confirmed: true }]);
});

test("window: starting over needs the key twice; stopping answers the question with the harmless button", async (t) => {
  const { terminal, told, write } = open(t);
  await until(() => told().length > 1, "pi listens");
  terminal.press("\x0e");
  assert.ok(!told().some((record) => record.type === "new_session"));
  terminal.press("\x0e");
  await until(() => told().some((record) => record.type === "new_session"), "a new conversation");
  write("ask");
  await until(() => terminal.text.includes("Switch anyway?"), "the card is drawn");
  await sleep(600);
  terminal.press("\x1b");
  await until(() => told().some((record) => record.type === "extension_ui_response"), "Escape answers");
  assert.equal(told().find((record) => record.type === "extension_ui_response").confirmed, false);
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

test("card: a click counts a moment after it appeared", () => {
  const pressed: number[] = [];
  let now = 0;
  const question = { id: "1", title: "New branch", message: "Switch anyway?", choices: [{ label: "Yes", reply: {} }, { label: "No", reply: {} }] };
  const card = new Card(question, (at) => pressed.push(at), () => now);
  const lines = card.render(60).map((line) => stripTerminalSequences(line));
  const y = lines.findIndex((line) => line.includes("[ Yes ]"));
  const click = () => card.handleMouse({ type: "click", button: "left", x: lines[y]!.indexOf("[ Yes ]") + 1, y, width: 60 } as any);
  click();
  assert.deepEqual(pressed, []);
  now = 1000;
  click();
  assert.deepEqual(pressed, [0]);
});
