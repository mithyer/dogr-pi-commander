// The open question as it is written for the phone.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { type Ask, type AskDocument, AskFile, askFolder, fromPhone } from "../src/phone.ts";
import type { Asked } from "../src/questions.ts";
import { ALWAYS, NO, NOT_READ, SESSION, VERBS, YES, changeButtons } from "../src/unattended.ts";

/** A folder that is gone after the test. */
function folderFor(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-phone-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Makes the file of a commander, and what reads it. */
function made(t: TestContext) {
  const dir = folderFor(t);
  const file = join(dir, "ask.json");
  const asks = new AskFile(dir, "made-up-token");
  const read = (): AskDocument => JSON.parse(readFileSync(file, "utf8"));
  return { dir, file, asks, read };
}

const card = (title = "Push", labels: string[] = [YES, NO]): Extract<Ask, { kind: "card" }> => ({
  kind: "card",
  about: { title, message: "Two commits", choices: labels.map((label) => ({ label })) },
});
const asked = (question: string): Asked => ({ topic: "made up", question, options: [{ label: "one", what: "It is one.", pros: ["good"], cons: [] }] });
const form = (about: Asked[], aside = false): Extract<Ask, { kind: "form" }> => ({ kind: "form", about, aside });

/** Every place where the commander asks with buttons: how the call begins, and its buttons with whether the phone may press each. */
const PLACES: { call: string; buttons: [string, boolean][][] }[] = [
  // `confirm` has two buttons, see `Talk`.
  { call: "ctx.ui.confirm(title, `${about}\\n\\n${question}`)", buttons: [[[YES, true], [NO, true]]] },
  { call: "ctx.ui.confirm(title, `${question}\\n${each}\\n\\n${listCall(input)}`)", buttons: [[[YES, true], [NO, true]]] },
  { call: 'ctx.ui.confirm("Read your pane", question)', buttons: [[[YES, true], [NO, true]]] },
  {
    call: "ctx.ui.select(text, [...(offers ? [commit] : []), leave, stop])",
    buttons: [
      [["Commit, then start", true], ["Leave them and start", true], ["Do not start", true]],
      [["Commit, then switch", true], ["Leave them and switch", true], ["Do not switch", true]],
      [["Commit, then open it", true], ["Leave them and open it", true], ["Do not open it", true]],
      [["Leave them and start", true], ["Do not start", true]],
    ],
  },
  {
    call: "ctx.ui.select(`${title}\\n${question}\\n\\n${covers}\\n\\n${listCall(input)}`, [button, YES, NO])",
    buttons: [
      [["Always allow", false], [YES, true], [NO, true]],
      [["Allow this session", false], [YES, true], [NO, true]],
    ],
  },
  {
    call: "ctx.ui.select(`Which conversation is in ${where}? The commander asks to read it. ${terms}`, [...options, NOT_READ])",
    buttons: [[["1. Add an export (1/1/2026, 10:00:00 AM)", true], ["2. Always allow (1/1/2026, 9:00:00 AM)", true], ["Do not read", true]]],
  },
];

test("buttons: every question dgrm can ask, and what the phone may press", () => {
  const source = readFileSync(new URL("../extensions/commander.ts", import.meta.url), "utf8");
  // A new question, or another button on an old one, has to be added above, with whether the phone may press it.
  assert.equal(source.match(/\bui\s*\.\s*(confirm|select)\b/g)?.length, PLACES.length, "a place where something is asked is not on the list");
  for (const { call, buttons } of PLACES) {
    assert.ok(source.includes(call), `this question changed: ${call}`);
    for (const each of buttons) assert.deepEqual(fromPhone(each.map(([label]) => label)), each.map(([, may]) => may), JSON.stringify(each));
  }
  // The words of the buttons themselves, so that none is renamed without a look at this.
  assert.deepEqual([YES, NO, ALWAYS, SESSION, NOT_READ], ["Yes", "No", "Always allow", "Allow this session", "Do not read"]);
  assert.deepEqual(VERBS.map((verb) => Object.values(changeButtons(verb))), PLACES[3]!.buttons.slice(0, 3).map((each) => each.map(([label]) => label)));
  // Nothing else in the program asks with buttons.
  const src = new URL("../src/", import.meta.url);
  for (const name of readdirSync(src, { recursive: true, encoding: "utf8" }).filter((each) => each.endsWith(".ts"))) {
    assert.doesNotMatch(readFileSync(new URL(name, src), "utf8"), /\bui\s*\.\s*(confirm|select)\(/, name);
  }
});

test("buttons: whatever is not on the list can only be pressed at the computer", () => {
  assert.deepEqual(fromPhone(["Delete all", "Yes, always", "yes", "Cancel"]), [false, false, false, false]);
  assert.deepEqual(fromPhone(["Leave them and delete all", "Do not ask again"]), [false, false]);
  // Names count only beside the button that reads none, and only with their number.
  assert.deepEqual(fromPhone(["1. Add an export", NO]), [false, true]);
  assert.deepEqual(fromPhone([ALWAYS, "1. Add an export", NOT_READ]), [false, true, true]);
  assert.deepEqual(fromPhone([]), []);
});

test("folder: for this user alone, named without links, and no reason to stop when it cannot be made", (t) => {
  const dir = folderFor(t);
  const place = join(dir, "state", "key");
  assert.equal(askFolder(place), place);
  assert.equal(statSync(place).mode & 0o777, 0o700);
  chmodSync(place, 0o755);
  symlinkSync(join(dir, "state"), join(dir, "link"));
  assert.equal(askFolder(join(dir, "link", "key")), place);
  assert.equal(statSync(place).mode & 0o777, 0o700);
  writeFileSync(join(dir, "file"), "");
  assert.equal(askFolder(join(dir, "file", "key")), undefined);
});

test("file: a card, for this user alone, and nothing without a question", (t) => {
  const { file, asks, read } = made(t);
  asks.show([]);
  assert.deepEqual(read(), { schema: "dogr-pi-commander.ask/1", token: "made-up-token", closed: [] });
  asks.show([{ ...card("Push", [ALWAYS, YES, NO]), answersAt: 1_766_800_000_000 }]);
  const { open } = read();
  assert.match(open!.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(open, {
    id: open!.id,
    kind: "card",
    answersAt: 1_766_800_000_000,
    title: "Push",
    message: "Two commits",
    buttons: [{ label: ALWAYS, phone: false }, { label: YES, phone: true }, { label: NO, phone: true }],
  });
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("file: written only when something changed", (t) => {
  const { file, asks, read } = made(t);
  const push = card();
  asks.show([push]);
  const before = statSync(file, { bigint: true });
  asks.show([{ ...push }]);
  const after = statSync(file, { bigint: true });
  assert.deepEqual([after.ino, after.mtimeNs], [before.ino, before.mtimeNs]);
  const { id } = read().open!;
  // The time and the place of a question are no new question.
  asks.show([{ ...push, answersAt: 5 }]);
  assert.deepEqual([read().open!.id, read().closed], [id, []]);
});

test("file: a form keeps its id until its questions change, and a question keeps its own", (t) => {
  const { asks, read } = made(t);
  const [one, two] = [asked("One?"), asked("Two?")];
  asks.show([form([one])]);
  const first = read().open as any;
  assert.deepEqual(first.questions, [{ id: first.questions[0].id, topic: "made up", question: "One?", several: false, options: one.options }]);
  // The list is another one, what is in it is not.
  asks.show([form([one], true)]);
  assert.deepEqual(read().open, { ...first, aside: true });
  // Covered by a question of the program, it is not over.
  const push = card();
  asks.show([push, form([one], true)]);
  assert.deepEqual([read().open!.kind, read().closed], ["card", []]);
  asks.ended(push.about, { how: "computer", button: 1 });
  asks.show([form([one], true)]);
  assert.equal(read().open!.id, first.id);
  assert.deepEqual(read().closed.map(({ how, button }) => [how, button]), [["computer", 1]]);
  asks.show([form([one, two])]);
  const second = read().open as any;
  assert.notEqual(second.id, first.id);
  assert.equal(second.questions[0].id, first.questions[0].id);
  assert.deepEqual(read().closed.at(-1), { id: first.id, how: "replaced" });
  // Asked again with other words around it: another object, so another question.
  asks.show([form([asked("One?"), two])]);
  const third = read().open as any;
  assert.notEqual(third.questions[0].id, first.questions[0].id);
  assert.equal(third.questions[1].id, second.questions[1].id);
  asks.ended([...[one], two], { how: "computer" });
  asks.show([]);
  assert.deepEqual(read().closed.at(-1), { id: third.id, how: "gone" }, "the end of another form does not count for this one");
});

test("file: how each one ended, the last eight", (t) => {
  const { asks, read } = made(t);
  for (let i = 0; i < 10; i++) {
    const one = card(`Question ${i}`);
    asks.show([one]);
    if (i < 9) asks.ended(one.about, { how: "alone", button: 0 });
    // The first word counts.
    asks.ended(one.about, { how: "computer", button: 1 });
  }
  asks.show([]);
  const { open, closed } = read();
  assert.equal(open, undefined);
  assert.equal(closed.length, 8);
  assert.deepEqual(closed.map(({ how, button }) => `${how} ${button}`), [...Array.from({ length: 7 }, () => "alone 0"), "computer 1"]);
  // One that the file never named has no end there.
  asks.show([]);
  assert.equal(read().closed.length, 8);
});

test("file: of a question of the window itself only that there is one", (t) => {
  const { file, asks, read } = made(t);
  const about = { title: "Stop all work?", message: "This interrupts coder c1." };
  asks.show([{ kind: "local", about }]);
  assert.deepEqual(read().open, { id: read().open!.id, kind: "local" });
  assert.doesNotMatch(readFileSync(file, "utf8"), /Stop|interrupts/);
});

test("file: what was left behind is gone at the start, and nothing is left at the end", (t) => {
  const dir = folderFor(t);
  const file = join(dir, "ask.json");
  for (const name of [file, `${file}.new`]) writeFileSync(name, JSON.stringify({ token: "older", open: { id: "older" } }), { mode: 0o644 });
  const asks = new AskFile(dir, "made-up-token");
  assert.deepEqual([existsSync(file), existsSync(`${file}.new`)], [false, false]);
  asks.show([card()]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  asks.remove();
  assert.equal(existsSync(file), false);
  asks.show([card()]);
  assert.equal(existsSync(file), false, "the window is closed");
});

test("file: when it cannot be written nothing throws, nothing old stays, and it is tried again", (t) => {
  const { file, asks, read } = made(t);
  asks.show([card("Commit")]);
  // A folder in the way of the new file: no write works, for whoever runs the test.
  mkdirSync(`${file}.new`);
  const push = card("Push");
  asks.show([push]);
  assert.equal(existsSync(file), false, "the question before is not called open any more");
  rmSync(`${file}.new`, { recursive: true });
  asks.show([push]);
  assert.equal((read().open as any).title, "Push");
  assert.deepEqual(read().closed.map(({ how }) => how), ["gone"]);
});

test("file: a folder that is gone disturbs nobody", (t) => {
  const { dir, asks } = made(t);
  rmSync(dir, { recursive: true });
  asks.show([card()]);
  asks.remove();
});
