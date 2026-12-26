import assert from "node:assert/strict";
import { test } from "node:test";
import { type Asked, answersText, checkQuestions } from "../src/questions.ts";
import { isAlone } from "../src/unattended.ts";

/** A question with these options. */
const asked = (question: string, labels: string[], more: Partial<Asked> = {}): Asked => ({
  topic: "made-up",
  question,
  options: labels.map((label) => ({ label, what: "Something happens.", pros: [], cons: [] })),
  ...more,
});

test("check: no two answers look the same, and one is recommended", () => {
  checkQuestions([asked("One?", ["a", "b"]), asked("Two?", ["a", "b"])]);
  assert.throws(() => checkQuestions([asked("One?", ["a", "b"]), asked("One?", ["c", "d"])]), /there twice/);
  assert.throws(() => checkQuestions([asked("One?", ["a", " a"])]), /same label/);
  const both = asked("One?", ["a", "b"]);
  for (const option of both.options) option.recommended = "It is good.";
  assert.throws(() => checkQuestions([both]), /Recommend one option/);
  checkQuestions([{ ...both, several: true }]);
});

test("answers: each stands below its question, and silence is no yes", () => {
  const questions = [asked("Now?", ["yes", "no"]), asked("Which?", ["a", "b"], { several: true }), asked("Merge?", ["yes", "no"])];
  assert.equal(answersText(questions.slice(0, 1), [{ chosen: ["yes"] }]), "My answer:\nNow?\n   → yes");
  assert.equal(
    answersText(questions, [{ chosen: [], own: "tomorrow" }, { chosen: ["a", "b"], own: "and c" }, { chosen: [] }]),
    "My answers:\n1. Now?\n   → tomorrow\n2. Which?\n   → a\n   → b\n   → and c\n3. Merge?\n   → (no answer: decide yourself, but take this for no permission)",
  );
});

test("answers: those that the user did not send say so in the first line", () => {
  const text = answersText([asked("Now?", ["yes", "no"])], [{ chosen: ["yes"] }], 300);
  assert.match(text, /^\[note of dgrm, not a message of the user\] The user did not answer this form within 5 min\..*\nNow\?\n {3}→ yes$/);
  assert.equal(isAlone(text), true);
  assert.equal(isAlone(answersText([asked("Now?", ["yes", "no"])], [{ chosen: ["yes"] }])), false);
});
