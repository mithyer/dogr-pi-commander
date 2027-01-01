// What the user and the commander have said, built from the records of `pi --mode rpc`. No terminal is touched here.

import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { type Declared, TAKEN_BACK, declaredBy } from "../ask.ts";
import { ASK_USER, type Asked } from "../questions.ts";
import { NEW, NONE } from "../threads.ts";
import { NO, YES, duration } from "../unattended.ts";

/** How urgent a line is. */
export type Tone = "info" | "warning" | "error";

/** What a piece of news about an agent means for the user. */
export type Sense = "good" | "bad" | "attention" | "plain";

/** One thing in the conversation, from the oldest to the newest. */
export type Entry =
  | { kind: "user"; text: string }
  | { kind: "commander"; text: string }
  /** What the commander sees and whom it gives what, said when it hands out work. */
  | { kind: "plan"; saw: string; plan: string }
  /** Questions of the commander, which the user answers in the form. */
  | { kind: "asked"; questions: string[] }
  /** What happened to an agent. `beside` marks what the side with the agents shows, too. */
  | { kind: "news"; text: string; sense: Sense; beside?: true }
  /** A step, an answer or a notice. `notice` marks those that the history of pi does not hold, `beside` is as with news. */
  | { kind: "line"; text: string; tone: Tone; notice?: true; beside?: true };

/** A question of the program that only the user can answer, and only with a button. */
export interface Question extends Declared {
  /** The number under which pi waits for the answer. */
  id: string;
  title: string;
  message: string;
  /** The buttons. The harmless one is last: it is chosen at the start and by Escape. */
  choices: { label: string; reply: Record<string, unknown> }[];
}

/** A record of pi: an event, a response or a request of an extension. */
export type PiRecord = Record<string, any>;

/** Control characters except tab and line feed, and the marks that turn the direction of text around. */
const UNSAFE = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Makes a text that came from a model or a program safe to draw: it cannot move the cursor, change colors or disguise itself.
 *
 * @param text - any value
 * @returns the text
 */
// TEST:talk.test.ts[clean]
export function clean(text: unknown): string {
  return stripTerminalSequences(String(text ?? "")).replace(/\r\n?/g, "\n").replace(UNSAFE, " ").trim();
}

/**
 * Makes a text safe to draw as one line, because a further one could look like another part of the window or of a message.
 *
 * @param text - any value
 * @returns the line
 */
// TEST:phone.test.ts[own words]
export const oneLine = (text: unknown): string => clean(text).replace(/\s+/g, " ");

/** The steps that show in the block of the agent. */
const BESIDE = new Set(["agent_start", "agent_send", "agent_reopen", "agent_answer", "agent_stop"]);

/** Makes a question of the commander safe to draw. What is empty then is left out where it need not be there. */
function cleanAsked({ topic, question, background, several, options }: Asked): Asked {
  return {
    topic: oneLine(topic),
    question: oneLine(question),
    ...(oneLine(background) ? { background: oneLine(background) } : {}),
    ...(several ? { several } : {}),
    options: options.map(({ label, what, pros, cons, recommended }) => ({
      label: oneLine(label),
      what: oneLine(what),
      pros: pros.map(oneLine),
      cons: cons.map(oneLine),
      ...(oneLine(recommended) ? { recommended: oneLine(recommended) } : {}),
    })),
  };
}

/** The first line of a text. */
export const firstLine = (text: string) => text.split("\n", 1)[0]!;

/**
 * Says what a tool call of the commander does.
 *
 * @param name - the tool
 * @param args - what it was called with
 * @returns the line, or nothing for a tool that shows itself in another way
 */
