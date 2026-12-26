// What the terminal is told about the commander, from made-up records of pi.

import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import type { ProgramStatus } from "@earendil-works/pi-tui";
import { StatusReporter } from "../src/ui/status.ts";

const START = { type: "agent_start" };
const SETTLED = { type: "agent_settled", aborted: false };
const ANSWER = { type: "message_end", message: { role: "assistant", stopReason: "stop" } };
const FAILURE = { type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "No credit\x1b[31m left\nmore" } };

/** Makes a reporter whose rests count after 100 ms of a clock that only the test moves. */
function reporter(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const told: ProgramStatus[] = [];
  const status = new StatusReporter((now) => told.push(now), 100);
  /** Takes in records, one after the other, as the window does. */
  const take = (records: object[], agentsWork = false, question?: string) => {
    for (const record of records) {
      status.take(record);
      status.update(question, agentsWork);
    }
  };
  return { status, told, take, states: () => told.map(({ state }) => state), pass: (time: number) => t.mock.timers.tick(time) };
}

test("status: a run is work, and its end counts once it lasts", (t) => {
  const { status, told, take, states, pass } = reporter(t);
  status.update(undefined, false);
  take([START, ANSWER, SETTLED]);
  pass(99);
  assert.deepEqual(states(), ["idle", "working"]);
  pass(1);
  assert.deepEqual(told.at(-1), { app: "dgrm", state: "done" });
  // Nothing is said twice.
  status.update(undefined, false);
  pass(1000);
  assert.deepEqual(states(), ["idle", "working", "done"]);
});

test("status: the commander is at work as long as one of its agents", (t) => {
  const { status, take, states, pass } = reporter(t);
  take([START, ANSWER, SETTLED], true);
  pass(1000);
  assert.deepEqual(states(), ["working"]);
  // The agent rests, and the commander wakes up to read its report before that counts.
  status.update(undefined, false);
  pass(50);
  take([START]);
  pass(1000);
  assert.deepEqual(states(), ["working"]);
  take([ANSWER, SETTLED]);
  pass(100);
  assert.deepEqual(states(), ["working", "done"]);
});

test("status: a question comes before everything else", (t) => {
  const { status, told, take, states, pass } = reporter(t);
  take([START], true);
  status.update("New branch\nmore", true);
  assert.deepEqual(told.at(-1), { app: "dgrm", state: "blocked", kind: "question", message: "New branch" });
  status.update(undefined, true);
  assert.deepEqual(states(), ["working", "blocked", "working"]);
  // Its answer counts at once, also when nothing goes on after it.
  take([ANSWER, SETTLED], false, "New branch");
  status.update(undefined, false);
  assert.deepEqual(states().slice(3), ["blocked", "working"]);
  pass(100);
  assert.equal(states().at(-1), "done");
});

test("status: when a question is put aside, what the last run left is told", (t) => {
  const { status, told, take, pass } = reporter(t);
  take([START, FAILURE, SETTLED], false, "New branch");
  status.update(undefined, false);
  pass(100);
  assert.deepEqual(told.at(-1), { app: "dgrm", state: "error", message: "No credit left" });
  take([START, { type: "agent_settled", aborted: true }], false, "New branch");
  assert.equal(told.at(-1)?.state, "blocked");
  status.update(undefined, false);
  assert.deepEqual(told.at(-1), { app: "dgrm", state: "idle" });
});

test("status: a failure counts when no other model goes on", (t) => {
  const { told, take, states, pass } = reporter(t);
  take([START, FAILURE, SETTLED]);
  pass(50);
  take([START, ANSWER, SETTLED]);
  pass(100);
  assert.deepEqual(states(), ["working", "done"]);
  take([START, FAILURE, SETTLED]);
  pass(100);
  assert.deepEqual(told.at(-1), { app: "dgrm", state: "error", message: "No credit left" });
});

test("status: an interrupted run and a new conversation leave nothing to tell", (t) => {
  const { status, take, states, pass } = reporter(t);
  take([START, { type: "agent_settled", aborted: true }]);
  assert.deepEqual(states(), ["working", "idle"]);
  take([START, ANSWER, SETTLED]);
  pass(100);
  take([{ type: "response", command: "new_session", success: true }]);
  assert.deepEqual(states(), ["working", "idle", "working", "done", "idle"]);
  // After the end nothing is said any more.
  take([START, ANSWER, SETTLED]);
  status.stop();
  pass(1000);
  assert.equal(states().at(-1), "working");
});
