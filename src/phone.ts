// The question that is open in the window, written into a file for the phone: the bridge behind the phone app (Collie) finds the folder in
// the claim of the space and shows the question there. The answers come back as files (reply.ts) and are judged here. Changing the form of the file means changing its readers. What is only added
// disturbs nobody; anything else needs another name in SCHEMA.

import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Answer, Asked, Option } from "./questions.ts";
import { type Filled, MOST_OWN, Replies, type Reply, type Why, ownWords } from "./reply.ts";
import { replaceFile } from "./tasks.ts";
import { NO, NOT_READ, VERBS, YES, changeButtons } from "./unattended.ts";
import { VERSION } from "./version.ts";

/** Marks the file as ours and names its form. */
const SCHEMA = "dogr-pi-commander.ask/1";

/** The name of the file. */
export const ASK_FILE = "ask.json";

/** How many of the questions that are over stay in the file, so that a phone that was away finds out what became of its own. */
const KEPT = 8;

/** How many results of requests stay in the file. */
const KEPT_RESULTS = 32;

/** How long after the last question a late answer is still looked for as often as before, in milliseconds. */
const LATE = 20_000;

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
  /** Whether our own extension asks. A plugin's question can only be answered at the computer, with the same words on its buttons, too. */
  ours?: true;
}

/**
 * Something that waits for the user in the window. `about` tells it from every other: the same object is the same question.
 * `card` is a question of plain code or of a plugin, `local` one that the user has just begun in the window itself, and `form` holds
 * the questions of the commander. `aside` tells whether the user put it aside; a card for which the work stands still has none, because
 * that one cannot be put aside. `answersAt` is when it is answered without the user, in milliseconds since 1970, and
 * `answersWith` the number of the button of a card that is pressed then.
 */
export type Ask =
  | { kind: "card"; about: Card; aside?: boolean; answersAt?: number; answersWith?: number }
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
  | { id: string; kind: "card"; aside?: boolean; answersAt?: number; answersWith?: number; title: string; message: string; buttons: { label: string; phone: boolean }[] }
  | { id: string; kind: "local" }
  | { id: string; kind: "form"; aside: boolean; answersAt?: number; questions: OpenQuestion[] };

/** A newer version that is installed, or the change to one that is under way, as it stands in the file. */
export interface OpenRenewal {
  /** The version that is offered or being changed to: the installed one, or the published one while it is being installed. */
  version: string;
  /** The phone may ask for the restart, or how far it is: being installed, tried out, or waiting until the commander may stop. */
  step: "offered" | "installing" | "trying" | "waiting";
  /** What went wrong the last time with this version: it does not start, or the change to it failed. Why stays at the computer. */
  failed?: "check" | "restart";
}

/** How it stands with a restart. */
export interface Change {
  /** What the phone is told of it. */
  renewal?: OpenRenewal;
  /** Whether a restart is under way, also one that the phone is not told of because the version stays the same. */
  underWay?: boolean;
}

/** The whole file. */
export interface AskDocument {
  schema: string;
  /** The token of the claim. With another one than that the file was left behind by an earlier commander. */
  token: string;
  /** The version of dgrm that runs. Up to 0.9.62 it was missing. */
  version: string;
  /** Missing when no newer version is installed and no change to one is under way. */
  renewal?: OpenRenewal;
  /** What the user at the computer would answer now, if anything waits. */
  open?: Open;
  /** What was open before, the newest last. */
  closed: ({ id: string } & End)[];
  /** What became of the requests, the newest last; missing as long as there was none. */
  replies?: Result[];
}

/** What became of a request. */
export type Result = { request: string; outcome: "taken" } | { request: string; outcome: "refused"; why: Why };

/** What a request does to the question on top, or that it restarts the commander, after everything about it was found right. */
export type Move = { kind: "card"; button: number } | { kind: "form"; answers: Answer[] } | { kind: "touch" } | { kind: "renew" };

/**
 * Checks the answers to a form against its questions. Each has to be there once; one that is left open has nothing chosen.
 *
 * @param filled - the answers as they were sent
 * @param asked - the questions
 * @param idOf - tells the id of a question
 * @returns the answers in the order of the questions; undefined when they do not fit
 */
