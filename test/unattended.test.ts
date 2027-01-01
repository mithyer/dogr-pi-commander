// What happens to a question when the user is not there.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { QUESTIONS, alwaysShown, onlyOnce } from "../src/ask.ts";
import { Countdown, LEAVE, NOT_READ, Once, YES, agreesAt, clock, duration, shownFor } from "../src/unattended.ts";

test("agreesAt: the button that goes on, and never one that allows more than this once", () => {
  const choices = (labels: string[]) => labels.map((label) => ({ label }));
  /** A question of ours that was declared to agree. */
  const own = (labels: string[], title = "made-up") => agreesAt({ title, choices: choices(labels), ours: true, agrees: true });
  /** A question of a plugin. */
  const plugin = (labels: string[], title = "made-up") => agreesAt({ title, choices: choices(labels) });
  assert.equal(own([YES, "No"]), 0);
  assert.equal(own(["Always allow", YES, "No"]), 1);
  assert.equal(own(["Allow this session", YES, "No"]), 1);
  assert.equal(own(["Commit, then start", `${LEAVE}start`, "Do not start"]), 1);
  assert.equal(own([`${LEAVE}start`, "Do not start"]), 0);
  assert.equal(own(["1. newest", "2. older", NOT_READ]), 0);
  assert.equal(own(["Delete all", "Cancel"]), undefined);
  assert.equal(own([NOT_READ]), undefined);
  // Without a declaration a question of ours waits, whatever its buttons are.
  for (const agrees of [false, undefined]) {
    for (const labels of [[YES, "No"], [`${LEAVE}start`, "Do not start"], ["1. newest", NOT_READ]]) {
      assert.equal(agreesAt({ title: "made-up", choices: choices(labels), ours: true, agrees }), undefined);
    }
  }
  assert.equal(agreesAt({ title: "made-up", choices: choices([YES, "No"]), agrees: false }), undefined, "a declaration that could not be read");
  // Of a plugin only a plain yes is known. What its other buttons do nobody knows, also when they are called like ours.
  assert.equal(plugin([YES, "No"]), 0);
  assert.equal(plugin(["More", YES, "No"]), 1);
  for (const labels of [["Delete all", "Cancel"], [`${LEAVE}start`, "Do not start"], ["1. newest", NOT_READ]]) assert.equal(plugin(labels), undefined);
  // No question waits for good by its title any more, whoever asks.
  for (const { title } of [QUESTIONS.failures, QUESTIONS.landing, QUESTIONS.takingOver]) assert.deepEqual([own([YES, "No"], title), plugin([YES, "No"], title)], [0, 0], title);
});

test("shown: with at once, what used to wait for the user stands there for a minute, and the rest keeps the time that was set", () => {
  const titles = Object.values(QUESTIONS).flatMap((each) => ("title" in each && alwaysShown(each.title) ? [each.title] : []));
  assert.deepEqual(titles, ["Several failures", "Taking over a lock", "Landing"]);
  assert.equal(alwaysShown("made-up"), false);
  const atOnce = { on: true, seconds: 0 };
  assert.deepEqual([shownFor(atOnce, true), shownFor(atOnce, false)], [{ on: true, seconds: 60 }, atOnce]);
  for (const seconds of [10, 300]) assert.deepEqual(shownFor({ on: true, seconds }, true), { on: true, seconds });
  assert.equal(shownFor({ on: false, seconds: 0 }, true).on, false, "switched off it stays off");
});

test("once: it is used up until the user does something, also for the next window, and a question that had to wait goes on waiting", (t) => {
  const titles = Object.values(QUESTIONS).flatMap((each) => ("title" in each && onlyOnce(each.title) ? [each.title] : []));
  assert.deepEqual(titles, ["Several failures"]);
  const dir = mkdtempSync(join(tmpdir(), "dgrm-once-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // The folder of a space that has no task yet is not there.
  const tasks = join(dir, "tasks");
  const [first, second, third] = [{}, {}, {}];
  const once = new Once(tasks);
  assert.equal(once.waits(first), false);
  once.use();
  assert.equal(once.waits(second), true);
  const later = new Once(tasks);
  assert.equal(later.waits(second), true, "a commander that came back has not heard from the user");
  later.renew();
  assert.deepEqual([later.waits(second), later.waits(third)], [true, false]);
  assert.ok(!existsSync(join(tasks, "went-on-alone")));
  // Where nothing can be written it holds as long as the window runs.
  for (const place of [undefined, "/dev/null/made-up"]) {
    const kept = new Once(place);
    kept.use();
    assert.equal(kept.waits(first), true);
    kept.renew();
    assert.equal(kept.waits(third), false);
  }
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
