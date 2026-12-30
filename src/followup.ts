// Follow-up state of one commander space: the one-shot scheduled wake-ups (`wake_after`), one of the space and one for each thread.
// Persisted next to the space's tasks so an update restart keeps them, and bounded so unattended runs cannot loop forever. The goals are
// threads (`threads.ts`); the single goal that versions without threads kept here is only taken over.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import { replaceFile, tasksPlace } from "./tasks.ts";

/** Environment variable that overrides one minute in milliseconds for tests. */
export const WAKE_UNIT_VAR = "DOGR_COMMANDER_WAKE_UNIT_MS";

/** Shortest delay the commander may schedule, in minutes. */
export const MIN_WAKE_MINUTES = 1;

/** Longest delay the commander may schedule, in minutes. */
export const MAX_WAKE_MINUTES = 120;

/** Most consecutive automatic wake-ups allowed without a real message from the user in between. */
export const MAX_WAKE_STREAK = 5;

/** Longest text kept for a wake-up reason or goal summary, in characters. */
const MAX_TEXT = 400;

/** One scheduled wake-up waiting for its time. */
export interface ScheduledWake {
  /** When the commander is to be woken, in milliseconds since 1970. */
  at: number;
  /** Why it asked to be woken: one short line shown to the user and handed back when it fires. */
  reason: string;
  /** The thread it belongs to; missing for the one of the space. */
  thread?: string;
}

/** The active goal of a version without threads. */
export interface ActiveGoal {
  /** What the goal is and what still remains, in one short line. */
  summary: string;
  /** When it was last updated, in milliseconds since 1970. */
  at: number;
}

/** What `followup.json` stores on disk. */
interface StoredFollowUp {
  /** Pending one-shot wake-up of the space, if any. Older versions know only this one. */
  wake?: ScheduledWake;
  /** Pending wake-ups of threads, at most one for each. */
  wakes?: ScheduledWake[];
  /** Active goal of a version without threads, if any. */
  goal?: ActiveGoal;
  /** Consecutive automatic wake-ups since the user last sent a real message. */
  wakeStreak?: number;
}

/** The same in memory, with nothing left out that can be counted. */
type State = StoredFollowUp & Required<Pick<StoredFollowUp, "wakes" | "wakeStreak">>;

/** Result of trying to schedule a wake-up. */
export type ScheduleResult = { ok: true; wake: ScheduledWake } | { ok: false; refusal: string };

/**
 * Formats a timestamp as local `HH:MM`, for the footer and user notifications.
 *
 * @param at - time in milliseconds since 1970
 * @returns `HH:MM` in local time
 */
// TEST:followup.test.ts[formatTime]
export function formatTime(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Normalizes a text to one plain line without control or formatting characters. */
const plainLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, " ").trim();

/**
 * Cleans a one-line note that was read from a file.
 *
 * @param text - what stands there
 * @returns the note, empty when it is none
 */
export const storedLine = (text: unknown): string => (typeof text === "string" ? plainLine(text).slice(0, MAX_TEXT) : "");

/**
 * Cleans and validates a short one-line note (wake-up reason or goal summary).
 *
 * @param text - raw text from the model
 * @param label - field label for errors
 * @returns cleaned text
 * @throws Error when empty or longer than {@link MAX_TEXT}
 */
// TEST:followup.test.ts[schedule, goal]
export function checkedLine(text: unknown, label: string): string {
  const line = plainLine(typeof text === "string" ? text : "");
  if (!line) throw new Error(`The ${label} is empty.`);
  if (line.length > MAX_TEXT) throw new Error(`The ${label} is longer than ${MAX_TEXT} characters.`);
  return line;
}

/**
 * Manages the persisted one-shot wake-ups of one commander space.
 */
