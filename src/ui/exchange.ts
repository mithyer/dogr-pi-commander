// What the commander and one agent said to each other, read from the files of the task. Nothing is written here and no terminal is touched.

import { type AgentFacts, factsOfTask } from "../crew.ts";
import { type Note, type Order, type Report, TaskFolder } from "../tasks.ts";
import { clean, outcomeWord } from "./talk.ts";

/** One thing that went from one to the other, or that happened between them. */
export interface Turn {
  /**
   * `order` went to the agent, `report` came back, `ask` is a tool call that waited for an answer, `event` is anything else that happened.
   */
  kind: "order" | "report" | "ask" | "event";
  /** The text, safe to draw. That of an instruction and of a report is Markdown. */
  text: string;
  /** What a report lists besides: its checks, commits and files. */
  facts?: string[];
  /** For a report whether the work is done, for a question whether the call may run. Nothing while a question is open. */
  verdict?: "good" | "bad" | "attention";
  /** A word about the verdict, such as "done" or "allowed by you". */
  word?: string;
}

/** An agent with everything that was said. */
export interface Exchange {
  /** The agent as it is now. */
  agent: AgentFacts;
  /** From the oldest to the newest. */
  turns: Turn[];
}

/** What happened when an agent came to rest without a report. */
const RESTS: Partial<Record<string, string>> = {
  silent: "Stopped without a report",
  stopped: "Was interrupted",
  error: "Its model failed",
  unreported: "Stopped after you typed, without a report",
};

/** Who answered a question, for the user. */
const ANSWERED: Record<Extract<Note, { kind: "answered" }>["by"], string> = {
  commander: "by the commander",
  user: "by you",
  nobody: "because nobody answered",
};

/** Makes a turn of a report. An agent wrote it, so none of its lists can be trusted to be one. */
function reported({ outcome, summary, question, checks, commits, files }: Report): Turn {
  const list = <T>(of: T[] | undefined): T[] => (Array.isArray(of) ? of : []);
  const facts = [
    ...list(checks).map((check) => `${check?.passed ? "Passed" : "Failed"}: ${clean(check?.command)}`),
    ...(list(commits).length ? [`Commits: ${list(commits).map(clean).join(", ")}`] : []),
    ...(list(files).length ? [`Files: ${list(files).map(clean).join(", ")}`] : []),
  ];
  return {
    kind: "report",
    // A question comes first: it is what somebody has to answer.
    text: [question, summary].map(clean).filter(Boolean).join("\n\n"),
    ...(facts.length ? { facts } : {}),
    verdict: outcome === "done" ? "good" : outcome === "failed" ? "bad" : "attention",
    word: outcomeWord(outcome),
  };
}

/**
 * Puts what was said into its order.
 *
 * @param notes - the notes of the agent
 * @param orders - the orders of the commander
 * @returns the turns; an instruction that was not taken yet is the last one
 */
