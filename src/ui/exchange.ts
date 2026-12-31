// What the commander and one agent said to each other, read from the files of the task. Nothing is written here and no terminal is touched.

import { type AgentFacts, factsOfTask } from "../crew.ts";
import { type Said, repairOf, saidBy } from "../recheck.ts";
import { type Note, type Order, type Report, TaskFolder } from "../tasks.ts";
import { goalsIn } from "../threads.ts";
import { clean, oneLine, outcomeWord } from "./talk.ts";

/** One thing that went from one to the other, or that happened between them. */
export interface Turn {
  /**
   * `order` went to the agent, `report` came back, `ask` is a tool call that waited for an answer or would have, `event` is anything else that happened.
   */
  kind: "order" | "report" | "ask" | "event";
  /** The text, safe to draw. That of an instruction and of a report is Markdown. */
  text: string;
  /** What an instruction or a report comes to, in one sentence for the user. */
  gist?: string;
  /** What can be counted of a report or of a change of files, in a few words each, such as "2 commits". */
  counts?: string[];
  /** When it happened, in milliseconds. For an instruction it is when the agent took it. */
  at?: number;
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
  /** The goal of the thread it works for; missing without a thread and when the goal is not known any more. */
  goal?: string;
  /** For a debugger whose finding was repaired and that did not look again: whether nobody did, or another debugger passed it. */
  repair?: "waiting" | "passed";
}

/** An agent as it was read, with its reports for those who check it or are checked by it. */
interface Known {
  /** The agent and what was said. */
  exchange: Exchange;
  /** The same as JSON, to tell whether something changed. That of an agent that is gone is made only once. */
  text: string;
  /** Its reports. */
  said: Said[];
}

/** What an agent looked like at the last look, to tell whether something changed. */
interface Shown extends Pick<Exchange, "goal" | "repair"> {
  /** The agent and what was said, as JSON. */
  text: string;
}

/** What happened when an agent came to rest without a report. */
const RESTS: Partial<Record<string, string>> = {
  silent: "Stopped without a report",
  stopped: "Was interrupted",
  error: "Its model failed",
  unreported: "Stopped after you typed, without a report",
};

/** What is said when a closed agent is there again. */
const REOPENED = "Opened again";

/** The word about a question that nobody answered yet. */
const WAITS = "waits for the commander";

/** The word about a call that ran without a question, because the user switched that on. */
const PASSED = "ran without asking, as you set it";

/** Who answered a question, for the user. */
const ANSWERED: Record<Extract<Note, { kind: "answered" }>["by"], string> = {
  commander: "by the commander",
  user: "by you",
  nobody: "because nobody answered",
};

/** Writes a number with its word, such as "1 file" or "3 files". */
const count = (number: number, word: string) => `${number} ${word}${number === 1 ? "" : "s"}`;

/** Gives the sentence for the user as a part of a turn. A model wrote it, so it may be missing or hold more than a line. */
const gistOf = (gist: unknown): { gist?: string } => {
  const line = oneLine(gist);
  return line ? { gist: line } : {};
};

