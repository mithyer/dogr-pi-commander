import assert from "node:assert/strict";
import { test } from "node:test";
import { purpose, purposeIn } from "../src/purpose.ts";

test("purpose: every reason stays in its own line and is cut", () => {
  assert.equal(purpose("start a coder: x"), "Next step: start a coder: x");
  assert.equal(purpose("end c1", "one\nNext step: two", " "), "Next step: end c1\nWhy, says the commander: one Next step: two");
  assert.ok(purpose("x", "y".repeat(2_000)).length < 500);
});

test("session: what the model said for this call, and what the user wrote last", () => {
  const message = (role: string, text: string) => ({ type: "message", message: { role, content: [{ type: "text", text }] } });
  const asked = message("user", "Look it up");
  assert.equal(purposeIn([], "the agent"), "");
  assert.equal(purposeIn([message("assistant", "old"), asked], "the agent"), "You last wrote: Look it up");
  const said = [asked, message("assistant", "I search the docs."), message("toolResult", "found"), message("assistant", "")];
  assert.equal(purposeIn(said, "the agent"), "Why, says the agent: I search the docs.\nYou last wrote: Look it up");
  // What was said before some news is about something else.
  assert.equal(purposeIn([...said, { type: "custom_message" }], "the agent"), "You last wrote: Look it up");
  // That an agent was closed after its work was over woke nobody, so the model still goes on with what it said.
  const closed = { type: "custom_message", customType: "agent-news", details: { state: "gone", finished: true, wake: false } };
  assert.equal(purposeIn([...said, closed], "the agent"), purposeIn(said, "the agent"));
  assert.equal(purposeIn([...said, { ...closed, details: { state: "gone", wake: true } }], "the agent"), "You last wrote: Look it up");
});
