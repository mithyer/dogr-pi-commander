// The side of the window with the agents: a block for each one with the newest of what the commander and it said to each other, and
// everything of one agent. Nothing can be sent from here, because the commander has to know what its agents were told.

import {
  type Component,
  type Focusable,
  Key,
  Markdown,
  ScrollView,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { BAR, type Hue, SEAT_HUES, block, bold, ink, inverse } from "./colors.ts";
import { type Exchange, type Turn, latest } from "./exchange.ts";
import { clean } from "./talk.ts";
import { MARKDOWN, STATES, marked, named } from "./text.ts";

/** The least width of a block. With room for two there are two beside each other. */
const LEAST = 42;

/** The columns between two blocks. */
const GAP = 2;

/** How many lines of a text a block shows. */
const LINES = 2;

const grey = ink("grey");

/** The colors of a verdict. */
const VERDICTS: Record<NonNullable<Turn["verdict"]>, Hue> = { good: "green", bad: "red", attention: "yellow" };

/** What is said about an agent that came to rest without a report. */
const RESTS: Partial<Record<Exchange["agent"]["state"], string>> = {
  silent: "no report",
  stopped: "interrupted",
  error: "model failed",
  user: "with you",
  gone: "closed",
};

/**
 * Says in a word what an agent is doing.
 *
 * @param exchange - the agent and what was said
 * @returns the word and its color
 */
// TEST:agents.test.ts[state]
export function stateOf({ agent, turns }: Exchange): { word: string; hue: Hue } {
  if (agent.asks) return { word: "asks", hue: STATES.asks! };
  const report = turns.findLast((turn) => turn.kind === "report");
  if (agent.state === "report" && report?.verdict) return { word: report.word!, hue: VERDICTS[report.verdict] };
  // How the work of a closed agent ended says more than that it is closed.
  if (agent.state === "gone") return { word: report?.word ?? RESTS.gone!, hue: "grey" };
  return { word: RESTS[agent.state] ?? agent.state, hue: STATES[agent.state] ?? "grey" };
}

/**
 * Writes the name and the title of an agent at the left of a line, and its state at the right.
 *
 * @param exchange - the agent and what was said
 * @param width - the width of the line
 * @param style - draws the name and the title
 * @returns the line
 */
export function titleLine(exchange: Exchange, width: number, style = (text: string) => text): string {
  const { word, hue } = stateOf(exchange);
  const title = truncateToWidth(`${named(exchange.agent.task)} ${bold(clean(exchange.agent.title).replace(/\s+/g, " "))}`, Math.max(1, width - word.length - 2));
  const room = Math.max(1, width - visibleWidth(title) - word.length);
  return truncateToWidth(`${style(title)}${" ".repeat(room)}${ink(hue)(word)}`, width);
}

/** The mark of a turn: to the agent, from it, a question or something else. */
function markOf({ kind, verdict }: Turn, role: Exchange["agent"]["role"]): string {
  const hue = verdict ? VERDICTS[verdict] : undefined;
  if (kind === "order") return ink("violet")("→ ");
  if (kind === "report") return ink(SEAT_HUES[role])("← ");
  if (kind === "ask") return ink(hue ?? "yellow")("? ");
  return ink(hue ?? "grey")("· ");
}

/** Draws one turn in a few lines. */
function short(turn: Turn, role: Exchange["agent"]["role"], width: number): string[] {
  // Two lines of the text are drawn, so there is no need to wrap all of a long one.
  const text = turn.text.slice(0, width * (LINES + 1)).replace(/\s+/g, " ");
  const lines = marked(markOf(turn, role), turn.kind === "event" ? grey(text) : text, width);
  if (lines.length <= LINES) return lines;
  return [...lines.slice(0, LINES - 1), `${truncateToWidth(lines[LINES - 1]!, width - 1, "")}${grey("…")}`];
}

/** Gives a component the wheel of its own view. Otherwise the conversation would scroll on when this side is at its end. */
function wheel(view: ScrollView, event: TuiMouseEvent): TuiMouseEventResult | undefined {
  if (event.type !== "wheel") return undefined;
  view.scrollBy(event.wheelDelta ?? 0);
  return { handled: true, render: true };
}

/** Fills up lines with empty ones, so that the wheel is taken wherever the pointer is. */
const filled = (lines: string[], height: number) => [...lines, ...Array<string>(Math.max(0, height - lines.length)).fill("")];

/** The blocks of all agents. */
// TEST:agents.test.ts[blocks]
export class AgentBlocks implements Component, Focusable {
  /** Whether the keys belong to the blocks. */
  focused = false;
  /** Scrolls the blocks. */
  readonly view: ScrollView;
  /** Tells the height of the window. */
  readonly #height: () => number;
  /** Called with the task of the pressed block. */
  readonly #open: (task: string) => void;
  #exchanges: Exchange[] = [];
  /** The task of the block that Enter opens. */
  #chosen?: string;
  /** Where each block was drawn, in the order of the keys. */
  #places: { task: string; line: number; height: number; from: number; to: number }[] = [];
  /** What was drawn last and for what. The blocks are drawn with every key of the user, but seldom change. */
  #drawn?: { of: string; lines: string[] };

  /**
   * @param open - shows everything of one agent
   * @param height - tells the height of the window
   */
  constructor(open: (task: string) => void, height: () => number) {
    this.#open = open;
    this.#height = height;
    this.view = new ScrollView(this, { overscroll: "contain", scrollbar: "auto" });
  }

  /** Takes the agents, the most urgent first. */
  set exchanges(exchanges: Exchange[]) {
    this.#exchanges = exchanges;
    this.#drawn = undefined;
  }

  render(width: number): string[] {
    const of = JSON.stringify([width, this.focused, this.#chosen]);
    if (this.#drawn?.of !== of) this.#drawn = { of, lines: this.#draw(width) };
    return filled(this.#drawn.lines, this.#height());
  }

  invalidate(): void {
    this.#drawn = undefined;
  }

  #draw(width: number): string[] {
    // The scroll bar covers the last column.
    const inner = Math.max(1, width - 1);
    const live = this.#exchanges.filter(({ agent }) => agent.state !== "gone");
    const gone = this.#exchanges.filter(({ agent }) => agent.state === "gone");
    const order = [...live, ...gone].map(({ agent }) => agent.task);
    if (!order.includes(this.#chosen ?? "")) this.#chosen = order[0];
    /** The title of the chosen block stands out while the keys belong to this side. */
    const style = (task: string) => (this.focused && task === this.#chosen ? inverse : (text: string) => text);
    const columns = Math.max(1, Math.floor((inner + GAP) / (LEAST + GAP)));
    const size = Math.floor((inner - GAP * (columns - 1)) / columns);
    const lines: string[] = [];
    this.#places = [];
    for (let at = 0; at < live.length; at += columns) {
      const row = live.slice(at, at + columns).map((exchange) => {
        const room = Math.max(1, size - BAR);
        const { task, role } = exchange.agent;
        const turns = latest(exchange.turns).flatMap((turn) => short(turn, role, room));
        return { task, hue: stateOf(exchange).hue, lines: [titleLine(exchange, room, style(task)), ...turns] };
      });
      const height = Math.max(...row.map((each) => each.lines.length));
      if (lines.length) lines.push("");
      row.forEach(({ task }, i) => {
        const from = i * (size + GAP);
        this.#places.push({ task, line: lines.length, height, from, to: from + size });
      });
      const blocks = row.map((each) => block(each.hue, filled(each.lines, height), size));
      for (let y = 0; y < height; y++) lines.push(blocks.map((each) => each[y]).join(" ".repeat(GAP)));
    }
    if (gone.length) {
      if (lines.length) lines.push("");
      lines.push(grey("Closed"));
      for (const exchange of gone) {
        const { task } = exchange.agent;
        this.#places.push({ task, line: lines.length, height: 1, from: 0, to: inner });
        lines.push(titleLine(exchange, inner, style(task)));
      }
    }
    return lines;
  }

  handleInput(data: string): void {
    const at = this.#places.findIndex(({ task }) => task === this.#chosen);
    const count = this.#places.length;
    if (!count) return;
    if (matchesKey(data, Key.enter)) return this.#open(this.#chosen!);
    const back = matchesKey(data, Key.up) || matchesKey(data, Key.left);
    if (!back && !matchesKey(data, Key.down) && !matchesKey(data, Key.right) && !matchesKey(data, Key.tab)) return;
    const { task, line, height } = this.#places[(at + (back ? count - 1 : 1)) % count]!;
    this.#chosen = task;
    // The chosen block has to be seen.
    const { scrollTop, viewportHeight } = this.view;
    if (line < scrollTop) this.view.scrollTo(line);
    else if (line + height > scrollTop + viewportHeight) this.view.scrollTo(Math.min(line, line + height - viewportHeight));
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return wheel(this.view, event);
    const hit = this.#places.find(({ line, height, from, to }) => event.y >= line && event.y < line + height && event.x >= from && event.x < to);
    if (!hit) return undefined;
    this.#chosen = hit.task;
    this.#open(hit.task);
    return { handled: true, render: true };
  }
}

/** Everything that the commander and one agent said to each other. */
// TEST:agents.test.ts[whole]
export class AgentTurns implements Component, Focusable {
  /** Whether the keys belong to this text. */
  focused = false;
  /** Scrolls the text. It begins at the end and stays there while something is added, until the user scrolls up. */
  readonly view: ScrollView;
  /** Tells the height of the window. */
  readonly #height: () => number;
  #exchange: Exchange;
  #drawn?: { width: number; lines: string[] };

  /**
   * @param exchange - the agent and what was said
   * @param height - tells the height of the window
   */
  constructor(exchange: Exchange, height: () => number) {
    this.#exchange = exchange;
    this.#height = height;
    this.view = new ScrollView(this, { follow: "end", overscroll: "contain", scrollbar: "auto" });
  }

  /** The agent and what was said. */
  get exchange(): Exchange {
    return this.#exchange;
  }

  set exchange(exchange: Exchange) {
    this.#exchange = exchange;
    this.#drawn = undefined;
  }

  render(width: number): string[] {
    if (this.#drawn?.width !== width) this.#drawn = { width, lines: this.#draw(Math.max(1, width - 1)) };
    return filled(this.#drawn.lines, this.#height());
  }

  invalidate(): void {
    this.#drawn = undefined;
  }

  #draw(width: number): string[] {
    const { agent, turns } = this.#exchange;
    const { role, task } = agent;
    const lines = wrapTextWithAnsi(grey(clean(`${role} · ${agent.model} · ${agent.folder}`)), width);
    let before: Turn["kind"] | undefined;
    for (const turn of turns) {
      const { kind, text, facts = [], verdict, word } = turn;
      const small = kind === "ask" || kind === "event";
      // Questions and events stand close together, as the steps of the conversation do.
      if (!small || before === undefined || before === "order" || before === "report") lines.push("");
      const said = word ? ` ${ink(verdict ? VERDICTS[verdict] : "yellow")(word)}` : "";
      if (small) lines.push(...marked(markOf(turn, role), `${kind === "event" ? grey(text) : text}${said}`, width));
      else {
        const who = kind === "order" ? ink("violet")(`Commander to ${task}`) : ink(SEAT_HUES[role])(`${task} to the commander`);
        lines.push(truncateToWidth(`${bold(who)}${said}`, width));
        lines.push(...new Markdown(text, BAR, 0, MARKDOWN).render(width));
        lines.push(...facts.flatMap((fact) => marked(" ".repeat(BAR), grey(fact), width)));
      }
      before = kind;
    }
    return lines;
  }

  handleInput(data: string): void {
    if (matchesKey(data, Key.up)) this.view.scrollBy(-1);
    else if (matchesKey(data, Key.down)) this.view.scrollBy(1);
    else if (matchesKey(data, Key.space)) this.view.scrollBy(Math.max(1, this.view.viewportHeight - 2));
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    return wheel(this.view, event);
  }
}