// TEST:followup.test.ts, extension.test.ts[wake_after, goal_status]
export class FollowUp {
  /** Path to `followup.json` inside the space's state folder. */
  readonly #file: string;
  /** Duration of one minute in milliseconds (60 000 normally; shorter in tests via {@link WAKE_UNIT_VAR}). */
  readonly #minuteMs: number;
  /** In-memory mirror of the persisted state. */
  #state: State;

  /**
   * @param env - environment variables for locating the state folder
   * @param key - space key, see `SpaceScope.key`
   */
  constructor(env: Env, key: string) {
    this.#file = join(tasksPlace(env, key), "followup.json");
    const override = Number(env[WAKE_UNIT_VAR]);
    this.#minuteMs = Number.isFinite(override) && override > 0 ? override : 60_000;
    this.#state = this.#load();
  }

  /** The currently scheduled wake-up of the space, if any. */
  get wake(): ScheduledWake | undefined {
    return this.#state.wake;
  }

  /** Every scheduled wake-up, those of threads included, the next one first. */
  // TEST:followup.test.ts[threads]
  get scheduled(): ScheduledWake[] {
    const { wake, wakes } = this.#state;
    return [...(wake ? [wake] : []), ...wakes].sort((a, b) => a.at - b.at);
  }

  /** The active goal that a version without threads left behind, if any. */
  get goal(): ActiveGoal | undefined {
    return this.#state.goal;
  }

  /** How many automatic wake-ups have fired since the user last sent a real message. */
  get wakeStreak(): number {
    return this.#state.wakeStreak;
  }

