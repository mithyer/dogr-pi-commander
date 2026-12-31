// Every question with buttons that the commander's extension asks: what each is called, and whether it may be answered without the user. It
// is the only file that asks pi for one, so a question that is not on the list cannot be asked. The window reads the same list.

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

/**
 * The key of the status with which our extension declares each question of its own right before it asks. pi does not tell which extension
 * asks, and the tools of plugins run beside ours. Both records leave pi in the same step, so nothing comes in between. It is no secret: it
 * keeps apart what looks alike, not a plugin that wants to deceive.
 */
export const OURS = "commander-asks";

/** What stands on the list about one kind of question. */
interface Listed {
  /** Its title. Without one each question of this kind brings its own. */
  title?: string;
  /** Whether it is agreed to without the user, once they switched that on and do nothing, or waits for them however long it takes. */
  alone: "agrees" | "waits";
}

/** Every kind of question. A new one belongs here, and "agrees" only when nothing is lost by a yes that nobody gave. */
// TEST:phone.test.ts[buttons]
export const QUESTIONS = {
  /** Whether the commander goes on with an agent in whose pane the user typed. */
  typed: { title: "The user typed there", alone: "agrees" },
  /** Whether the work goes on after too many failures: nothing else stops agents that fail again and again. */
  failures: { title: "Several failures", alone: "waits" },
  /** Whether a change counts that no other debugger checked. */
  unchecked: { title: "Unchecked changes", alone: "agrees" },
  /** Whether an agent works where another commander has some. */
  shared: { title: "Another commander is there", alone: "agrees" },
  /** Whether a thread takes a lock over from one that nobody goes on with: something half done may stand behind the lock. */
  takingOver: { title: "Taking over a lock", alone: "waits" },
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
  landing: { title: "Landing", alone: "waits" },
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

/** The titles of what always waits. */
const WAITING: ReadonlySet<string> = new Set(Object.values(QUESTIONS).flatMap((each) => (each.alone === "waits" ? [each.title] : [])));

/**
 * Tells whether a question with this title waits for the user, whoever asks it and whatever was declared.
 *
 * @param title - the title as the window shows it
 */
// TEST:unattended.test.ts[agreesAt]
export const alwaysWaits = (title: string): boolean => WAITING.has(title);

/** Finds the kind and the title of a question. */
const named = (subject: Subject) => (typeof subject === "string" ? { kind: subject, title: QUESTIONS[subject].title } : subject);

/**
 * Tells the window what the next question is. It has to stand right before the question: with anything in between that waits, the question
 * counts as one of a plugin, and no phone can answer it.
 *
 * @param ctx - the context of the call
 * @param kind - the kind of the question
 * @param title - exactly what pi gets as its title: the window compares both
 */
const declare = (ctx: Asking, kind: Kind, title: string): void => ctx.ui.setStatus(OURS, JSON.stringify({ kind, title }));

/**
 * Asks the user a question with "Yes" and "No".
 *
 * @param ctx - the context of the call
 * @param subject - what the question is
 * @param message - the question itself
 * @returns whether they said yes
 */
// TEST:phone.test.ts[buttons], extension.test.ts[ours]
export function askYesNo(ctx: Asking, subject: Subject, message: string): Promise<boolean> {
  const { kind, title } = named(subject);
  declare(ctx, kind, title);
  return ctx.ui.confirm(title, message);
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
  /** Whether it was declared that the question may be agreed to without the user. A plugin declares nothing, so it is missing there. */
  agrees?: boolean;
}

/** Reads the text of a declaration. Whatever is not one has neither a kind nor a title. */
function read(text: unknown): { kind?: unknown; title?: unknown } {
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
  const { kind, title } = read(before.statusText);
  if (typeof title !== "string") return { agrees: false };
  if (title !== question.title) return {};
  const listed: Listed | undefined = typeof kind === "string" && Object.hasOwn(QUESTIONS, kind) ? QUESTIONS[kind as Kind] : undefined;
  return { ours: true, agrees: listed?.alone === "agrees" };
}
