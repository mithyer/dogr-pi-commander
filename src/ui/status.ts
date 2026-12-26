// What the terminal is told about the commander with the Program Status Protocol (OSC 7501), so that whoever shows the terminal can say
// that the commander works, waits for the user or is done. pi in `--mode rpc` reports nothing itself.

import type { ProgramStatus } from "@earendil-works/pi-tui";
import { type PiRecord, clean, firstLine } from "./talk.ts";

/** The name the commander reports. It is not `pi`: whoever knows pi would look for its conversation and could find that of an agent. */
const APP = "dgrm";

/**
 * How long the commander has to rest before that is reported, in milliseconds. It rests for a moment again and again: between the report
 * of an agent and the turn that reads it, and between a model that failed and the next one. None of that is news for the user. It is
 * longer than the commander takes to notice a report (`LOOK_EVERY` in extensions/commander.ts) and this window to read it.
 */
const HOLD = 5_000;

/** What the commander is while nothing is under way. */
type Resting = { state: "idle" | "done" } | { state: "error"; message: string };

/** Follows the commander and reports every change once. */
// TEST:status.test.ts
export class StatusReporter {
  readonly #tell: (status: ProgramStatus) => void;
  readonly #hold: number;
  /** Whether a run of the commander is going on. */
  #running = false;
  /** Whether an agent works for the commander. */
  #agentsWork = false;
  /** The title of the question that waits for the user, if any. */
  #question?: string;
  /** How the last run ended. */
  #resting: Resting = { state: "idle" };
  /** What was reported last. */
  #last?: ProgramStatus;
  /** Runs while the commander only just came to rest. */
  #timer?: NodeJS.Timeout;

  /**
   * @param tell - gives a status to the terminal
   * @param hold - how long a rest has to last, in milliseconds; only tests give another
   */
  constructor(tell: (status: ProgramStatus) => void, hold = HOLD) {
    this.#tell = tell;
    this.#hold = hold;
  }

  /**
   * Takes in a record of pi. {@link update} reports what follows from it.
   *
   * @param record - the record
   */
  take(record: PiRecord): void {
    if (record.type === "agent_start") {
      this.#running = true;
      this.#resting = { state: "done" };
    } else if (record.type === "message_end" && record.message?.role === "assistant") {
      // The last answer decides: one that failed is made good by the next one.
      const { stopReason, errorMessage } = record.message;
      this.#resting = stopReason === "error" ? { state: "error", message: firstLine(clean(errorMessage)) || "Error" } : { state: "done" };
    } else if (record.type === "agent_settled") {
      this.#running = false;
      // The user interrupted it and knows that it rests.
      if (record.aborted) this.#resting = { state: "idle" };
    } else if (record.type === "response" && ["new_session", "switch_session"].includes(record.command) && record.success) {
      this.#resting = { state: "idle" };
    }
  }

  /**
   * Reports what the commander does now, when that is something else than before.
   *
   * @param question - the title of the question that waits for the user, if any
   * @param agentsWork - whether an agent works for the commander
   */
  update(question: string | undefined, agentsWork: boolean): void {
    this.#question = question;
    this.#agentsWork = agentsWork;
    const now = this.#now();
    // What is reported already needs no wait any more: the rest was over before it counted.
    if (JSON.stringify(now) === JSON.stringify(this.#last)) return this.stop();
    if (now.state !== "done" && now.state !== "error") return this.#report(now);
    // A question that was answered or put aside must not go on calling for the user while the rest has yet to last.
    if (this.#last?.state === "blocked") this.#report({ app: APP, state: "working" });
    this.#timer ??= setTimeout(() => this.#report(this.#now()), this.#hold);
  }

  /** Ends the wait. Taking the status back is up to the terminal. */
  stop(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** What the commander does now. */
  #now(): ProgramStatus {
    if (this.#question !== undefined) return { app: APP, state: "blocked", kind: "question", message: firstLine(this.#question) };
    // It ends its turn after it handed out work and is woken by the reports, so its work goes on as long as that of its agents.
    if (this.#running || this.#agentsWork) return { app: APP, state: "working" };
    return { app: APP, ...this.#resting };
  }

  /** Reports a status. */
  #report(status: ProgramStatus): void {
    this.stop();
    this.#last = status;
    this.#tell(status);
  }
}
