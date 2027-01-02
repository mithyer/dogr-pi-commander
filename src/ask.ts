// Every question with buttons that the commander's extension asks: what each is called, and whether it may be answered without the user. It
// is the only file that asks pi for one, so a question that is not on the list cannot be asked. The window reads the same list.

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

/**
 * The key of the status with which our extension declares each question of its own right before it asks. pi does not tell which extension
 * asks, and the tools of plugins run beside ours. Both records leave pi in the same step, so nothing comes in between. It is no secret: it
 * keeps apart what looks alike, not a plugin that wants to deceive.
 */
export const OURS = "commander-asks";

/** The key of the status with which our extension takes a question back that the work does not wait for. The text is its number. */
export const TAKEN_BACK = "commander-asks-no-more";

/** What stands on the list about one kind of question. */
interface Listed {
  /** Its title. Without one each question of this kind brings its own. */
  title?: string;
  /**
   * How it is agreed to once the user switched that on and does nothing: after the time they set, which can be none at all ("agrees"), or
   * never without having been shown ("shown"). Until 2027-01-01 the second ones waited for the user however long it took.
   */
  alone: "agrees" | "shown";
  /** Whether it is agreed to without the user only once, until they have done something themselves. */
  once?: true;
}

/**
 * Every kind of question. A new one belongs here, and as "agrees" only when nothing is lost by a yes that nobody saw coming. One whose yes
 * allows more than what it asks about needs a button of its own for that, which is never pressed without the user.
 */
// TEST:phone.test.ts[buttons]
export const QUESTIONS = {
  /** Whether the commander goes on with an agent in whose pane the user typed. */
  typed: { title: "The user typed there", alone: "agrees" },
  /** Whether the work goes on after too many failures: nothing else stops agents that fail again and again. */
  failures: { title: "Several failures", alone: "shown", once: true },
  /** Whether a change counts that no other debugger checked. */
  unchecked: { title: "Unchecked changes", alone: "agrees" },
  /** Whether an agent works where another commander has some. */
  shared: { title: "Another commander is there", alone: "agrees" },
  /** Whether a thread takes a lock over from one that nobody goes on with: something half done may stand behind the lock. */
  takingOver: { title: "Taking over a lock", alone: "shown" },
  /** Whether a model is used that the user did not set for the role. */
  model: { title: "Another model", alone: "agrees" },
  /** Whether an agent starts where agents of the user work. */
  busy: { title: "Agents at work", alone: "agrees" },
  /** Whether a folder in which somebody works gets a new branch. */
  newBranch: { title: "New branch", alone: "agrees" },
  /** Whether it is switched to another branch. */
  switchBranch: { title: "Switch the branch", alone: "agrees" },
  /** Whether it gets the commits of the remote. */
  pull: { title: "Pull", alone: "agrees" },
  /** Whether files are committed. */
  commit: { title: "Commit", alone: "agrees" },
  /** Whether a branch or a tag is pushed. */
  push: { title: "Push", alone: "agrees" },
  /** Whether a branch lands that no debugger passed exactly as it is (the user's decision of 2026-12-30). */
  landing: { title: "Landing", alone: "shown" },
  /** The same when a debugger passed exactly the commits that would land. */
  landingPassed: { title: "Landing, passed by a debugger", alone: "agrees" },
  /** Whether an agent that is gone is opened again. */
  reopen: { title: "Open an agent again", alone: "agrees" },
  /** Whether the conversation that the backend named for a pane is read. */
  pane: { title: "Read your pane", alone: "agrees" },
  /** What happens to changes that are not committed. */
  uncommitted: { title: "Uncommitted changes", alone: "agrees" },
  /** Which conversation of a pane is read. The title names the pane. */
  conversation: { alone: "agrees" },
  /** Whether the commander uses a tool of a plugin. The title names both. */
  plugin: { alone: "agrees" },
} as const satisfies Record<string, Listed>;

/** The name of a kind of question on the list. */
export type Kind = keyof typeof QUESTIONS;

/** The kinds whose title stands on the list. */
export type Named = { [K in Kind]: (typeof QUESTIONS)[K] extends { title: string } ? K : never }[Kind];

/** What a question is: its kind, with a title where the list has none. */
export type Subject = Named | { kind: Exclude<Kind, Named>; title: string };

/** The part of the context that is needed to ask. */
type Asking = { ui: Pick<ExtensionContext["ui"], "confirm" | "select" | "setStatus"> };

/** The titles of what is never agreed to without having been shown. */
const SHOWN: ReadonlySet<string> = new Set(Object.values(QUESTIONS).flatMap((each) => (each.alone === "shown" ? [each.title] : [])));

