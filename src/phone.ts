// The question that is open in the window, written into a file for the phone: the bridge behind the phone app (Collie) finds the folder in
// the claim of the space and shows the question there. Changing the form of the file means changing its readers. What is only added
// disturbs nobody; anything else needs another name in SCHEMA.

import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Asked, Option } from "./questions.ts";
import { replaceFile } from "./tasks.ts";
import { NO, NOT_READ, VERBS, YES, changeButtons } from "./unattended.ts";

/** Marks the file as ours and names its form. */
const SCHEMA = "dogr-pi-commander.ask/1";

/** The name of the file. */
export const ASK_FILE = "ask.json";

/** How many of the questions that are over stay in the file, so that a phone that was away finds out what became of its own. */
const KEPT = 8;

/** The buttons that may be pressed from the phone, by what stands on them. */
const FROM_PHONE = new Set([YES, NO, NOT_READ, ...VERBS.flatMap((verb) => Object.values(changeButtons(verb)))]);

/** How a question ended: at the computer, from a phone, by itself after a time, because other questions took its place, or with what it was about. */
export type How = "computer" | "phone" | "alone" | "replaced" | "gone";

/** The end of a question. */
export interface End {
  how: How;
  /** The number of the button that was pressed, for a question with buttons. */
  button?: number;
  /** The number of the request that brought the answer, when it came from a phone. */
  request?: string;
}

/** A question with buttons, as the window holds it. */
interface Card {
  title: string;
  message: string;
  choices: { label: string }[];
}

/**
 * Something that waits for the user in the window. `about` tells it from every other: the same object is the same question.
 * `card` is a question of plain code or of a plugin, `local` one that the user has just begun in the window itself, and `form` holds
 * the questions of the commander. `answersAt` is when it is answered without the user, in milliseconds since 1970.
 */
export type Ask =
  | { kind: "card"; about: Card; answersAt?: number }
  | { kind: "local"; about: object }
  | { kind: "form"; about: Asked[]; aside: boolean; answersAt?: number };

/** One question of a form in the file. Every text is one line. */
interface OpenQuestion {
  id: string;
  topic: string;
  question: string;
  background?: string;
  several: boolean;
  options: Option[];
}

/** The question that is open, as it stands in the file. The harmless button of a card is the last one. */
type Open =
  | { id: string; kind: "card"; answersAt?: number; title: string; message: string; buttons: { label: string; phone: boolean }[] }
  | { id: string; kind: "local" }
  | { id: string; kind: "form"; aside: boolean; answersAt?: number; questions: OpenQuestion[] };

/** The whole file. */
export interface AskDocument {
  schema: string;
  /** The token of the claim. With another one than that the file was left behind by an earlier commander. */
  token: string;
  /** What the user at the computer would answer now, if anything waits. */
  open?: Open;
  /** What was open before, the newest last. */
  closed: ({ id: string } & End)[];
}

/**
 * Tells which buttons of a question may be pressed from the phone. Whatever nobody put on the list can only be pressed at the computer,
 * and so can what allows more than this once. This keeps from mistakes; it is no lock, because a phone can also send keys.
 *
 * @param labels - what stands on the buttons
 * @returns for each button whether it may
 */
// TEST:phone.test.ts[buttons]
export function fromPhone(labels: string[]): boolean[] {
  // Only there each button names a conversation, which no list can hold.
  const names = labels.at(-1) === NOT_READ;
  return labels.map((label) => FROM_PHONE.has(label) || (names && /^\d+\. /.test(label)));
}

/**
 * Makes the folder for the file, for this user alone.
 *
 * @param place - where it belongs, see `tasksPlace`
 * @returns its path without links in it, as the reader wants it; undefined when it cannot be used, and then no phone is told anything
 */
// TEST:phone.test.ts[folder]
export function askFolder(place: string): string | undefined {
  try {
    mkdirSync(place, { recursive: true, mode: 0o700 });
    // It may be there from before, or from a stricter or looser `umask`.
    chmodSync(place, 0o700);
    return realpathSync(place);
  } catch {
    return undefined;
  }
}

/** Whether two values are the same question, or forms with the same questions. */
function isSame(one: object, other: object): boolean {
  if (!Array.isArray(one) || !Array.isArray(other)) return one === other;
  return one.length === other.length && one.every((each, at) => each === other[at]);
}

/** What stands for a question or a form where its end is noted. */
const markOf = (about: object): object => (Array.isArray(about) ? about[0] : about);