  /**
   * Schedules (or replaces) the one-shot wake-up of the space or of a thread.
   *
   * @param minutes - delay in minutes, between {@link MIN_WAKE_MINUTES} and {@link MAX_WAKE_MINUTES}
   * @param reason - short sentence explaining what to check or resume when woken
   * @param now - current time in milliseconds; defaults to `Date.now()`
   * @param thread - the thread it belongs to; left out for the one of the space
   * @returns either the scheduled wake-up or a refusal when the unattended streak limit is reached
   * @throws Error when `minutes` or `reason` is invalid
   */
  // TEST:followup.test.ts[schedule, threads]
  schedule(minutes: unknown, reason: unknown, now = Date.now(), thread?: string): ScheduleResult {
    if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < MIN_WAKE_MINUTES || minutes > MAX_WAKE_MINUTES) {
      throw new Error(`minutes must be a number from ${MIN_WAKE_MINUTES} to ${MAX_WAKE_MINUTES}.`);
    }
    const text = checkedLine(reason, "reason");
    if (this.#state.wakeStreak >= MAX_WAKE_STREAK) {
      return {
        ok: false,
        refusal:
          `Not scheduled: ${MAX_WAKE_STREAK} automatic wake-ups already ran without the user speaking. ` +
          "Tell the user what still waits instead of scheduling another.",
      };
    }
    const wake: ScheduledWake = { at: now + Math.round(minutes * this.#minuteMs), reason: text, ...(thread ? { thread } : {}) };
    this.#state = this.#without([thread]);
    if (thread) this.#state.wakes.push(wake);
    else this.#state.wake = wake;
    this.#save();
    return { ok: true, wake };
  }

  /**
   * Cancels the scheduled wake-up of the space or of a thread.
   *
   * @param thread - the thread; left out for the one of the space
   * @returns true when a pending wake-up was removed
   */
  // TEST:followup.test.ts[schedule, threads]
  cancelWake(thread?: string): boolean {
    if (!this.scheduled.some((wake) => wake.thread === thread)) return false;
    this.#state = this.#without([thread]);
    this.#save();
    return true;
  }

  /**
   * Removes the wake-ups of threads that are not open any more. The one of the space stays.
   *
   * @param open - the ids of the open threads
   */
  // TEST:threads.test.ts[old goal]
  keepWakes(open: string[]): void {
    const over = this.#state.wakes.flatMap(({ thread }) => (open.includes(thread!) ? [] : [thread]));
    if (!over.length) return;
    this.#state = this.#without(over);
    this.#save();
  }

  /**
   * Fires and consumes every scheduled wake-up whose time has arrived. All of them count as one in the automatic wake streak, because
   * they are told in one message and cost one turn. After {@link MAX_WAKE_STREAK} of them the others wait for the user, see `held`.
   *
   * @param now - current time in milliseconds; defaults to `Date.now()`
   * @returns the earliest due wake-up with the new streak count, and in `more` the others that are due; undefined when none is due yet
   */
  // TEST:followup.test.ts[due, threads]
  takeDueWake(now = Date.now()): (ScheduledWake & { streak: number; more?: ScheduledWake[] }) | undefined {
    const [first, ...more] = this.scheduled.filter((wake) => now >= wake.at);
    if (!first || this.#state.wakeStreak >= MAX_WAKE_STREAK) return undefined;
    const streak = this.#state.wakeStreak + 1;
    this.#state = { ...this.#without([first, ...more].map(({ thread }) => thread)), wakeStreak: streak };
    this.#save();
    return { ...first, streak, ...(more.length ? { more } : {}) };
  }

  /**
   * Finds the wake-ups whose time has come but that wait for a message of the user, because too many ran without one. Each was scheduled
   * before that, so `schedule` could not refuse it.
   *
   * @param now - current time in milliseconds; defaults to `Date.now()`
   * @returns the wake-ups, the earliest first; empty when none is held back
   */
  // TEST:followup.test.ts[held], extension.test.ts[threads: no more]
  held(now = Date.now()): ScheduledWake[] {
    return this.#state.wakeStreak >= MAX_WAKE_STREAK ? this.scheduled.filter((wake) => now >= wake.at) : [];
  }

  /**
   * Drops a wake-up that expired while `dgrm` was closed on a cold start, without counting it as a fired wake.
   *
   * @param now - current time in milliseconds; defaults to `Date.now()`
   * @returns the earliest expired wake-up, which was dropped, or undefined when none is left
   */
  // TEST:followup.test.ts[due]
  dropExpiredWake(now = Date.now()): ScheduledWake | undefined {
    const [wake] = this.scheduled;
    if (!wake || now < wake.at) return undefined;
    this.#state = this.#without([wake.thread]);
    this.#save();
    return wake;
  }

  /** Resets the consecutive automatic wake-up streak after a real message from the user. */
  // TEST:followup.test.ts[schedule]
  resetStreak(): void {
    if (this.#state.wakeStreak === 0) return;
    this.#state = { ...this.#state, wakeStreak: 0 };
    this.#save();
  }

  /**
   * Writes a goal in the way of the versions without threads. The commander does not call this any more, see `Threads.activate`; it keeps
   * that form tested, which `Threads.takeOver` reads.
   *
   * @param summary - short sentence naming the goal and what remains
   * @param now - current time in milliseconds; defaults to `Date.now()`
   * @returns the saved goal
   * @throws Error when `summary` is empty or too long
   */
  // TEST:followup.test.ts[goal]
  setGoal(summary: unknown, now = Date.now()): ActiveGoal {
    const goal: ActiveGoal = { summary: checkedLine(summary, "summary"), at: now };
    this.#state = { ...this.#state, goal };
    this.#save();
    return goal;
  }

  /**
   * Clears the goal of a version without threads, once it is a thread.
   *
   * @returns true when an active goal was cleared
   */
  // TEST:followup.test.ts[goal]
  clearGoal(): boolean {
    if (!this.#state.goal) return false;
    const { goal: _goal, ...rest } = this.#state;
    this.#state = rest;
    this.#save();
    return true;
  }

  /** Clears all scheduled wake-ups and an old goal and resets the streak (used on `/stop`, `/new`, `/resume`). */
  // TEST:followup.test.ts[clearAll]
  clearAll(): void {
    if (!this.scheduled.length && !this.#state.goal && this.#state.wakeStreak === 0) return;
    this.#state = { wakes: [], wakeStreak: 0 };
    this.#save();
  }

  /**
   * Writes human- and model-readable status lines for `space_status`.
   *
   * @param now - current time in milliseconds; defaults to `Date.now()`
   * @returns lines to append to `space_status`; empty when neither goal nor wake-up is active
   */
  // TEST:followup.test.ts[describe]
  describe(now = Date.now()): string[] {
    const lines: string[] = [];
    if (this.#state.goal) lines.push(`Active goal: ${this.#state.goal.summary}`);
    const held = this.held(now);
    for (const wake of this.scheduled) {
      const { at, reason, thread } = wake;
      const left = Math.max(0, Math.ceil((at - now) / this.#minuteMs));
      lines.push(`Scheduled wake-up ${thread ? `for ${thread} ` : ""}at ${formatTime(at)} (${held.includes(wake) ? "held back until the user writes" : `in ${left} min`}): ${reason}`);
    }
    return lines;
  }

  /**
   * Short footer status fragment showing when the next wake-up fires, if any.
   *
   * @param now - current time in milliseconds; defaults to `Date.now()`
   * @returns e.g. `wake 21:06`, that one waits for the user when it is held back, or undefined when none is scheduled
   */
  // TEST:followup.test.ts[describe, held]
  footer(now = Date.now()): string | undefined {
    if (this.held(now).length) return "wake waits for you";
    const [next] = this.scheduled;
    return next && `wake ${formatTime(next.at)}`;
  }

  /** Copies the state without the wake-ups of these threads; `undefined` stands for the one of the space. */
  #without(threads: (string | undefined)[]): State {
    const { wake, wakes, ...rest } = this.#state;
    return { ...rest, ...(wake && !threads.includes(undefined) ? { wake } : {}), wakes: wakes.filter(({ thread }) => !threads.includes(thread)) };
  }

  /** Reads `followup.json`, tolerating a missing or corrupt file. */
  #load(): State {
    if (!existsSync(this.#file)) return { wakes: [], wakeStreak: 0 };
    try {
      const raw = JSON.parse(readFileSync(this.#file, "utf8")) as StoredFollowUp;
      /** Reads one wake-up, or nothing when it is not whole. */
      const wakeOf = (each?: ScheduledWake | null): ScheduledWake | undefined => {
        const reason = storedLine(each?.reason);
        return each && Number.isFinite(each.at) && reason ? { at: each.at, reason } : undefined;
      };
      const wake = wakeOf(raw?.wake);
      const wakes = (Array.isArray(raw?.wakes) ? raw.wakes : []).flatMap((each): ScheduledWake[] => {
        const found = wakeOf(each);
        return found && typeof each.thread === "string" && each.thread ? [{ ...found, thread: each.thread }] : [];
      });
      const rawGoal = storedLine(raw?.goal?.summary);
      const goal =
        raw?.goal && typeof raw.goal.at === "number" && Number.isFinite(raw.goal.at) && rawGoal
          ? { at: raw.goal.at, summary: rawGoal }
          : undefined;
      const wakeStreak =
        typeof raw?.wakeStreak === "number" && Number.isInteger(raw.wakeStreak) && raw.wakeStreak > 0 ? raw.wakeStreak : 0;
      return { ...(wake ? { wake } : {}), wakes, ...(goal ? { goal } : {}), wakeStreak };
    } catch {
      return { wakes: [], wakeStreak: 0 };
    }
  }

  /** Atomically persists the state inside the space's state folder. */
  #save(): void {
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    const out: StoredFollowUp = {
      ...(this.#state.wake ? { wake: this.#state.wake } : {}),
      ...(this.#state.wakes.length ? { wakes: this.#state.wakes } : {}),
      ...(this.#state.goal ? { goal: this.#state.goal } : {}),
      ...(this.#state.wakeStreak > 0 ? { wakeStreak: this.#state.wakeStreak } : {}),
    };
    replaceFile(this.#file, out);
  }
}