// TEST:talk.test.ts[steps]
function step(name: string, args: PiRecord): string | undefined {
  const { task, title, role, branch } = args;
  /** The thread that a step names, when it is one that is there already. */
  const thread = args.thread && args.thread !== NEW && args.thread !== NONE ? ` ${oneLine(args.thread)}` : "";
  const goals: Record<string, string> = {
    done: `Marked the goal${thread} finished`,
    parked: `Parked the goal${thread}`,
    dropped: `Gave up the goal${thread}`,
    active: args.summary ? `Tracking goal${thread}: ${oneLine(args.summary)}` : `Taking up the goal${thread} again`,
  };
  const steps: Record<string, string> = {
    space_status: "Looked at the space",
    project_facts: "Looked at the project",
    agent_start: `Starting a ${clean(role)}: ${clean(title)}`,
    agent_send: `Sending ${clean(task)} a new instruction`,
    agent_reopen: `Opening ${clean(task)} again`,
    agent_answer: `Answering the question of ${clean(task)}`,
    agent_stop: `Stopping ${clean(task)}`,
    agent_read: `Looking at the screen of ${clean(task)}`,
    task_report: `Reading the report of ${clean(task)}`,
    pane_read: "Asking to read one of your panes",
    worktree_add: `Making a worktree for ${clean(branch)}`,
    worktree_remove: `Removing the worktree of ${clean(branch)}`,
    branch_add: `Making the branch ${clean(branch)}`,
    branch_switch: `Switching to the branch ${clean(branch)}`,
    git_commit: "Preparing a commit",
    git_push: args.tag ? `Preparing the push of the tag ${clean(args.tag)}` : "Preparing a push",
    git_pull: "Getting the news of the remote",
    branch_land: "Bringing a finished branch into its base",
    tag_add: `Making the tag ${clean(args.name)}`,
    wake_after: args.cancel ? `Cleared the scheduled wake-up${thread && ` of${thread}`}` : `Scheduled a wake-up in ${clean(args.minutes)} min${thread && ` for${thread}`}`,
    goal_status: goals[args.state] ?? "Looked at the goals",
  };
  // The program says itself why a check is left out, and the questions stand in the conversation once they are asked.
  if (name === "review_skip" || name === ASK_USER) return undefined;
  return steps[name] ?? clean(name).replaceAll("_", " ");
}

/** The conversation as it is drawn. */
// TEST:talk.test.ts
export class Talk {
  /** Everything said so far. */
  entries: Entry[] = [];
  /** The questions that wait, the oldest first. The window shows those first for which the commander stands still. */
  questions: Question[] = [];
  /** The questions of the commander that are open. It does not wait for them: the answers are a message of the user. */
  asked: Asked[] = [];
  /** What runs in the space, as the extension tells it. */
  status = "";
  /** What stands under the logo: the version, the model and the folder. */
  about: string[] = [];
  /** Whether the commander is at work. */
  busy = false;
  /** Whether the user had the conversation shortened and pi has not finished that. It takes no text meanwhile. */
  shortening = false;
  /** The record before: our own extension declares each of its questions there, see {@link declaredBy}. */
  #before?: PiRecord;
  /** The text of the commander that still grows. */
  #growing?: Extract<Entry, { kind: "commander" }>;
  /** Plan cards shown for dispatches that have not finished yet; rolled back if the call fails or does not start. */
  #plans: { id?: string; entry: Extract<Entry, { kind: "plan" }> }[] = [];

  /**
   * Takes in one record of pi. It has to get every one, also those it does nothing with: what our own extension declares before a question of
   * its own holds for the very next record alone.
   *
   * @param record - an event, a request of an extension or a response
   * @returns the record to answer pi with at once, for a request that this program cannot show
   */
  // TEST:talk.test.ts[plugin]
  apply(record: PiRecord): PiRecord | undefined {
    const before = this.#before;
    this.#before = record;
    switch (record.type) {
      case "agent_start":
        this.busy = true;
        break;
      case "agent_settled":
        this.busy = false;
        this.#growing = undefined;
        this.#plans = [];
        break;
      case "message_start":
        if (record.message?.role === "assistant") this.#growing = undefined;
        break;
      case "message_update":
        if (record.assistantMessageEvent?.type === "text_delta") this.#grow(record.assistantMessageEvent.delta);
        break;
      case "message_end":
        this.#message(record.message);
        break;
      case "tool_execution_start":
        this.#called(record.toolName, record.args ?? {}, typeof record.toolCallId === "string" ? record.toolCallId : undefined);
        break;
      case "tool_execution_end":
        this.#result(record.result, record.isError, record.toolName, typeof record.toolCallId === "string" ? record.toolCallId : undefined);
        break;
      case "auto_retry_start":
        this.#notice("The model did not answer; trying again.", "warning");
        break;
      case "compaction_start":
        this.#notice("Shortening the older part of the conversation.", "info");
        break;
      case "extension_error":
        this.#notice(`The commander failed: ${clean(record.error)}`, "error");
        break;
      case "extension_ui_request":
        return this.#request(record, before);
    }
    return undefined;
  }

  /**
   * Builds the conversation anew from the history of a session.
   *
   * @param messages - the messages that pi holds
   */
  load(messages: PiRecord[]): void {
    // Notices are not part of the history: those that came in meanwhile stay.
    const notices = this.entries.filter((entry) => entry.kind === "line" && entry.notice);
    this.entries = [];
    this.asked = [];
    this.#growing = undefined;
    this.#plans = [];
    for (const message of messages) {
      if (message.role === "user") {
        this.said(textOf(message.content));
        // Whatever the user said after a question, the conversation went on from there.
        this.asked = [];
      }
      else if (message.role === "assistant") {
        this.#message(message);
        for (const part of message.content ?? []) {
          if (part.type === "toolCall") this.#called(part.name, part.arguments ?? {}, typeof part.id === "string" ? part.id : undefined);
        }
      } else if (message.role === "toolResult") {
        this.#result(message, message.isError, message.toolName, typeof message.toolCallId === "string" ? message.toolCallId : undefined);
      } else this.#message(message);
    }
    this.#plans = [];
    this.entries.push(...notices);
  }

