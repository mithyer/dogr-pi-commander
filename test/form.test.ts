// The form with the questions of the commander, drawn into lines.

import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { Asked } from "../src/questions.ts";
import { Form } from "../src/ui/form.ts";

const [UP, DOWN, RIGHT, ENTER, ESCAPE, TAB] = ["\x1b[A", "\x1b[B", "\x1b[C", "\r", "\x1b", "\t"];

const when: Asked = {
  topic: "time",
  question: "When is it repaired?",
  background: "It was broken before.",
  options: [
    { label: "at once", what: "The coder goes on.", pros: ["one check"], cons: ["it takes longer"] },
    { label: "on its own", what: "Another task does it.", pros: ["easy to check"], cons: ["one more task"], recommended: "The two do not touch each other." },
  ],
};
const which: Asked = {
  topic: "tests",
  question: "Which tests are added?",
  several: true,
  options: ["slow network", "old version", "none"].map((label) => ({ label, what: "It is tested.", pros: [], cons: [] })),
};

/** Opens a form that takes keys, and tells what it sent and how often it was put aside. */
function open(questions: Asked[], height = 60) {
  const sent: string[] = [];
  /** What of each was in the user's own words. */
  const own: string[] = [];
  const clock = { now: 0 };
  let later = 0;
  const form = new Form({ send: (text, words) => (sent.push(text), own.push(words)), later: () => later++ }, () => height, () => clock.now);
  form.take(questions);
  clock.now = 1000;
  const lines = (width = 90) => form.render(width).map((line) => stripTerminalSequences(line));
  const press = (...keys: string[]) => keys.forEach((key) => (lines(), form.handleInput(key)));
  /** Clicks the first place where a text stands. */
  const click = (text: string) => {
    const drawn = lines();
    const y = drawn.findIndex((line) => line.includes(text));
    assert.ok(y >= 0, `${text} is shown`);
    form.handleMouse({ type: "click", button: "left", x: drawn[y]!.indexOf(text), y, width: 90 } as any);
  };
  return { form, sent, own, clock, lines, press, click, later: () => later };
}

test("one question: the advice is chosen at the start, and Enter sends it", () => {
  const { sent, lines, press } = open([when]);
  const drawn = lines().join("\n");
  assert.match(drawn, /The commander asks/);
  assert.match(drawn, /○ 2 on its own ━.* Recommended|○ 2 on its own ━.*Recommended/, "the keys are on the recommended one");
  assert.match(drawn, /\+ easy to check +│ - one more task/, "what speaks for and against it stands side by side");
  assert.match(drawn, /Advice {2}The two do not touch each other\./);
  assert.ok(!drawn.includes("tests"), "one question needs no tabs");
  press(ENTER);
  assert.deepEqual(sent, ["My answer:\nWhen is it repaired?\n   → on its own"]);
});

test("own words: they are told apart from what the commander wrote", () => {
  const { form, sent, own, press } = open([{ ...when, question: "Is it like /made-up/theirs.png?" }]);
  press(ENTER);
  press(..."like a.png", ENTER);
  assert.match(sent[1]!, /theirs\.png[^]*→ .*like a\.png/);
  form.sendAlone(60);
  assert.deepEqual(own, ["", "like a.png", "like a.png"]);
});

test("start: a form that just appeared takes neither keys nor clicks", () => {
  const { sent, clock, press, click, later } = open([when]);
  clock.now = 100;
  press(ENTER, "1", ESCAPE);
  click("Let the commander decide");
  assert.deepEqual([sent, later()], [[], 0]);
});

test("mouse: a click on a card chooses and does not send; the button does", () => {
  const { sent, lines, click, later } = open([when]);
  click("The coder goes on.");
  assert.deepEqual(sent, []);
  assert.match(lines().join("\n"), /● 1 at once/);
  click("Send the answer");
  assert.deepEqual(sent, ["My answer:\nWhen is it repaired?\n   → at once"]);
  click("Later (Esc)");
  click("✕");
  assert.equal(later(), 2);
});

test("own answer: typing begins one, and it takes the place of an option", () => {
  const { sent, lines, press } = open([when]);
  press("1", "n", "o", "t", " ", "1");
  assert.match(lines().join("\n"), /● In your own words[^]*not 1/);
  assert.match(lines().join("\n"), /○ 1 at once/);
  // The text stays there, but an option that is chosen afterwards counts instead.
  press(UP, UP, " ");
  assert.match(lines().join("\n"), /● 1 at once[^]*○ In your own words[^]*not 1/);
  press(DOWN, DOWN, ENTER);
  assert.deepEqual(sent, ["My answer:\nWhen is it repaired?\n   → not 1"]);
});

