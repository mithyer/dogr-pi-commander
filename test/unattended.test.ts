// What happens to a question when the user is not there.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Countdown, FAILURES, LANDING, LANDING_PASSED, LEAVE, NOT_READ, TAKING_OVER, YES, agreesAt, clock, duration } from "../src/unattended.ts";

test("agreesAt: the button that goes on, and never one that allows more than this once", () => {
  assert.equal(agreesAt("made-up", [YES, "No"]), 0);
  assert.equal(agreesAt("made-up", ["Always allow", YES, "No"]), 1);
  assert.equal(agreesAt("made-up", ["Allow this session", YES, "No"]), 1);
  assert.equal(agreesAt("made-up", ["Commit, then start", `${LEAVE}start`, "Do not start"]), 1);
  assert.equal(agreesAt("made-up", [`${LEAVE}start`, "Do not start"]), 0);
  assert.equal(agreesAt("made-up", ["1. newest", "2. older", NOT_READ]), 0);
  // A question of a plugin: nobody knows which of its buttons does what.
  assert.equal(agreesAt("made-up", ["Delete all", "Cancel"]), undefined);
  assert.equal(agreesAt("made-up", [NOT_READ]), undefined);
  // Only the user lets the work go on after too many failures.
  assert.equal(agreesAt(FAILURES, [YES, "No"]), undefined);
  // And only the user lets a branch land that no debugger passed exactly as it is.
  assert.equal(agreesAt(LANDING, [YES, "No"]), undefined);
  assert.equal(agreesAt(LANDING_PASSED, [YES, "No"]), 0);
  // Something half done may stand behind a lock.
  assert.equal(agreesAt(TAKING_OVER, [YES, "No"]), undefined);
});

test("times: seconds and minutes as they are read", () => {
  assert.deepEqual([10, 60, 90, 3600].map(duration), ["10 s", "1 min", "90 s", "60 min"]);
  assert.deepEqual([9, 60, 299].map(clock), ["0:09", "1:00", "4:59"]);
});

test("countdown: for one question at a time, and anew when the user is there", () => {
  let now = 0;
  const countdown = new Countdown(() => now);
  const [one, two] = [{}, {}];
  const wait = { on: true, seconds: 10 };
  /** Looks some seconds later. */
  const after = (seconds: number, about: object | undefined, set = wait) => ((now += seconds * 1000), countdown.look(about, set));
  assert.equal(countdown.ends, undefined);
  assert.equal(after(0, one), 10);
  assert.equal(countdown.ends, 10_000);
  assert.equal(after(4, one), 6);
  assert.equal(countdown.ends, 10_000, "the end stays where it is while the time runs");
  assert.equal(after(1, two), 10, "another question has its own time");
  assert.equal(after(4, two), 6);
  countdown.restart();
  assert.equal(countdown.ends, now + 10_000);
  assert.equal(after(4, two), 6);
  assert.equal(after(1, two, { on: true, seconds: 30 }), 30, "the user changed the time");
  assert.equal(after(1, two, { on: false, seconds: 30 }), undefined);
  assert.equal(after(1, two), 10, "switched on again it begins anew");
  assert.equal(after(1, undefined), undefined);
  assert.equal(countdown.ends, undefined);
  assert.equal(after(1, two), 10);
  // The computer slept for an hour: nobody could have answered.
  assert.equal(after(3600, two), 5);
  assert.equal(after(-100, two), 5, "the clock was set back");
  assert.equal(after(5, two), 0);
  assert.equal(after(5, two), 0);
  assert.equal(after(1, one, { on: true, seconds: 0 }), 0, "no time at all");
});