  /** Writes down what the user said. */
  said(text: string): void {
    this.#growing = undefined;
    this.entries.push({ kind: "user", text: clean(text) });
  }

  /** Writes down a notice of this program. */
  note(text: string, tone: Tone): void {
    this.#notice(text, tone);
  }

  /**
   * Takes a question off the list and writes down the answer.
   *
   * @param question - the question
   * @param label - the chosen button
   * @param alone - how long the question waited in seconds, when the user did not press it
   * @param phone - whether it was pressed on a phone
   */
  // TEST:ui.test.ts[unattended, reply]
  answered(question: Question, label: string, alone?: number, phone = false): void {
    this.questions = this.questions.filter((each) => each !== question);
    // The user has to find what was decided without them.
    if (alone === 0) this.#notice(`${question.title}: ${label} (without you)`, "info");
    else if (alone !== undefined) this.#notice(`${question.title}: ${label} (without you, after ${duration(alone)})`, "warning");
    else this.#notice(`${question.title}: ${label}${phone ? " (from the phone)" : ""}`, "info");
  }

  /** Forgets the conversation, for a new one. */
  clear(): void {
    this.entries = [];
    this.asked = [];
    this.#growing = undefined;
    this.#plans = [];
  }

  /** Takes a question off the list that nobody waits for any more. Only one that the work does not wait for can go that way. */
  // TEST:talk.test.ts[taken back]
  #takenBack(number: number): void {
    const question = this.questions.find(({ beside }) => beside === number);
    if (!question) return;
    this.questions = this.questions.filter((each) => each !== question);
    this.#notice(`${question.title}: this question is over without an answer`, "info");
  }

  /** Adds a line that the history of pi does not hold. */
  #notice(text: string, tone: Tone): void {
    this.entries.push({ kind: "line", text, tone, notice: true });
  }

  /** Adds to the text of the commander that is being written. */
  #grow(delta: unknown): void {
    if (!this.#growing) this.entries.push((this.#growing = { kind: "commander", text: "" }));
    this.#growing.text += stripTerminalSequences(String(delta ?? "")).replace(UNSAFE, " ");
  }

  /** Takes in a finished message. */
  #message(message: PiRecord | undefined): void {
    if (message?.role === "assistant") {
      // The finished text counts, not what was put together from the pieces.
      const text = clean(textOf(message.content));
      if (this.#growing) this.#growing.text = text;
      else if (text) this.entries.push({ kind: "commander", text });
      this.#growing = undefined;
      if (message.stopReason === "error") this.#notice(`The model failed: ${clean(message.errorMessage)}`, "error");
    } else if (message?.role === "custom" && message.customType === "agent-news") {
      // The content is written for the model; the facts for the user are in the details.
      const text = newsLine(message.details);
      // That an agent takes long is said here alone.
      if (text) this.entries.push({ kind: "news", text, sense: senseOf(message.details), ...(message.details.late ? {} : { beside: true }) });
    }
  }

  /** Shows what a tool call is about. */
  #called(name: string, args: PiRecord, id?: string): void {
    const [saw, plan] = [clean(args.saw), clean(args.plan)];
    if (saw || plan) {
      const entry: Extract<Entry, { kind: "plan" }> = { kind: "plan", saw, plan };
      this.entries.push(entry);
      this.#plans.push({ id, entry });
    }
    const text = step(name, args);
    if (text) this.entries.push({ kind: "line", text, tone: "info", ...(BESIDE.has(name) ? { beside: true } : {}) });
    this.#growing = undefined;
  }

  /** Shows a tool call that did not do what it was called for, and opens the questions of one that asks the user. */
  // TEST:talk.test.ts[asked, steps, still open]
  #result(result: PiRecord | undefined, failed: boolean, name?: string, id?: string): void {
    const pending = this.#takePlan(name, id);
    if (name === ASK_USER && !failed && Array.isArray(result?.details?.questions)) {
      const fresh = (result.details.questions as Asked[]).map(cleanAsked);
      // Asked again, a question takes the place of its older self.
      this.asked = [...this.asked.filter(({ question }) => !fresh.some((each) => each.question === question)), ...fresh];
      this.entries.push({ kind: "asked", questions: fresh.map(({ question }) => question) });
      return;
    }
    const text = clean(textOf(result?.content));
    const undone = failed || /^Not [a-z]+:/.test(text);
    // Drop the unexecuted plan card when a dispatch call fails, refuses or waits for the user, so a retry does not show the same card twice.
    if ((undone || result?.details?.waits === true) && pending) {
      const at = this.entries.indexOf(pending);
      if (at >= 0) this.entries.splice(at, 1);
    }
    if (undone) this.entries.push({ kind: "line", text: firstLine(text), tone: "warning" });
  }

  /** Finds and removes the pending plan card that belongs to a finished tool call. */
  #takePlan(name?: string, id?: string): Extract<Entry, { kind: "plan" }> | undefined {
    if (!this.#plans.length) return undefined;
    const at =
      id !== undefined
        ? this.#plans.findIndex((each) => each.id === id)
        : name === undefined || BESIDE.has(name)
          ? this.#plans.findIndex((each) => each.id === undefined)
          : -1;
    return at >= 0 ? this.#plans.splice(at, 1)[0]!.entry : undefined;
  }

  /** Takes in what an extension asks or tells; `before` is the record of pi right before it. */
  #request(record: PiRecord, before: PiRecord | undefined): PiRecord | undefined {
    const { id, method } = record;
    const cancel = { type: "extension_ui_response", id, cancelled: true };
    if (method === "confirm" || method === "select") {
      const answer = (rest: PiRecord) => ({ type: "extension_ui_response", id, ...rest });
      const choices =
        method === "confirm"
          ? [
              { label: YES, reply: answer({ confirmed: true }) },
              { label: NO, reply: answer({ confirmed: false }) },
            ]
          : (record.options as string[]).map((value) => ({ label: clean(value), reply: answer({ value }) }));
      if (!choices.length) return cancel;
      // A choice has no text besides its title, so further lines of that are the message.
      const title = clean(record.title);
      const message = method === "confirm" ? clean(record.message) : title.slice(firstLine(title).length).trim();
      this.questions.push({ id, title: method === "confirm" ? title : firstLine(title), message, choices, ...declaredBy(before, record) });
    } else if (method === "notify") {
      this.#notice(clean(record.message), record.notifyType ?? "info");
    } else if (method === "setStatus") {
      // Plugins set lines of their own there, which must not take the place of ours.
      if ((record.statusKey ?? "commander") === "commander") this.status = clean(record.statusText);
      else if (record.statusKey === TAKEN_BACK) this.#takenBack(Number(record.statusText));
    } else if (method === "input" || method === "editor") {
      // The commander asks for text in the conversation, never in a dialog.
      return cancel;
    }
    return undefined;
  }
}

