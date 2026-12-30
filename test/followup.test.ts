import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FollowUp, MAX_WAKE_MINUTES, MAX_WAKE_STREAK, MIN_WAKE_MINUTES, WAKE_UNIT_VAR, formatTime } from "../src/followup.ts";
import { tasksPlace } from "../src/tasks.ts";

/** Creates a scratch state environment for one test and removes it afterwards. */
function scratch(t: { after: (fn: () => void) => void }, extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-followup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, env: { XDG_STATE_HOME: dir, ...extra } };
}

test("formatTime: pads local hours and minutes", () => {
  const morning = new Date(2026, 11, 29, 7, 5, 0).getTime();
  const evening = new Date(2026, 11, 29, 21, 38, 0).getTime();
  assert.equal(formatTime(morning), "07:05");
  assert.equal(formatTime(evening), "21:38");
});

test("schedule: validates inputs, replaces pending wake, persists, cancels, and enforces streak cap", (t) => {
  const { env } = scratch(t);
  const f = new FollowUp(env, "s1");

  for (const bad of [0, -1, MIN_WAKE_MINUTES - 0.1, MAX_WAKE_MINUTES + 1, Number.NaN, Number.POSITIVE_INFINITY, "5"]) {
    assert.throws(() => f.schedule(bad, "wait"), /minutes must be/);
  }
  assert.throws(() => f.schedule(5, "   "), /reason is empty/);
  assert.throws(() => f.schedule(5, "x".repeat(401)), /longer than/);

  const t0 = 1_700_000_000_000;
  const first = f.schedule(15, "Wait for quota\nreset", t0);
  assert.equal(first.ok, true);
  if (first.ok) {
    assert.equal(first.wake.at, t0 + 15 * 60_000);
    assert.equal(first.wake.reason, "Wait for quota reset");
  }

  // Replacing overwrites the existing pending wake-up.
  const replaced = f.schedule(5, "Check CI build", t0);
  assert.equal(replaced.ok, true);
  assert.equal(f.wake?.reason, "Check CI build");
  assert.equal(f.wake?.at, t0 + 5 * 60_000);

  // Persisted across reloads.
  const reloaded = new FollowUp(env, "s1");
  assert.deepEqual(reloaded.wake, f.wake);

  // Cancel returns true once, then false.
  assert.equal(f.cancelWake(), true);
  assert.equal(f.wake, undefined);
  assert.equal(f.cancelWake(), false);
  assert.equal(new FollowUp(env, "s1").wake, undefined);

  // Streak cap: MAX_WAKE_STREAK automatic fires allowed, next schedule refused until resetStreak().
  for (let i = 0; i < MAX_WAKE_STREAK; i++) {
    const res = f.schedule(1, `round ${i + 1}`, t0 + i * 100_000);
    assert.equal(res.ok, true);
    const due = f.takeDueWake(t0 + i * 100_000 + 60_000);
    assert.equal(due?.streak, i + 1);
  }
  assert.equal(f.wakeStreak, MAX_WAKE_STREAK);
  const blocked = f.schedule(1, "one too many", t0 + 999_999);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.match(blocked.refusal, /Not scheduled: 5 automatic wake-ups/);
  assert.equal(new FollowUp(env, "s1").wakeStreak, MAX_WAKE_STREAK);

  f.resetStreak();
  assert.equal(f.wakeStreak, 0);
  assert.equal(f.schedule(2, "after user spoke", t0 + 1_000_000).ok, true);
});

test("due: takeDueWake fires once and increments streak; dropExpiredWake drops without counting", (t) => {
  const { env } = scratch(t, { [WAKE_UNIT_VAR]: "100" });
  const f = new FollowUp(env, "s1");
  const t0 = 10_000;

  assert.equal(f.schedule(2, "Check build", t0).ok, true);
  assert.equal(f.wake?.at, t0 + 200);
  assert.equal(f.takeDueWake(t0 + 199), undefined);
  assert.equal(f.dropExpiredWake(t0 + 199), undefined, "future wake is kept on cold start");

  const fired = f.takeDueWake(t0 + 200);
  assert.deepEqual(fired, { at: t0 + 200, reason: "Check build", streak: 1 });
  assert.equal(f.takeDueWake(t0 + 300), undefined, "fires only once");
  assert.equal(f.wake, undefined);

  assert.equal(f.schedule(1, "Expired while closed", t0 + 300).ok, true);
  const dropped = f.dropExpiredWake(t0 + 500);
  assert.deepEqual(dropped, { at: t0 + 400, reason: "Expired while closed" });
  assert.equal(f.wake, undefined);
  assert.equal(f.wakeStreak, 1, "dropping on cold start does not count as a fired wake");
});

