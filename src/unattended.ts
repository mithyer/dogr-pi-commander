// The buttons of the questions, and what happens to a question when the user is not there: which button lets the work go on, and how long
// the window waits before it takes it. The user switches this on in the settings; without that every question waits for as long as it takes.

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Declared } from "./ask.ts";

/** The button that agrees to a question. */
export const YES = "Yes";

/** The button that refuses it. */
export const NO = "No";

/** The button that allows a tool of a plugin for good. */
export const ALWAYS = "Always allow";

/** The button that allows a program that runs any code, until the commander restarts or opens another conversation. */
export const SESSION = "Allow this session";

/** How the button begins that goes on beside changes which are not committed, and leaves them as they are. */
export const LEAVE = "Leave them and ";

/** What can happen next to changes that are not committed. */
export const VERBS = ["start", "switch", "open it", "send it"] as const;

/**
 * Names the buttons of the question about changes that are not committed.
 *
 * @param verb - what happens next
 * @returns the one that commits them before, the one that leaves them, and the one that stops
 */
export const changeButtons = (verb: (typeof VERBS)[number]) => ({ commit: `Commit, then ${verb}`, leave: `${LEAVE}${verb}`, stop: `Do not ${verb}` });

/** The button that keeps every conversation of the user unread. The others of that question name one each, the newest first. */
export const NOT_READ = "Do not read";

/** How the message begins with which the window answers the form in place of the user. */
const ALONE = "[note of dgrm, not a message of the user] The user did not answer this form";

/** The most time between two looks that counts, in milliseconds. A computer that slept must not wake up to an answer. */
const MOST_BETWEEN = 5_000;

/** How long a question stands there that has to be shown although the user set "at once", in seconds (owner's decision of 2027-01-01). */
const AT_LEAST = 60;

/** Whether a question is answered without the user, and after how long. */
export interface Wait {
  /** Whether it is answered at all. */
  on: boolean;
  /** How long it waits for the user before, in seconds; 0 when it is not shown at all, which only a confirmation can be. */
  seconds: number;
}

/**
 * Tells how long a confirmation waits before it is agreed to. Only "at once" is changed, and only for what nobody may agree to unseen.
 *
 * @param wait - what the user set for the confirmations
 * @param shown - whether the question has to be shown: one of `alwaysShown`
 * @returns the same, with a minute in place of "at once" for such a question
 */
// TEST:unattended.test.ts[shown]
export const shownFor = (wait: Wait, shown: boolean): Wait => (shown && wait.seconds === 0 ? { ...wait, seconds: AT_LEAST } : wait);

/** What decides whether a question is answered without the user: its words, and what was declared about it. */
export interface Answerable extends Declared {
  title: string;
  choices: { label: string }[];
}

/**
 * Finds the button that agrees to a question and to nothing beyond it: never one that allows something for good or for the session.
 *
 * @param question - the question as the window holds it
 * @returns the number of the button, or undefined when the question waits for the user: one of ours that was not declared to agree, and one
 *   with no button that is known to agree. Of a plugin's buttons that is "Yes" alone
 */
// TEST:unattended.test.ts[agreesAt]
export function agreesAt({ choices, ours, agrees }: Answerable): number | undefined {
  if (agrees === false || (ours && !agrees)) return undefined;
  const at = choices.findIndex(({ label }) => label === YES || (ours && label.startsWith(LEAVE)));
  if (at >= 0) return at;
  return ours && choices.length > 1 && choices.at(-1)!.label === NOT_READ ? 0 : undefined;
}

/**
 * Writes a time for a sentence.
 *
 * @param seconds - the time
 * @returns such as "30 s" or "5 min"
 */
// TEST:unattended.test.ts[times]
export const duration = (seconds: number): string => (seconds % 60 ? `${seconds} s` : `${seconds / 60} min`);

/**
 * Writes the time that is left as a clock shows it.
 *
 * @param seconds - the time
 * @returns such as "0:09"
 */