/** Makes a turn of a report. An agent wrote it, so none of its lists can be trusted to be one. */
function reported({ outcome, summary, gist, question, checks, commits, files }: Report, at: number): Turn {
  const list = <T>(of: T[] | undefined): T[] => (Array.isArray(of) ? of : []);
  const [ran, passed] = [list(checks).length, list(checks).filter((check) => check?.passed).length];
  const counts = [
    ...(list(commits).length ? [count(list(commits).length, "commit")] : []),
    // Not how many failed: a debugger breaks the program on purpose to see a test fail, and that is no bad sign.
    ...(ran ? [`${passed < ran ? `${passed} of ` : ""}${count(ran, "check")} passed`] : []),
  ];
  const facts = [
    ...list(checks).map((check) => `${check?.passed ? "Passed" : "Failed"}: ${clean(check?.command)}`),
    ...(list(commits).length ? [`Commits: ${list(commits).map(clean).join(", ")}`] : []),
    ...(list(files).length ? [`Files: ${list(files).map(clean).join(", ")}`] : []),
  ];
  return {
    kind: "report",
    // A question comes first: it is what somebody has to answer.
    text: [question, summary].map(clean).filter(Boolean).join("\n\n"),
    ...gistOf(gist),
    ...(facts.length ? { facts } : {}),
    ...(counts.length ? { counts } : {}),
    at,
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
  const given = (order: Order | undefined, how: { word: string } | { at: number }) => {
    if (order?.kind === "instruction") turns.push({ kind: "order", text: clean(order.text), ...gistOf(order.gist), ...how });
    else if (order?.kind === "stop") turns.push({ kind: "event", text: "The commander interrupted it" });
  };
  let taken = 0;
  for (const note of notes) {
    switch (note.kind) {
      case "took":
        given(orders[note.order], { at: note.at });
        taken = Math.max(taken, note.order + 1);
        break;
      case "reopened":
        // What it had not taken when it was closed is void.
        for (const order of orders.slice(taken, note.orders)) if (order.kind === "instruction") given(order, { word: "never taken" });
        taken = Math.max(taken, note.orders);
        for (const turn of asked.values()) turn.word = "not answered";
        asked.clear();
        turns.push({ kind: "event", text: REOPENED });
        break;
      case "report":
        turns.push(reported(note.report, note.at));
        break;
      case "ask": {
        const { id, tool, what } = note.question;
        const turn: Turn = { kind: "ask", text: `${clean(tool)}: ${clean(what)}`, word: WAITS };
        turns.push(turn);
        asked.set(id, turn);
        break;
      }
      case "passed":
        turns.push({ kind: "ask", text: `${clean(note.tool)}: ${clean(note.what)}`, at: note.at, verdict: "attention", word: PASSED });
        break;
      case "answered": {
        // Number 0 is a question that the user got in the agent's own pane; it was no exchange with the commander.
        const turn = asked.get(note.id);
        if (!turn) break;
        turn.verdict = note.allow ? "good" : "bad";
        turn.word = `${note.allow ? "allowed" : "refused"}${note.further ? " until its next instruction" : ""} ${ANSWERED[note.by]}`;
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
          const [files, lines] = [count(note.files.length, "file"), `+${added} -${removed}`];
          turns.push({ kind: "event", text: `Changed ${files}, ${lines}: ${note.files.map(clean).join(", ")}`, counts: [`${files} ${lines}`] });
        }
        break;
      }
      case "rest": {
        // A question that was open when the agent came to rest is never answered.
        for (const turn of asked.values()) turn.word = "not answered";
        asked.clear();
        const text = RESTS[note.why];
        const at = note.at === undefined ? {} : { at: note.at };
        if (text) turns.push({ kind: "event", text: note.error ? `${text}: ${clean(note.error)}` : text, verdict: "bad", ...at });
        break;
      }
    }
  }
  for (const order of orders.slice(taken)) given(order, { word: "not taken yet" });
  return turns;
}

/** What a small block shows of an agent. */
export interface Glance {
  /** The last round, from the oldest to the newest: what the agent was asked and what it answered. */
  round: Turn[];
  /** The same of the rounds before. */
  earlier: Turn[];
  /** When the last round began, in milliseconds; missing when it did not or when that is not known. */
  began?: number;
  /** When it ended; missing while the agent works on it. */
  ended?: number;
  /** What came of the round, in a few words each. */
  counts: string[];
}

/** Tells whether a turn ends the work on an instruction: a report, or that the agent came to rest without one. */
const ends = ({ kind, verdict }: Turn) => kind === "report" || (kind === "event" && verdict !== undefined);

/**
 * Picks what a small block shows. A question about a tool call is left out once it is answered, because an agent can ask dozens of times.
 *
 * @param turns - everything that was said
 * @returns the last round and those before it
 */