test("goal: sets, updates, persists, and clears active goals", (t) => {
  const { env } = scratch(t);
  const f = new FollowUp(env, "s1");

  assert.throws(() => f.setGoal("  "), /summary is empty/);
  assert.throws(() => f.setGoal("a".repeat(401)), /longer than/);
  assert.equal(f.clearGoal(), false);

  const g = f.setGoal("Implement feature and run review", 5_000);
  assert.deepEqual(g, { summary: "Implement feature and run review", at: 5_000 });
  assert.deepEqual(new FollowUp(env, "s1").goal, g);

  f.setGoal("Run final debugger check", 6_000);
  assert.equal(new FollowUp(env, "s1").goal?.summary, "Run final debugger check");

  assert.equal(f.clearGoal(), true);
  assert.equal(f.goal, undefined);
  assert.equal(new FollowUp(env, "s1").goal, undefined);
});

test("clearAll: resets wake, goal, and streak together", (t) => {
  const { env } = scratch(t);
  const f = new FollowUp(env, "s1");
  f.setGoal("Finish task", 1_000);
  f.schedule(1, "Wait", 1_000);
  f.takeDueWake(1_000 + 60_000);
  f.schedule(10, "Wait again", 100_000);

  f.clearAll();
  const reloaded = new FollowUp(env, "s1");
  assert.equal(reloaded.goal, undefined);
  assert.equal(reloaded.wake, undefined);
  assert.equal(reloaded.wakeStreak, 0);
});

test("describe: formats space_status lines, footer fragment, and tolerates corrupt disk files", (t) => {
  const { env } = scratch(t);
  const folder = tasksPlace(env, "s1");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "followup.json"), "{broken json");

  const f = new FollowUp(env, "s1");
  assert.deepEqual(f.describe(), []);
  assert.equal(f.footer(), undefined);

  const base = new Date(2026, 11, 29, 14, 0, 0).getTime();
  f.setGoal("Ship v0.9.41", base);
  f.schedule(15, "Retry coder after quota reset", base);

  assert.equal(f.footer(), "wake 14:15");
  assert.deepEqual(f.describe(base + 5 * 60_000), [
    "Active goal: Ship v0.9.41",
    "Scheduled wake-up at 14:15 (in 10 min): Retry coder after quota reset",
  ]);
});

test("threads: each has a wake-up beside the one of the space, and those due together count as one", (t) => {
  const { env } = scratch(t);
  const f = new FollowUp(env, "s1");
  const minute = 60_000;
  f.schedule(3, "space", 0);
  f.schedule(1, "first of t1", 0, "t1");
  f.schedule(2, "build of t1", 0, "t1");
  f.schedule(30, "quota of t2", 0, "t2");
  const kept = new FollowUp(env, "s1");
  assert.deepEqual(kept.scheduled.map(({ thread, reason }) => [thread, reason]), [["t1", "build of t1"], [undefined, "space"], ["t2", "quota of t2"]]);
  assert.equal(kept.wake?.reason, "space");
  assert.equal(kept.footer(), `wake ${formatTime(2 * minute)}`);
  assert.match(kept.describe(0)[0]!, /^Scheduled wake-up for t1 at \d\d:\d\d \(in 2 min\): build of t1$/);

  assert.deepEqual(kept.takeDueWake(3 * minute), {
    ...{ at: 2 * minute, reason: "build of t1", thread: "t1", streak: 1 },
    more: [{ at: 3 * minute, reason: "space" }],
  });
  assert.equal(kept.takeDueWake(3 * minute), undefined);
  assert.equal(kept.cancelWake(), false, "the one of a thread is not the one of the space");
  assert.equal(kept.cancelWake("t2"), true);
  assert.deepEqual(new FollowUp(env, "s1").scheduled, []);

  // On a cold start they are dropped one after the other.
  kept.schedule(1, "a", 0, "t1");
  kept.schedule(1, "b", 0);
  assert.equal([kept.dropExpiredWake(minute), kept.dropExpiredWake(minute)].filter(Boolean).length, 2);
  assert.equal(kept.dropExpiredWake(minute), undefined);
});

test("held: after the last wake-up that may run alone the others wait for the user", (t) => {
  const { env } = scratch(t);
  const f = new FollowUp(env, "s1");
  for (let at = 1; at <= MAX_WAKE_STREAK + 1; at++) f.schedule(at, `reason ${at}`, 0, `t${at}`);
  for (let at = 1; at <= MAX_WAKE_STREAK; at++) assert.equal(f.takeDueWake(at * 60_000)?.streak, at);
  const late = (MAX_WAKE_STREAK + 1) * 60_000;
  assert.deepEqual(f.held(0), [], "its time has not come");
  assert.equal(f.takeDueWake(late), undefined);
  assert.equal(f.held(late).length, 1);
  assert.match(f.describe(late)[0]!, /\(held back until the user writes\)/);
  assert.equal(f.footer(late), "wake waits for you");
  assert.match(f.footer(0)!, /^wake \d\d:\d\d$/);
  f.resetStreak();
  assert.deepEqual(f.held(late), []);
  assert.equal(f.takeDueWake(late)?.streak, 1);
});
