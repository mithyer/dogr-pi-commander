// The buttons of the questions, and what happens to a question when the user is not there: which button lets the work go on, and how long
// the window waits before it takes it. The user switches this on in the settings; without that every question waits for as long as it takes.

/** The button that agrees to a question. */
export const YES = "Yes";

/** The button that refuses it. */
export const NO = "No";

/** The button that allows a tool of a plugin for good. */
export const ALWAYS = "Always allow";

/** The button that allows a program that runs any code, until the commander restarts or opens another conversation. */
export const SESSION = "Allow this session";

/**
 * The key of the empty status that our extension sets right before each question of its own. pi does not tell which extension asks, and the
 * tools of plugins run beside ours. Both records leave pi in the same step, so nothing comes in between. It is no secret: it keeps apart
 * what looks alike, not a plugin that wants to deceive.
 */
export const OURS = "commander-asks";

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

/** The title of the question whether the work goes on after too many failures. It always waits for the user: nothing else stops agents that
 * fail again and again. */
export const FAILURES = "Several failures";

/** The title of the questions before a branch lands that no debugger passed exactly as it is. They always wait for the user (their decision of
 * 2026-12-30). */
export const LANDING = "Landing";

/** The title of the same questions when a debugger passed exactly the commits that would land. */
export const LANDING_PASSED = "Landing, passed by a debugger";

/** The title of the question whether a thread takes a lock over from one that nobody goes on with. It always waits for the user: something
 * half done may stand behind the lock. */
export const TAKING_OVER = "Taking over a lock";

/** The questions that are never answered without the user, by their titles. */
const ALWAYS_WAIT: readonly string[] = [FAILURES, LANDING, TAKING_OVER];

/** How the message begins with which the window answers the form in place of the user. */
const ALONE = "[note of dgrm, not a message of the user] The user did not answer this form";

/** The most time between two looks that counts, in milliseconds. A computer that slept must not wake up to an answer. */
const MOST_BETWEEN = 5_000;

/** Whether a question is answered without the user, and after how long. */
export interface Wait {
  /** Whether it is answered at all. */
  on: boolean;
  /** How long it waits for the user before, in seconds; 0 when it is not shown at all, which only a confirmation can be. */
  seconds: number;
}

/**
 * Finds the button that agrees to a question and to nothing beyond it: never one that allows something for good or for the session.
 *
 * @param title - the title of the question
 * @param labels - what stands on the buttons
 * @returns the number of the button, or undefined when the question waits for the user: those about failures, about a landing that
 *   no debugger passed and about taking over a lock, and one with no button that is known to agree, as in a question of a plugin
 */
// TEST:unattended.test.ts[agreesAt]
export function agreesAt(title: string, labels: string[]): number | undefined {
  if (ALWAYS_WAIT.includes(title)) return undefined;
  const at = labels.findIndex((label) => label === YES || label.startsWith(LEAVE));
  if (at >= 0) return at;
  return labels.length > 1 && labels.at(-1) === NOT_READ ? 0 : undefined;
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