test("several questions: every page keeps its answer, and all are shown before they are sent", () => {
  const { sent, lines, press, click } = open([when, which]);
  assert.match(lines()[1]!, /time.*tests.*Send/);
  press(ENTER);
  assert.deepEqual(sent, []);
  assert.match(lines().join("\n"), /✓ time[^]*Which tests are added\?\s[^]*Several can be chosen\./);
  // Enter ticks here, because more than one can be meant.
  press(ENTER, DOWN, " ", DOWN, " ", " ");
  assert.match(lines().join("\n"), /■ 1 slow network[^]*■ 2 old version[^]*□ 3 none/);
  press(RIGHT);
  const all = lines().join("\n");
  assert.match(all, /1\. When is it repaired\?[^]*→ on its own[^]*2\. Which tests are added\?[^]*→ slow network[^]*→ old version/);
  click("When is it repaired?");
  press("1", TAB, TAB);
  press(ENTER);
  assert.deepEqual(sent, ["My answers:\n1. When is it repaired?\n   → at once\n2. Which tests are added?\n   → slow network\n   → old version"]);
});

test("several questions: one that is left open is named before it is sent", () => {
  const { sent, lines, press } = open([when, which]);
  press(TAB, TAB);
  assert.match(lines().join("\n"), /No answer\. The commander decides\./);
  press(ENTER);
  assert.match(sent[0]!, /1\. When is it repaired\?\n {3}→ \(no answer: .* no permission\)/);
});

test("more questions: what is filled in stays, and so does the page", () => {
  const { form, clock, lines, press } = open([when]);
  press("n", "o");
  assert.equal(form.take([when, which]), true);
  clock.now = 3000;
  assert.match(lines().join("\n"), /✓ time.*tests.*Send[^]*When is it repaired\?[^]*● In your own words[^]*no/);
  assert.equal(form.take([when, which]), false);
  form.take([which]);
  assert.match(lines().join("\n"), /Which tests are added\?/);
});

test("size: the window keeps its height, and a low one scrolls with the keys", () => {
  const { lines, press } = open([when, which]);
  const heights = [0, 1, 2].map(() => {
    const { length } = lines();
    press(TAB);
    return length;
  });
  assert.equal(new Set(heights).size, 1);
  const low = open([when], 14);
  low.press(UP);
  assert.equal(low.lines().length, 14);
  assert.match(low.lines().join("\n"), /When is it repaired\?[^]*Later \(Esc\)/);
  low.press(DOWN, DOWN);
  assert.match(low.lines().join("\n"), /In your own words[^]*Later \(Esc\)[^]*\d+-\d+ of \d+/);
  for (const width of [90, 50, 24, 8]) for (const line of low.form.render(width)) assert.ok(visibleWidth(line) <= width, `${width}: ${line}`);
});

test("labels: one that does not fit into the edge is read below it", () => {
  const label = "a rather long answer that needs more room than the edge has";
  const { form } = open([{ ...when, options: [{ ...when.options[1]!, label }, when.options[0]!] }]);
  const text = form.render(44).map((line) => stripTerminalSequences(line).replace(/[│┃]/g, "").trim()).join(" ");
  assert.match(text.replace(/\s+/g, " "), new RegExp(label));
});

test("alone: what the user chose stays, the advice fills the rest, and what has none is left to the commander", () => {
  const { form, sent, press, lines, click } = open([when, which]);
  assert.equal(form.undecided, false);
  form.sendAlone(60);
  assert.match(sent[0]!, /within 1 min\.[^]*1\. When is it repaired\?\n {3}→ on its own\n2\. Which tests are added\?\n {3}→ \(no answer: .* no permission\)$/);
  press("1");
  form.sendAlone(60);
  assert.match(sent[1]!, /repaired\?\n {3}→ at once\n2\./);
  // The line with the time moves the buttons, and a click still finds them.
  form.counts = "Without you in 0:09.";
  assert.match(lines().join("\n"), /Without you in 0:09\.[^]*Next question/);
  click("Next question");
  assert.match(lines().join("\n"), /Several can be chosen/);
  assert.equal(open([which]).form.undecided, true);
});