/**
 * Tells whether a question with this title has to be shown before it is agreed to, whoever asks it and whatever was declared.
 *
 * @param title - the title as the window shows it
 */
// TEST:unattended.test.ts[shown]
export const alwaysShown = (title: string): boolean => SHOWN.has(title);

/** The titles of what is agreed to only once without the user. */
const ONCE: ReadonlySet<string> = new Set(Object.values(QUESTIONS).flatMap((each) => ("once" in each ? [each.title] : [])));

/**
 * Tells whether a question with this title is agreed to without the user only once until they have done something, whoever asks it.
 *
 * @param title - the title as the window shows it
 */
// TEST:unattended.test.ts[once]
export const onlyOnce = (title: string): boolean => ONCE.has(title);

/** Finds the kind and the title of a question. */
const named = (subject: Subject) => (typeof subject === "string" ? { kind: subject, title: QUESTIONS[subject].title } : subject);

/**
 * Tells the window what the next question is. It has to stand right before the question: with anything in between that waits, the question
 * counts as one of a plugin, and no phone can answer it.
 *
 * @param ctx - the context of the call
 * @param kind - the kind of the question
 * @param title - exactly what pi gets as its title: the window compares both
 * @param beside - the number of a question that the work does not wait for
 */
const declare = (ctx: Asking, kind: Kind, title: string, beside?: number): void => ctx.ui.setStatus(OURS, JSON.stringify({ kind, title, beside }));

/**
 * Asks the user a question with "Yes" and "No".
 *
 * @param ctx - the context of the call
 * @param subject - what the question is
 * @param message - the question itself
 * @param beside - given for a question that the work does not wait for: its number, and what takes it back
 * @returns whether they said yes; false as well when it was taken back
 */
// TEST:phone.test.ts[buttons], extension.test.ts[ours]
export function askYesNo(ctx: Asking, subject: Subject, message: string, beside?: { number: number; signal: AbortSignal }): Promise<boolean> {
  const { kind, title } = named(subject);
  declare(ctx, kind, title, beside?.number);
  return ctx.ui.confirm(title, message, beside && { signal: beside.signal });
}

/**
 * Asks the user a question with buttons of its own.
 *
 * @param ctx - the context of the call
 * @param subject - what the question is
 * @param message - what stands below the title; may be empty
 * @param buttons - the buttons, the harmless one last
 * @returns the button that was pressed, or undefined when there was none
 */
// TEST:phone.test.ts[buttons], extension.test.ts[ours]
export function askChoice(ctx: Asking, subject: Subject, message: string, buttons: string[]): Promise<string | undefined> {
  const { kind, title } = named(subject);
  // A choice has no text besides its title. The window shows the first line of it as the title.
  const text = message ? `${title}\n${message}` : title;
  declare(ctx, kind, text);
  return ctx.ui.select(text, buttons);
}

/** What the window knows about who asks a question. */
export interface Declared {
  /** Whether our own extension asks. Without this it is a plugin, whatever the words are. */
  ours?: true;
  /** The number of a question that the work does not wait for: the user can put it aside. Without it the commander stands until the answer. */
  beside?: number;
  /** Whether it was declared that the question may be agreed to without the user. A plugin declares nothing, so it is missing there. */
  agrees?: boolean;
}

/** Reads the text of a declaration. Whatever is not one has neither a kind nor a title. */
function read(text: unknown): { kind?: unknown; title?: unknown; beside?: unknown } {
  try {
    return Object(JSON.parse(String(text)));
  } catch {
    return {};
  }
}

/**
 * Finds out who asks a question and what was declared about it.
 *
 * @param before - the record of pi right before the question, whatever that is
 * @param question - the record of the question
 * @returns what was declared; nothing for a question of a plugin, which is also one that follows the declaration of another title. A
 *   declaration that cannot be read, or whose kind is not on the list, allows nothing
 */
// TEST:talk.test.ts[plugin, declared]
export function declaredBy(before: Record<string, unknown> | undefined, question: Record<string, unknown>): Declared {
  if (before?.type !== "extension_ui_request" || before.method !== "setStatus" || before.statusKey !== OURS) return {};
  const { kind, title, beside } = read(before.statusText);
  if (typeof title !== "string") return { agrees: false };
  if (title !== question.title) return {};
  return { ours: true, agrees: typeof kind === "string" && Object.hasOwn(QUESTIONS, kind), ...(typeof beside === "number" ? { beside } : {}) };
}

/** How long a call waits for the answer to a question that may stay open beside the work, in milliseconds (asked, 2027-01-01). */
export const ASK_WAIT = 30_000;

/** What the window finds in the details of such a call: it did nothing yet, and the same call comes once more after a yes. */
export const WAITS = { waits: true };