/**
 * Keeps the file up to date. Nothing here throws: a disk that is full must not disturb the question in the window.
 */
// TEST:phone.test.ts, ui.test.ts[phone]
export class AskFile {
  readonly #file: string;
  readonly #token: string;
  /** What was open in the file and is not over yet. Other than the newest these are covered at the moment. */
  #issued: { id: string; about: object }[] = [];
  /** The ids of the questions inside of forms. One that stays while others come keeps its id, and the phone what was filled in. */
  readonly #questions = new WeakMap<object, string>();
  /** How questions ended that are about to leave the window. */
  readonly #ends = new WeakMap<object, End>();
  #closed: AskDocument["closed"] = [];
  /** What the file holds; undefined when that is not known. */
  #written?: string;
  /** Whether the window is closed. */
  #over = false;

  /**
   * Takes away what an earlier commander left behind.
   *
   * @param folder - the folder from {@link askFolder}
   * @param token - the token of the claim
   */
  constructor(folder: string, token: string) {
    this.#file = join(folder, ASK_FILE);
    this.#token = token;
    this.#clear();
  }

  /**
   * Notes how a question ends, before it leaves the window. Without that it counts as gone. The first word counts.
   *
   * @param about - the question or the questions of the form, as in {@link Ask}
   * @param end - how
   */
  ended(about: object, end: End): void {
    const mark = markOf(about);
    if (!this.#ends.has(mark)) this.#ends.set(mark, end);
  }

  /**
   * Writes what is open now, when that is something else than before.
   *
   * @param asks - everything that waits for the user, first what they would answer now, then what that covers
   */
  show(asks: Ask[]): void {
    if (this.#over) return;
    for (const { id, about } of this.#issued.filter((one) => !asks.some((ask) => isSame(ask.about, one.about)))) {
      const replaced = Array.isArray(about) && asks.some(({ kind }) => kind === "form");
      this.#closed.push({ id, ...(this.#ends.get(markOf(about)) ?? { how: replaced ? "replaced" : "gone" }) });
      this.#issued = this.#issued.filter((one) => one.id !== id);
    }
    this.#closed = this.#closed.slice(-KEPT);
    const [top] = asks;
    const value: AskDocument = { schema: SCHEMA, token: this.#token, ...(top ? { open: this.#open(top) } : {}), closed: this.#closed };
    const text = JSON.stringify(value);
    if (text === this.#written) return;
    try {
      replaceFile(this.#file, value);
      this.#written = text;
    } catch {
      // The old file would go on calling a question open that is over. The next look tries to write again.
      this.#clear();
    }
  }

  /** Takes the file away for good, because the window closes. */
  remove(): void {
    this.#over = true;
    this.#clear();
  }

  /** Takes the file away, and half of one that could not be finished. */
  #clear(): void {
    this.#written = undefined;
    for (const file of [this.#file, `${this.#file}.new`]) {
      try {
        rmSync(file, { force: true });
      } catch {
        // Whoever reads it finds the token of another claim there, or a commander that is gone.
      }
    }
  }

  /** The id of what is on top: the one it had, or a new one. */
  #idOf(about: object): string {
    const known = this.#issued.find((one) => isSame(one.about, about));
    if (known) return known.id;
    const id = randomUUID();
    this.#issued.push({ id, about });
    return id;
  }

  /** The id of a question inside of a form. */
  #questionId(asked: Asked): string {
    const id = this.#questions.get(asked) ?? randomUUID();
    this.#questions.set(asked, id);
    return id;
  }

  /** Writes down what is on top. */
  #open(ask: Ask): Open {
    const id = this.#idOf(ask.about);
    if (ask.kind === "local") return { id, kind: "local" };
    const ends = ask.answersAt === undefined ? {} : { answersAt: ask.answersAt };
    if (ask.kind === "card") {
      const { title, message, choices } = ask.about;
      const labels = choices.map(({ label }) => label);
      const may = fromPhone(labels);
      return { id, kind: "card", ...ends, title, message, buttons: labels.map((label, at) => ({ label, phone: may[at]! })) };
    }
    const questions = ask.about.map((asked) => ({
      id: this.#questionId(asked),
      topic: asked.topic,
      question: asked.question,
      ...(asked.background ? { background: asked.background } : {}),
      several: asked.several === true,
      options: asked.options,
    }));
    return { id, kind: "form", aside: ask.aside, ...ends, questions };
  }
}