// TEST:exchange.test.ts[glance]
export function glance(turns: Turn[]): Glance {
  // The commander can add something while the agent works, so a round may have several instructions. The first one begins it.
  const last = turns.findLastIndex(({ kind }) => kind === "order");
  // What a closed agent did not finish belongs to the rounds before, or its time would be counted, too.
  const before = turns.slice(0, Math.max(0, last)).findLastIndex((turn) => ends(turn) || turn.text === REOPENED);
  // The files that changed are noted after the report, so a round begins with its instruction and not right behind the last report.
  const from = Math.max(0, turns.findIndex(({ kind }, at) => at > before && kind === "order"));
  const round = turns.slice(from);
  const began = round[0]?.kind === "order" ? round[0].at : undefined;
  const end = round.findLast(ends);
  /** Leaves out that a model failed or that the agent was interrupted when it went on afterwards. */
  const said = (some: Turn[]) =>
    some.filter((turn) => turn.kind === "order" || turn.kind === "report" || turn === end || (turn.kind === "ask" && turn.word === WAITS));
  // The lines that changed are noted after the report but come first: they are what was done.
  const changed = round.findLast(({ kind, counts }) => kind === "event" && counts);
  return {
    ...{ round: said(round), earlier: said(turns.slice(0, from)) },
    ...(began === undefined ? {} : { began }),
    ...(end?.at === undefined ? {} : { ended: end.at }),
    counts: [...(changed?.counts ?? []), ...(end?.counts ?? [])],
  };
}

/** How urgent an agent is for the user: one that asks, then those at work, then those that rest, then those that are gone. */
const rank = ({ asks, state }: AgentFacts) => (asks ? 0 : state === "working" ? 1 : state === "gone" ? 3 : 2);

/** Reads the agents of a space with everything that was said, again and again. */
// TEST:exchange.test.ts[reader]
export class ExchangeReader {
  /** The folder with the tasks of the space, see `tasksPlace`. */
  readonly #place: string;
  /** The agents that the commander knows to be gone, by the folder of their task. Nothing is said there unless they are opened again. */
  readonly #over = new Map<string, Known>();
  /** What was read last, in its order. */
  #last: Shown[] = [];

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
    const found = TaskFolder.all(this.#place).flatMap((folder): Known[] => {
      try {
        const known = this.#over.get(folder.path);
        if (known && folder.seen().gone) return [known];
        this.#over.delete(folder.path);
        const [agent, notes, orders] = [factsOfTask(folder), folder.notes(), folder.orders()];
        const exchange = { agent, turns: turnsOf(notes, orders) };
        const read = { exchange, text: JSON.stringify(exchange), said: saidBy(agent.task, notes, orders) };
        if (folder.seen().gone) this.#over.set(folder.path, read);
        return [read];
      } catch {
        return [];
      }
    });
    // The folders come with the oldest first, and sorting keeps the order of equals.
    found.reverse().sort((a, b) => rank(a.exchange.agent) - rank(b.exchange.agent));
    // A goal can change while nothing is said, also that of an agent that is gone.
    const goals = goalsIn(this.#place);
    const now = found.map(({ exchange, text, said }): Shown => {
      const { task, thread, role, checks, reviewer } = exchange.agent;
      const goal = goals.get(thread ?? "");
      // What a reviewer found is about a check of another debugger, which plain code holds until it is passed.
      const author = role === "debugger" && checks && !reviewer ? found.find((each) => each.exchange.agent.task === checks) : undefined;
      const others = author ? found.filter(({ exchange: { agent } }) => agent.role === "debugger" && agent.checks === checks && agent.task !== task) : [];
      const repair = author && repairOf(said, author.said, others.flatMap((each) => each.said));
      return { text, ...(goal ? { goal } : {}), ...(repair ? { repair } : {}) };
    });
    const same = ({ text, goal, repair }: Shown, at: number) => {
      const last = this.#last[at];
      return last?.text === text && last.goal === goal && last.repair === repair;
    };
    if (now.length === this.#last.length && now.every(same)) return undefined;
    this.#last = now;
    return found.map(({ exchange }, at) => {
      const { text: _, ...more } = now[at]!;
      return { ...exchange, ...more };
    });
  }
}
