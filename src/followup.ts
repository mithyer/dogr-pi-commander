// Follow-up state of one commander space: a one-shot scheduled wake-up (`wake_after`) and the active goal (`goal_status`).
// Persisted next to the space's tasks so an update restart keeps both, and bounded so unattended runs cannot loop forever.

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
}

/** An active multi-step goal that has not been marked finished yet. */
export interface ActiveGoal {
  /** What the goal is and what still remains, in one short line. */
  summary: string;
  /** When it was last updated, in milliseconds since 1970. */
  at: number;
}

/** What `followup.json` stores on disk. */
interface StoredFollowUp {
  /** Pending one-shot wake-up, if any. */
  wake?: ScheduledWake;
  /** Active goal, if any. */
  goal?: ActiveGoal;
  /** Consecutive automatic wake-ups since the user last sent a real message. */
  wakeStreak?: number;
}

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
 * Cleans and validates a short one-line note (wake-up reason or goal summary).
 *
 * @param text - raw text from the model
 * @param label - field label for errors
 * @returns cleaned text
 * @throws Error when empty or longer than {@link MAX_TEXT}
 */
function checkedLine(text: unknown, label: string): string {
  const line = plainLine(typeof text === "string" ? text : "");
  if (!line) throw new Error(`The ${label} is empty.`);
  if (line.length > MAX_TEXT) throw new Error(`The ${label} is longer than ${MAX_TEXT} characters.`);
  return line;
}

/**
 * Manages the persisted one-shot wake-up and active goal of one commander space.
 */
// TEST:followup.test.ts, extension.test.ts[wake_after, goal_status]
export class FollowUp {
  /** Path to `followup.json` inside the space's state folder. */
  readonly #file: string;
  /** Duration of one minute in milliseconds (60 000 normally; shorter in tests via {@link WAKE_UNIT_VAR}). */
  readonly #minuteMs: number;
  /** In-memory mirror of the persisted state. */
  #state: { wake?: ScheduledWake; goal?: ActiveGoal; wakeStreak: number };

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

  /** The currently scheduled wake-up, if any. */
  get wake(): ScheduledWake | undefined {
    return this.#state.wake;
  }

  /** The currently active goal, if any. */
  get goal(): ActiveGoal | undefined {
    return this.#state.goal;
  }

  /** How many automatic wake-ups have fired since the user last sent a real message. */
  get wakeStreak(): number {
    return this.#state.wakeStreak;
  }