/** Ends a call whose question stays open. The message is for the model and is no failure. */
export class StillOpen extends Error {}

/** What a question that may stay open is about. */
export interface Matter {
  /** The call that needs the answer, with what it is for, such as "branch_land t1". It has one open question at most. */
  call: string;
  /** Which of the questions of that call it is: with other facts it takes the place of the same one from before. */
  step: string;
  /** Everything the answer holds for. With anything else in it a yes does not count. The words of the model do not belong here. */
  facts: unknown;
  /** What all questions of the call have in common. Once that is another, no yes to any of them counts any more. */
  state?: unknown;
  /** The thread that waits for the answer, if any. */
  thread?: string;
  /** Whether nobody needs the answer any more once that thread ends or is parked after the question came up. It may be over or parked before. */
  bound?: boolean;
  /** What the model is told when the question stays open. */
  open: string;
  /** Called when the call ends without an answer. */
  left(): void;
  /** Called with an answer that came after that. */
  answered(yes: boolean): void;
  /** Called when the question is taken back after that, unless the commander closes: then somebody has to hear of it later. */
  dropped(): void;
}

/** A question that waits for the user. */
interface Waiting extends Matter {
  /** Its number, by which the window knows it. */
  number: number;
  /** The context of the call that asked. */
  ctx: Asking;
  /** Its kind and everything the answer holds for, as one text. */
  key: string;
  /** What it has in common with the others of the call, as one text. */
  common: string;
  /** When it was asked, in milliseconds since 1970. */
  asked: number;
  /** Takes it back. */
  back: AbortController;
  /** Whether the call that asked is over. */
  alone: boolean;
  /** The answer, once there is one. */
  said?: boolean;
}

/** What the user agreed to. */
type Agreed = Pick<Waiting, "call" | "step" | "key" | "common" | "asked" | "thread" | "bound">;

/**
 * Keeps the questions that do not hold up the work. A call waits for a moment as with every question. After that the question stays in the
 * window and the call ends. A yes is then a permission for the same call with the same facts: the call does all of its checks once more
 * and finds the permission in place of asking. Whoever makes the calls says with {@link OpenQuestions.done} when one ended in any other
 * way than by {@link StillOpen}: nothing that was agreed to outlives that. Nothing is ever done from here, and nothing of it outlives the
 * commander.
 */
// TEST:ask.test.ts
export class OpenQuestions {
  /** How long a call waits, in milliseconds. */
  readonly #wait: number;
  /** What waits for the user. */
  #waiting: Waiting[] = [];
  /** What the user agreed to and no call has used up yet. */
  #agreed: Agreed[] = [];
  /** The number of the last question. */
  #last = 0;

  /** @param wait - how long a call waits; only tests give another */
  constructor(wait = ASK_WAIT) {
    this.#wait = wait;
  }

  /** @returns the threads whose question is open although no call waits for it */
  get threads(): string[] {
    return this.#waiting.flatMap(({ alone, thread }) => (alone && thread ? [thread] : []));
  }