/** The text of the content of a message. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((part) => (part?.type === "text" ? [part.text] : [])).join("\n\n");
}

/**
 * Names the outcome of a report for the user. "rejected" beside a debugger would read as if its own work was.
 *
 * @param outcome - the outcome, as an agent wrote it
 * @returns the word
 */
// TEST:talk.test.ts[news], exchange.test.ts[rejected]
export function outcomeWord(outcome: unknown): string {
  return outcome === "rejected" ? "found problems" : clean(outcome);
}

/** Says what a piece of news means for the user. */
// TEST:talk.test.ts[news]
function senseOf({ question, late, state, outcome, finished }: PiRecord): Sense {
  if (finished) return "plain";
  // A debugger that found something did its work well; what it found has to be mended.
  if (question || late || outcome === "question" || outcome === "rejected" || state === "silent" || state === "unreported") return "attention";
  if (outcome === "failed" || state === "error" || state === "gone") return "bad";
  return outcome === "done" ? "good" : "plain";
}

/**
 * Says for the user what happened to an agent.
 *
 * @param facts - the details of a message of the extension
 * @returns the line, or nothing when the message concerns the commander alone
 */
// TEST:talk.test.ts[news]
function newsLine(facts: PiRecord | undefined): string | undefined {
  if (!facts?.task) return undefined;
  const who = `${clean(facts.role)} ${clean(facts.task)} (${clean(facts.title)})`;
  if (facts.question) return `${who} waits for the commander to allow a tool call.`;
  if (facts.late) return `${who} has been working for more than ${facts.late} minutes and still works.`;
  if (facts.finished) return `${who} was closed after its work was over.`;
  const states: Record<string, string> = {
    report: "handed in a report",
    silent: "stopped without a report",
    stopped: "was interrupted",
    error: "stopped because its model failed",
    user: "finished what you asked it",
    unreported: "stopped after you typed there; its instruction has no report yet",
    working: "is working",
    gone: "is gone: its pi was closed",
  };
  return `${who} ${states[facts.state] ?? clean(facts.state)}${facts.outcome ? `: ${outcomeWord(facts.outcome)}` : ""}.`;
}