// TEST:phone.test.ts[unfit, own words]
function answersFor(filled: Filled[], asked: Asked[], idOf: (asked: Asked) => string): Answer[] | undefined {
  if (filled.length !== asked.length) return undefined;
  const answers: Answer[] = [];
  for (const each of asked) {
    const mine = filled.filter(({ question }) => question === idOf(each));
    const [answer] = mine;
    if (!answer || mine.length > 1) return undefined;
    const { chosen } = answer;
    const own = answer.own === undefined ? undefined : ownWords(answer.own);
    if (own !== undefined && (!own || own.length > MOST_OWN)) return undefined;
    if (new Set(chosen).size < chosen.length || chosen.some((at) => at >= each.options.length)) return undefined;
    // Own words take the place of an option, as they do in the window.
    if (!each.several && chosen.length + (own === undefined ? 0 : 1) > 1) return undefined;
    const labels = each.options.filter((_option, at) => chosen.includes(at)).map(({ label }) => label);
    answers.push({ chosen: labels, ...(own === undefined ? {} : { own }) });
  }
  return answers;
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

/**
 * Keeps the file up to date. Nothing here throws: a disk that is full must not disturb the question in the window.
 */
// TEST:phone.test.ts, ui.test.ts[phone]
export class AskFile {
  readonly #file: string;
  readonly #token: string;
  /** The version that runs. */
  readonly #version: string;
  /** Whether the file tells of a newer version. */
  #offers = false;
  /** What was open in the file and is not over yet, and how it ended when it is about to leave the window. Other than the newest these are
   * covered at the moment. */
  #issued: { id: string; about: object; end?: End }[] = [];
  /** The ids of the questions inside of forms. One that stays while others come keeps its id, and the phone what was filled in. */
  readonly #questions = new WeakMap<object, string>();
  #closed: AskDocument["closed"] = [];
  /** What the file holds; undefined when that is not known. */
  #written?: string;
  /** Whether the window is closed. */
  #over = false;
  readonly #inbox: Replies;
  /** What became of the requests. */
  #results: Result[] = [];
  /** A clock that nobody can set. */
  readonly #steady: () => number;
  /** When a question left the window last, by that clock. */
  #lastEnd = -Infinity;

  /**
   * Takes away what an earlier commander left behind.
   *
   * @param folder - the folder from {@link askFolder}
   * @param token - the token of the claim
   * @param now - the clock that the times in the requests are compared with; only tests give another
   * @param steady - the clock that nobody can set; only tests give another
   * @param version - the version that runs; only tests give another
   */
  constructor(folder: string, token: string, now = Date.now, steady = () => performance.now(), version = VERSION) {
    this.#file = join(folder, ASK_FILE);
    this.#token = token;
    this.#version = version;
    this.#steady = steady;
    this.#inbox = new Replies(folder, now);
    this.#clear();
    this.#inbox.open();
  }

  /**
   * Notes how a question ends, before it leaves the window. Without that it counts as gone. The first word counts, and only for a form with
   * exactly these questions.
   *
   * @param about - the question or the questions of the form, as in {@link Ask}
   * @param end - how
   */
  ended(about: object, end: End): void {
    const one = this.#issued.find((each) => isSame(each.about, about));
    if (one) one.end ??= end;
  }

  /**
   * Writes what is open now, when that is something else than before.
   *
   * @param asks - everything that waits for the user, first what they would answer now, then what that covers
   * @param renewal - the newer version that is installed, or the change that is under way, if there is one
   */
  show(asks: Ask[], renewal?: OpenRenewal): void {
    if (this.#over) return;
    this.#offers = renewal !== undefined;
    for (const { id, about, end } of this.#issued.filter((one) => !asks.some((ask) => isSame(ask.about, one.about)))) {
      const replaced = Array.isArray(about) && asks.some(({ kind }) => kind === "form");
      this.#closed.push({ id, ...(end ?? { how: replaced ? "replaced" : "gone" }) });
      this.#issued = this.#issued.filter((one) => one.id !== id);
      this.#lastEnd = this.#steady();
    }
    this.#closed = this.#closed.slice(-KEPT);
    const [top] = asks;
    const value: AskDocument = {
      ...{ schema: SCHEMA, token: this.#token, version: this.#version },
      ...(renewal ? { renewal } : {}),
      ...(top ? { open: this.#open(top) } : {}),
      closed: this.#closed,
      ...(this.#results.length ? { replies: this.#results } : {}),
    };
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

  /** Whether an answer or the wish for a restart can come at any moment. Otherwise a rare look is enough, which only tidies up. */
  get awaits(): boolean {
    return !this.#over && (this.#offers || this.#issued.length > 0 || this.#steady() - this.#lastEnd < LATE);
  }

  /**
   * Takes in the requests from the phone. Each is compared with what is open at that moment and carried out in the same step, so nothing
   * can change in between. What became of it is in the file together with the end of the question.
   *
   * @param asks - tells what waits for the user, as for {@link show}
   * @param act - carries out an answer to what is on top, or the restart. For an answer it has to call {@link ended} with the number of the
   *   request. A restart that is under way already has to stay as it is
   * @param change - tells how it stands with a restart
   */
  // TEST:phone.test.ts[reply], ui.test.ts[reply]
  look(asks: () => Ask[], act: (move: Move, request: string) => void, change: () => Change = () => ({})): void {
    if (this.#over) return;
    for (const { request, reply } of this.#inbox.take()) {
      // Sent once more, because the result did not arrive. It stands in the file.
      if (this.#results.some((one) => one.request === request)) continue;
      this.show(asks(), change().renewal);
      const move = typeof reply === "string" ? reply : this.#judge(reply, asks()[0], change());
      if (typeof move !== "string") act(move, request);
      const result: Result = typeof move === "string" ? { request, outcome: "refused", why: move } : { request, outcome: "taken" };
      this.#results = [...this.#results, result].slice(-KEPT_RESULTS);
      this.show(asks(), change().renewal);
    }
  }

  /** Compares a request with what is on top. Gives what is to be done, or why it is refused. */
  #judge(reply: Reply, top: Ask | undefined, { renewal, underWay }: Change): Move | Why {
    if (reply.token !== this.#token) return "token";
    if ("renew" in reply) {
      // Which version was offered does not matter: what is installed by now is what starts.
      if (underWay) return { kind: "renew" };
      if (top) return "open";
      return renewal ? { kind: "renew" } : "none";
    }
    const { ask, wish } = reply;
    if (!top || this.#idOf(top.about) !== ask) {
      if (this.#issued.some(({ id }) => id === ask)) return "covered";
      return this.#closed.some(({ id }) => id === ask) ? "closed" : "unknown";
    }
    // Of a question that a plugin asks by itself not even the time is for the phone.
    if (top.kind === "local" || ("touch" in wish && top.kind === "card" && !top.about.ours)) return "computer";
    if ("touch" in wish) return { kind: "touch" };
    if (top.kind === "form") {
      const answers = "answers" in wish ? answersFor(wish.answers, top.about, (asked) => this.#questionId(asked)) : undefined;
      return answers ? { kind: "form", answers } : "unfit";
    }
    const may = "button" in wish ? this.#mayPress(top.about)[wish.button] : undefined;
    if (!("button" in wish) || may === undefined) return "unfit";
    return may ? { kind: "card", button: wish.button } : "computer";
  }

  /** Tells for each button of a card whether it may be pressed from the phone. */
  #mayPress({ choices, ours }: Card): boolean[] {
    return fromPhone(choices.map(({ label }) => label)).map((may) => may && ours === true);
  }

  /** Takes the file away for good, because the window closes, and with it whatever was sent. */
  remove(): void {
    this.#over = true;
    this.#clear();
    this.#inbox.remove();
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
      const may = this.#mayPress(ask.about);
      const presses = ask.answersWith === undefined ? {} : { answersWith: ask.answersWith };
      return { id, kind: "card", ...(ask.aside === undefined ? {} : { aside: ask.aside }), ...ends, ...presses, title, message, buttons: choices.map(({ label }, at) => ({ label, phone: may[at]! })) };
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