  /**
   * Schedules (or replaces) the space's one-shot wake-up.
   *
   * @param minutes - delay in minutes, between {@link MIN_WAKE_MINUTES} and {@link MAX_WAKE_MINUTES}
   * @param reason - short sentence explaining what to check or resume when woken
   * @param now - current time in milliseconds; defaults to `Date.now()`
   * @returns either the scheduled wake-up or a refusal when the unattended streak limit is reached
   * @throws Error when `minutes` or `reason` is invalid
   */
  // TEST:followup.test.ts[schedule]
  schedule(minutes: unknown, reason: unknown, now = Date.now()): ScheduleResult {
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
    const wake: ScheduledWake = { at: now + Math.round(minutes * this.#minuteMs), reason: text };
    this.#state = { ...this.#state, wake };
    this.#save();
    return { ok: true, wake };
  }

  /**
   * Cancels any scheduled wake-up.
   *
   * @returns true when a pending wake-up was removed
   */
  // TEST:followup.test.ts[schedule]
  cancelWake(): boolean {
    if (!this.#state.wake) return false;
    const { wake: _wake, ...rest } = this.#state;
    this.#state = rest;
    this.#save();
    return true;
  }

  /**
   * Fires and consumes the scheduled wake-up if its time has arrived, incrementing the automatic wake streak.
   *
   * @param now - current time in milliseconds; defaults to `Date.now()`
   * @returns the due wake-up with its new streak count, or undefined when none is due yet
   */
  // TEST:followup.test.ts[due]
  takeDueWake(now = Date.now()): (ScheduledWake & { streak: number }) | undefined {
    const { wake } = this.#state;
    if (!wake || now < wake.at) return undefined;
    const streak = this.#state.wakeStreak + 1;
    const { wake: _wake, ...rest } = this.#state;
    this.#state = { ...rest, wakeStreak: streak };
    this.#save();
    return { ...wake, streak };
  }

  /**
   * Drops a wake-up that expired while `dgrm` was closed on a cold start, without counting it as a fired wake.
   *
   * @param now - current time in milliseconds; defaults to `Date.now()`
   * @returns the expired wake-up that was dropped, or undefined
   */
  // TEST:followup.test.ts[due]
  dropExpiredWake(now = Date.now()): ScheduledWake | undefined {
    const { wake } = this.#state;
    if (!wake || now < wake.at) return undefined;
    const { wake: _wake, ...rest } = this.#state;
    this.#state = rest;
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
   * Marks a goal as active (or updates its remaining summary).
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
   * Marks the active goal finished and clears it.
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

  /** Clears both the scheduled wake-up and active goal and resets the streak (used on `/stop`, `/new`, `/resume`). */
  // TEST:followup.test.ts[clearAll]
  clearAll(): void {
    if (!this.#state.wake && !this.#state.goal && this.#state.wakeStreak === 0) return;
    this.#state = { wakeStreak: 0 };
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
    if (this.#state.wake) {
      const left = Math.max(0, Math.ceil((this.#state.wake.at - now) / this.#minuteMs));
      const when = formatTime(this.#state.wake.at);
      lines.push(`Scheduled wake-up at ${when} (in ${left} min): ${this.#state.wake.reason}`);
    }
    return lines;
  }

  /**
   * Short footer status fragment showing when the next wake-up fires, if any.
   *
   * @returns e.g. `wake 21:06`, or undefined when none is scheduled
   */
  // TEST:followup.test.ts[describe]
  footer(): string | undefined {
    return this.#state.wake ? `wake ${formatTime(this.#state.wake.at)}` : undefined;
  }

  /** Reads `followup.json`, tolerating a missing or corrupt file. */
  #load(): { wake?: ScheduledWake; goal?: ActiveGoal; wakeStreak: number } {
    if (!existsSync(this.#file)) return { wakeStreak: 0 };
    try {
      const raw = JSON.parse(readFileSync(this.#file, "utf8")) as StoredFollowUp;
      const rawWake = typeof raw?.wake?.reason === "string" ? plainLine(raw.wake.reason).slice(0, MAX_TEXT) : "";
      const wake =
        raw?.wake && typeof raw.wake.at === "number" && Number.isFinite(raw.wake.at) && rawWake
          ? { at: raw.wake.at, reason: rawWake }
          : undefined;
      const rawGoal = typeof raw?.goal?.summary === "string" ? plainLine(raw.goal.summary).slice(0, MAX_TEXT) : "";
      const goal =
        raw?.goal && typeof raw.goal.at === "number" && Number.isFinite(raw.goal.at) && rawGoal
          ? { at: raw.goal.at, summary: rawGoal }
          : undefined;
      const wakeStreak =
        typeof raw?.wakeStreak === "number" && Number.isInteger(raw.wakeStreak) && raw.wakeStreak > 0 ? raw.wakeStreak : 0;
      return { ...(wake ? { wake } : {}), ...(goal ? { goal } : {}), wakeStreak };
    } catch {
      return { wakeStreak: 0 };
    }
  }

  /** Atomically persists the state inside the space's state folder. */
  #save(): void {
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    const out: StoredFollowUp = {
      ...(this.#state.wake ? { wake: this.#state.wake } : {}),
      ...(this.#state.goal ? { goal: this.#state.goal } : {}),
      ...(this.#state.wakeStreak > 0 ? { wakeStreak: this.#state.wakeStreak } : {}),
    };
    replaceFile(this.#file, out);
  }
}