  /**
   * Asks the user, or finds that they agreed to exactly this already.
   *
   * @param ctx - the context of the call
   * @param subject - what the question is
   * @param message - the question itself
   * @param matter - what it is about
   * @returns whether they said yes
   * @throws StillOpen when there is no answer yet
   */
  // TEST:ask.test.ts[later, other facts, other step, twice, race]
  async ask(ctx: Asking & { signal?: AbortSignal }, subject: Subject, message: string, matter: Matter): Promise<boolean> {
    const { call, step } = matter;
    const common = JSON.stringify([matter.state]);
    const key = JSON.stringify([named(subject), matter.state, matter.facts]);
    const before = this.#waiting.find((each) => each.call === call);
    // What was agreed to is not so any more. Should it become so again, the user has seen something else since. The yes to another question
    // of the call was given for the same thing, so it goes, too. A question that comes up for the first time changes nothing about it.
    const other = (each: Agreed) => each.call === call && (each.common !== common || (each.step === step && each.key !== key));
    if (this.#agreed.some(other) || (before && other(before))) this.#agreed = this.#agreed.filter((each) => each.call !== call);
    if (this.#agreed.some((each) => each.call === call && each.step === step)) return true;
    if (before?.key === key && before.step === step) throw new StillOpen(matter.open);
    if (before) this.#takeBack(before, true);

    const one: Waiting = { ...matter, number: ++this.#last, ctx, key, common, asked: Date.now(), back: new AbortController(), alone: false };
    this.#waiting.push(one);
    /** Over once the answer was taken in. When the question was taken back pi says no, which nobody did. */
    const answer = askYesNo(ctx, subject, message, { number: one.number, signal: one.back.signal }).then(
      (yes) => this.#take(one, yes),
      (error) => {
        this.#waiting = this.#waiting.filter((each) => each !== one);
        if (!one.alone) throw error;
      },
    );
    await this.#within(answer, ctx.signal);
    // A run that was stopped does nothing any more, also when the answer came at the same moment: it is told like one that comes later.
    if (one.said !== undefined && !ctx.signal?.aborted) return one.said;
    one.alone = true;
    // Taken back, it is not asked any more, and whoever did that says so.
    if (one.said !== undefined || this.#waiting.includes(one)) one.left();
    if (one.said !== undefined) one.answered(one.said);
    throw new StillOpen(matter.open);
  }

  /**
   * Tells whether the user agreed to something that no call has used up yet.
   *
   * @param call - the call, as in {@link Matter}
   * @returns when they were asked, in milliseconds since 1970: what came after that they did not see; undefined without a yes
   */
  // TEST:ask.test.ts[when]
  agreedTo(call: string): number | undefined {
    return this.#agreed.find((each) => each.call === call)?.asked;
  }

  /**
   * A call ended: it did what it was for, or it cannot be done as the user saw it. What was agreed to for it is used up, and nobody needs
   * the answer to a question of it that is still open.
   *
   * @param call - the call, as in {@link Matter}
   * @returns whether such a question was open
   */
  // TEST:ask.test.ts[once]
  done(call: string): boolean {
    return this.#end((each) => each.call === call);
  }

  /**
   * The same for all calls of a kind.
   *
   * @param kind - how they begin
   * @returns whether a question of them was open
   */
  // TEST:extension.test.ts[failures later]
  doneAll(kind: string): boolean {
    return this.#end((each) => each.call.startsWith(kind));
  }

  /**
   * A call ended before it was known what it is for, so no yes of its kind counts any more. Questions stay open.
   *
   * @param kind - how such calls begin
   */
  // TEST:ask.test.ts[unknown]
  forget(kind: string): void {
    this.#agreed = this.#agreed.filter((each) => !each.call.startsWith(kind));
  }

  /**
   * A thread is over or parked, so nobody needs the answers any more that only it waited for.
   *
   * @param thread - the thread
   * @returns whether such a question was open
   */
  // TEST:ask.test.ts[over]
  over(thread: string): boolean {
    return this.#end((each) => each.bound === true && each.thread === thread);
  }

  /**
   * Takes back every question and every yes that is not used up: the user stopped the work or begins another conversation.
   *
   * @param closes - whether the commander closes, so that somebody has to hear of it later
   * @returns whether a yes was not used up
   */
  // TEST:ask.test.ts[taken back]
  clear(closes = false): boolean {
    const unused = this.#agreed.length > 0;
    this.#agreed = [];
    for (const one of [...this.#waiting]) this.#takeBack(one, !closes);
    return unused;
  }

  /** Takes back what fits; tells whether a question was among it. */
  #end(fits: (each: Agreed) => boolean): boolean {
    this.#agreed = this.#agreed.filter((each) => !fits(each));
    const open = this.#waiting.filter(fits);
    for (const one of open) this.#takeBack(one, true);
    return open.length > 0;
  }

  /** Waits for an answer for a while, and no longer than the run that asked goes on. */
  async #within(answer: Promise<unknown>, signal: AbortSignal | undefined): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    let stopped: (() => void) | undefined;
    try {
      await Promise.race([
        answer,
        new Promise<void>((resolve) => {
          stopped = resolve;
          timer = setTimeout(stopped, this.#wait);
          if (signal?.aborted) stopped();
          signal?.addEventListener("abort", stopped, { once: true });
        }),
      ]);
    } finally {
      clearTimeout(timer);
      if (stopped) signal?.removeEventListener("abort", stopped);
    }
  }

  /** Takes an answer in. A question that is not open any more has none. */
  #take(one: Waiting, yes: boolean): void {
    if (!this.#waiting.includes(one)) return;
    one.said = yes;
    this.#waiting = this.#waiting.filter((each) => each !== one);
    const { call, step, key, common, asked, thread, bound } = one;
    if (yes) this.#agreed.push({ call, step, key, common, asked, thread, bound });
    // Whoever refuses one part of it does not want the rest either.
    else this.#agreed = this.#agreed.filter((each) => each.call !== call);
    if (one.alone) one.answered(yes);
  }

  /** Takes one question back. */
  #takeBack(one: Waiting, tells: boolean): void {
    this.#waiting = this.#waiting.filter((each) => each !== one);
    // pi does not tell the window that nobody waits for the answer any more.
    one.ctx.ui.setStatus(TAKEN_BACK, String(one.number));
    one.back.abort();
    if (one.alone && tells) one.dropped();
  }
}