// TEST:exchange.test.ts[turns]
export function turnsOf(notes: Note[], orders: Order[]): Turn[] {
  const turns: Turn[] = [];
  /** The questions by their number, so that an answer finds its own. */
  const asked = new Map<number, Turn>();
  const given = (order: Order | undefined, word?: string) => {
    if (order?.kind === "instruction") turns.push({ kind: "order", text: clean(order.text), ...(word ? { word } : {}) });
    else if (order?.kind === "stop") turns.push({ kind: "event", text: "The commander interrupted it" });
  };
  let taken = 0;
  for (const note of notes) {
    switch (note.kind) {
      case "took":
        given(orders[note.order]);
        taken = Math.max(taken, note.order + 1);
        break;
      case "reopened":
        // What it had not taken when it was closed is void.
        for (const order of orders.slice(taken, note.orders)) if (order.kind === "instruction") given(order, "never taken");
        taken = Math.max(taken, note.orders);
        for (const turn of asked.values()) turn.word = "not answered";
        asked.clear();
        turns.push({ kind: "event", text: "Opened again" });
        break;
      case "report":
        turns.push(reported(note.report));
        break;
      case "ask": {
        const { id, tool, what } = note.question;
        const turn: Turn = { kind: "ask", text: `${clean(tool)}: ${clean(what)}`, word: "waits for the commander" };
        turns.push(turn);
        asked.set(id, turn);
        break;
      }
      case "answered": {
        // Number 0 is a question that the user got in the agent's own pane; it was no exchange with the commander.
        const turn = asked.get(note.id);
        if (!turn) break;
        turn.verdict = note.allow ? "good" : "bad";
        turn.word = `${note.allow ? "allowed" : "refused"} ${ANSWERED[note.by]}`;
        asked.delete(note.id);
        break;
      }
      case "model":
        // Other models of the user can begin with the one that is in use.
        if (note.model === note.after) break;
        turns.push({ kind: "event", text: `Went from ${clean(note.after)} to ${clean(note.model)}${note.chosen ? ", as you set it" : ""}` });
        break;
      case "after": {
        const [added, removed] = note.lines ?? [0, 0];
        if (!note.files) turns.push({ kind: "event", text: "May have changed files; git could not tell" });
        else if (note.files.length) {
          const count = `${note.files.length} file${note.files.length === 1 ? "" : "s"}`;
          turns.push({ kind: "event", text: `Changed ${count}, +${added} -${removed}: ${note.files.map(clean).join(", ")}` });
        }
        break;
      }
      case "rest": {
        // A question that was open when the agent came to rest is never answered.
        for (const turn of asked.values()) turn.word = "not answered";
        asked.clear();
        const text = RESTS[note.why];
        if (text) turns.push({ kind: "event", text: note.error ? `${text}: ${clean(note.error)}` : text, verdict: "bad" });
        break;
      }
    }
  }
  for (const order of orders.slice(taken)) given(order, "not taken yet");
  return turns;
}

/**
 * Picks what a small block shows: the last instruction and the newest of what followed. Answered questions are only counted, because
 * an agent can ask dozens of times.
 *
 * @param turns - everything that was said
 * @returns at most four turns, from the oldest to the newest
 */
// TEST:exchange.test.ts[latest]
export function latest(turns: Turn[]): Turn[] {
  const from = turns.findLastIndex((turn) => turn.kind === "order");
  const round = turns.slice(from + 1);
  const answered = round.filter((turn) => turn.kind === "ask" && turn.verdict);
  const refused = answered.filter((turn) => turn.verdict === "bad").length;
  const count = `Asked about ${answered.length} tool call${answered.length === 1 ? "" : "s"}${refused ? `, ${refused} refused` : ""}`;
  return [
    ...turns.slice(Math.max(0, from), from + 1),
    ...(answered.length ? [{ kind: "event", text: count } as const] : []),
    ...round.filter((turn) => !answered.includes(turn)).slice(-2),
  ];
}

/** How urgent an agent is for the user: one that asks, then those at work, then those that rest, then those that are gone. */
const rank = ({ asks, state }: AgentFacts) => (asks ? 0 : state === "working" ? 1 : state === "gone" ? 3 : 2);

/** Reads the agents of a space with everything that was said, again and again. */
// TEST:exchange.test.ts[reader]
export class ExchangeReader {
  /** The folder with the tasks of the space, see `tasksPlace`. */
  readonly #place: string;
  /** The agents that the commander knows to be gone, by the folder of their task. Nothing is said there unless they are opened again. */
  readonly #over = new Map<string, Exchange>();
  /** What was read last. */
  #last = "[]";

  /** @param place - the folder with the tasks of the space, see `tasksPlace` */
  constructor(place: string) {
    this.#place = place;
  }

  /**
   * Reads the agents.
   *
   * @returns the most urgent first and the newest first among equals, or nothing when all is as it was. An agent whose files cannot be
   *   read is left out: the commander itself says what is wrong.
   */
  read(): Exchange[] | undefined {
    const found = TaskFolder.all(this.#place).flatMap((folder): Exchange[] => {
      try {
        const known = this.#over.get(folder.path);
        if (known && folder.seen().gone) return [known];
        this.#over.delete(folder.path);
        const exchange = { agent: factsOfTask(folder), turns: turnsOf(folder.notes(), folder.orders()) };
        if (folder.seen().gone) this.#over.set(folder.path, exchange);
        return [exchange];
      } catch {
        return [];
      }
    });
    // The folders come with the oldest first, and sorting keeps the order of equals.
    found.reverse().sort((a, b) => rank(a.agent) - rank(b.agent));
    const now = JSON.stringify(found);
    if (now === this.#last) return undefined;
    this.#last = now;
    return found;
  }
}