// TEST:unattended.test.ts[times]
export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/**
 * Tells the commander why it gets answers that the user did not send.
 *
 * @param seconds - how long the form waited
 * @returns the line above the answers
 */
export const aloneText = (seconds: number): string =>
  `${ALONE} within ${duration(seconds)}. They set that dgrm then sends what is recommended, and that it counts as their answer.`;

/**
 * Tells whether a message came from {@link aloneText} and not from the user.
 *
 * @param text - the message
 */
// TEST:extension.test.ts[failures]
export const isAlone = (text: unknown): boolean => typeof text === "string" && text.startsWith(ALONE);

/**
 * Keeps in mind that the work went on after failures without the user, so that this happens only once until they have done something
 * (owner's decision of 2027-01-01). It is kept in a file as well: a commander that crashed and came back has not heard from the user.
 */
// TEST:unattended.test.ts[once]
export class Once {
  readonly #file?: string;
  /** Whether it was used up. */
  #used: boolean;
  /** The questions that came while it was used up. They wait until they are answered, also when the user does something else meanwhile. */
  readonly #waiting = new WeakSet<object>();

  /** @param tasks - the folder with the tasks of the space; without one it is kept only as long as the window runs */
  constructor(tasks?: string) {
    this.#file = tasks === undefined ? undefined : join(tasks, "went-on-alone");
    this.#used = this.#file !== undefined && existsSync(this.#file);
  }

  /**
   * Tells whether a question has to wait for the user. Once it had to, it does so for good.
   *
   * @param question - a question that is agreed to only once
   */
  waits(question: object): boolean {
    if (this.#used) this.#waiting.add(question);
    return this.#waiting.has(question);
  }

  /** Such a question was agreed to without the user. */
  use(): void {
    this.#used = true;
    this.#keep((file) => {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, "", { mode: 0o600 });
    });
  }

  /** The user did something themselves, so it counts anew. */
  renew(): void {
    if (!this.#used) return;
    this.#used = false;
    this.#keep((file) => rmSync(file, { force: true }));
  }

  /** Changes the file. When that fails, the window still knows it for as long as it runs. */
  #keep(change: (file: string) => void): void {
    try {
      if (this.#file !== undefined) change(this.#file);
    } catch {
      // The folder cannot be written. The commander needs it, too, and says so.
    }
  }
}

/** Counts down for one question at a time. */
// TEST:unattended.test.ts[countdown]
export class Countdown {
  readonly #now: () => number;
  /** What is counted for, and how long that was to wait. */
  #about?: object;
  #whole = 0;
  /** What is left, and when that was looked at last, in milliseconds. */
  #left = 0;
  #looked = 0;

  /** @param now - the clock; only tests give another */
  constructor(now = Date.now) {
    this.#now = now;
  }

  /**
   * Tells how much time is left. The time starts anew for another question and when the user changed how long it is.
   *
   * @param about - the question that waits, if any
   * @param wait - what the user set for questions of its kind
   * @returns the seconds that are left, 0 when it is to be answered now; undefined when nothing is counted
   */
  look(about: object | undefined, { on, seconds }: Wait): number | undefined {
    const now = this.#now();
    const whole = seconds * 1000;
    if (!about || !on) {
      this.#about = undefined;
      return undefined;
    }
    if (about !== this.#about || whole !== this.#whole) [this.#about, this.#whole, this.#left] = [about, whole, whole];
    // A clock that was set back must not give more time than there was.
    else this.#left -= Math.max(0, Math.min(now - this.#looked, MOST_BETWEEN));
    this.#looked = now;
    return Math.max(0, Math.ceil(this.#left / 1000));
  }

  /** When the time is over, in milliseconds since 1970; undefined when nothing is counted. It stays the same as long as the time just runs. */
  // TEST:unattended.test.ts[countdown]
  get ends(): number | undefined {
    return this.#about && this.#looked + this.#left;
  }

  /** Starts the time anew, because the user is there. */
  restart(): void {
    this.#left = this.#whole;
    this.#looked = this.#now();
  }
}
