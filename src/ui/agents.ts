// The side of the window with the agents: a card for each one with the newest of what the commander and it said to each other, and a
// floating window with everything of one agent. Nothing can be sent from here, because the commander has to know what its agents were told.

import {
  type Component,
  type Focusable,
  Key,
  ScrollView,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  matchesKey,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { bright } from "./beat.ts";
import { BAR, type Hue, SEAT_HUES, bold, ink, inverse, pale } from "./colors.ts";
import { type Exchange, type Glance, type Turn, glance } from "./exchange.ts";
import { CROSS, FRAME, frame, onCross, pill, thumbStyle } from "./frame.ts";
import { Scroll } from "./scroll.ts";
import { clean } from "./talk.ts";
import { STATES, markdown, marked, named, wrapped } from "./text.ts";

/** The least width of a card. With room for two there are two beside each other. */
const LEAST = 42;

/** The columns between two cards. */
const GAP = 1;

/** How many lines of text the floating window has room for at least, where the terminal is high enough. */
const LOWEST = 12;

/** How many lines a card has inside of its frame, where the window is high enough, and how many at least. */
const [CARD, LOW_CARD] = [14, 7];

/** How many lines of a text a card shows: of the last round, and of those before. */
const [LINES, EARLIER_LINES] = [4, 2];

const grey = ink("grey");

/** The colors of a verdict. */
const VERDICTS: Record<NonNullable<Turn["verdict"]>, Hue> = { good: "green", bad: "red", attention: "yellow" };

/** What is said about an agent that came to rest without a report. */
const RESTS: Partial<Record<Exchange["agent"]["state"], string>> = {
  silent: "no report",
  stopped: "interrupted",
  error: "model failed",
  user: "with you",
  unreported: "no report",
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

/** Tells whether an agent is at work now. One that waits for an answer is not. */
const works = ({ agent }: Exchange): boolean => agent.state === "working" && !agent.asks;

/** Writes the state of an agent on a small block. That of an agent at work blinks slowly: every other second its word is a little pale. */
// TEST:agents.test.ts[blink]
function badge(exchange: Exchange): string {
  const { word, hue } = stateOf(exchange);
  return pill(hue, word, works(exchange) && !bright() ? pale : ink);
}

/**
 * Writes the name of an agent's work in one line.
 *
 * @param agent - the agent
 * @param threads - whether its thread stands in front, because the agents shown work for several
 * @returns the text
 */
// TEST:agents.test.ts[threads]
const workOf = ({ title, thread }: Exchange["agent"], threads: boolean): string =>
  `${threads && thread ? grey(`${clean(thread)} · `) : ""}${bold(clean(title).replace(/\s+/g, " "))}`;

/**
 * Writes the name and the title of an agent at the left of a line, and its state at the right.
 *
 * @param exchange - the agent and what was said
 * @param width - the width of the line
 * @param style - draws the name and the title
 * @param threads - whether its thread is named, too
 * @returns the line
 */
export function titleLine(exchange: Exchange, width: number, style = (text: string) => text, threads = false): string {
  const { word, hue } = stateOf(exchange);
  const title = truncateToWidth(`${named(exchange.agent.task)} ${workOf(exchange.agent, threads)}`, Math.max(1, width - word.length - 2));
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

/**
 * Draws one turn of an agent in a few lines.
 *
 * @param turn - the turn
 * @param agent - the agent
 * @param width - the columns there are
 * @param most - the most lines
 * @param style - draws the text
 * @returns the lines; the last one ends with a mark when there was more
 */
function short(turn: Turn, { role, folder }: Exchange["agent"], width: number, most: number, style = (text: string) => text): string[] {
  // Only a few lines of the text are drawn, so there is no need to wrap all of a long one.
  const start = (turn.gist ?? turn.text).slice(0, width * (most + 1));
  // There is no room to draw Markdown, and its marks only disturb. In a command they mean something else.
  const words = turn.kind === "order" || turn.kind === "report" ? start.replace(/\*\*|`|^#+ /gm, "") : start;
  const lines = marked(markOf(turn, role), style(words.replace(/\s+/g, " ")), width, folder);
  if (lines.length <= most) return lines;
  return [...lines.slice(0, most - 1), `${truncateToWidth(lines[most - 1]!, width - 1, "")}${grey("…")}`];
}

/** Gives a component the wheel of its own view. Otherwise the conversation would scroll on when this side is at its end. */
function wheel(view: ScrollView, event: TuiMouseEvent): TuiMouseEventResult | undefined {
  if (event.type !== "wheel") return undefined;
  view.scrollBy(event.wheelDelta ?? 0);
  return { handled: true, render: true };
}

/** Fills up lines with empty ones, so that the wheel is taken wherever the pointer is. */
const filled = (lines: string[], height: number) => [...lines, ...Array<string>(Math.max(0, height - lines.length)).fill("")];

/** Writes how long something took, such as "12 min". */
function lasted(time: number): string {
  const minutes = Math.floor(Math.max(0, time) / 60_000);
  if (minutes < 60) return minutes ? `${minutes} min` : "under 1 min";
  return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
}

/** Writes when something happened: the time, and the day in front of it when that was not today. */
function clockOf(time: number): string {
  const [then, now] = [new Date(time), new Date()];
  const clock = [then.getHours(), then.getMinutes()].map((part) => String(part).padStart(2, "0")).join(":");
  return then.toDateString() === now.toDateString() ? clock : `${then.toDateString().slice(4, 10)} ${clock}`;
}

/** Writes how long the last round takes, or when it ended and how long it took, with what came of it. No part is cut into two lines. */
function outcomeLines({ began, ended, counts }: Glance, atWork: boolean, width: number): string[] {
  const took = began === undefined ? undefined : lasted((ended ?? Date.now()) - began);
  const times = ended !== undefined ? [clockOf(ended), ...(took ? [`took ${took}`] : [])] : atWork && took ? [`for ${took}`] : [];
  const lines: string[] = [];
  for (const part of [...times, ...counts]) {
    const longer = `${lines.at(-1)} · ${part}`;
    if (lines.length && visibleWidth(longer) <= width) lines[lines.length - 1] = longer;
    else lines.push(part);
  }
  return lines.map((line) => grey(truncateToWidth(line, width, "…")));
}

/**
 * Draws what stands on the card of an agent, inside of its frame: the name of its work, how long and what came of it, and then what was
 * said, the newest at the bottom. What is newest gets its lines first, so the oldest is left out when there is no room.
 *
 * @param exchange - the agent and what was said
 * @param width - the columns there are
 * @param height - the most lines
 * @param threads - whether its thread is named, too
 * @returns the lines
 */
// TEST:agents.test.ts[card, threads]
function face({ agent, turns }: Exchange, width: number, height: number, threads: boolean): string[] {
  const seen = glance(turns);
  const lines = [
    truncateToWidth(workOf(agent, threads), width, "…"),
    ...outcomeLines(seen, agent.state === "working", width),
  ];
  if (seen.round.length && height - lines.length >= 2) lines.push("");
  const said: string[] = [];
  const left = () => height - lines.length - said.length;
  /** Puts turns above those that are there, from the newest to the oldest, as long as there is room. */
  const put = (some: Turn[], most: number, style?: (text: string) => string) => {
    if (some.length && said.length && left() >= 2) said.unshift("");
    for (const turn of some.toReversed()) {
      const room = Math.min(most, left());
      if (room > 0) said.unshift(...short(turn, agent, width, room, style));
    }
  };
  put(seen.round, LINES);
  put(seen.earlier, EARLIER_LINES, grey);
  return [...lines, ...said].slice(0, height);
}

/** The cards of all agents. */
// TEST:agents.test.ts[cards]
export class AgentCards implements Component, Focusable {
  /** Whether the keys belong to the cards. */
  focused = false;
  /** Scrolls the cards. */
  readonly view: ScrollView;
  /** Tells the height of the window. */
  readonly #height: () => number;
  /** Called with the task of the pressed card. */
  readonly #open: (task: string) => void;
  #exchanges: Exchange[] = [];
  /** The task of the card that Enter opens. */
  #chosen?: string;
  /** Where each card was drawn, in the order of the keys. */
  #places: { task: string; line: number; height: number; from: number; to: number }[] = [];
  /** What was drawn last and for what. The cards are drawn with every key of the user, but seldom change. */
  #drawn?: { of: string; lines: string[] };

  /**
   * @param open - shows everything of one agent
   * @param height - tells the height of the window
   */
  constructor(open: (task: string) => void, height: () => number) {
    this.#open = open;
    this.#height = height;
    this.view = new ScrollView(this, { overscroll: "contain", scrollbar: "auto", scrollbarThumbStyle: thumbStyle });
  }

  /** Takes the agents, the most urgent first. */
  set exchanges(exchanges: Exchange[]) {
    this.#exchanges = exchanges;
    this.#drawn = undefined;
  }

  render(width: number): string[] {
    // Only an agent at work changes with the time: its state blinks, and its minutes are counted.
    const beat = this.#exchanges.some(works) && bright();
    const minute = this.#exchanges.some(({ agent }) => agent.state === "working") && Math.floor(Date.now() / 60_000);
    const height = Math.max(LOW_CARD, Math.min(CARD, this.#height() - 4));
    const of = JSON.stringify([width, height, this.focused, this.#chosen, beat, minute]);
    if (this.#drawn?.of !== of) this.#drawn = { of, lines: this.#draw(width, height) };
    return filled(this.#drawn.lines, this.#height());
  }

  invalidate(): void {
    this.#drawn = undefined;
  }

  /** The tasks as they are shown: those at work and at rest, then the closed ones. */
  get order(): string[] {
    const gone = (exchange: Exchange) => exchange.agent.state === "gone";
    return [...this.#exchanges.filter((each) => !gone(each)), ...this.#exchanges.filter(gone)].map(({ agent }) => agent.task);
  }

  /** Makes another card the one that Enter opens. */
  choose(task: string): void {
    this.#chosen = task;
  }

  /** Draws all cards, each with this many lines inside of its frame: of one height, they do not jump when something is said. */
  #draw(width: number, height: number): string[] {
    // The scroll bar covers the last column.
    const inner = Math.max(1, width - 1);
    const live = this.#exchanges.filter(({ agent }) => agent.state !== "gone");
    const gone = this.#exchanges.filter(({ agent }) => agent.state === "gone");
    const { order } = this;
    /** With one thread there is nothing to tell apart, and the room is better used by the title. */
    const threads = new Set(this.#exchanges.flatMap(({ agent }) => agent.thread ?? [])).size > 1;
    if (!order.includes(this.#chosen ?? "")) this.#chosen = order[0];
    /** The chosen one stands out while the keys belong to this side. */
    const stands = (task: string) => this.focused && task === this.#chosen;
    const columns = Math.max(1, Math.floor((inner + GAP) / (LEAST + GAP)));
    const size = Math.floor((inner - GAP * (columns - 1)) / columns);
    const lines: string[] = [];
    this.#places = [];
    for (let at = 0; at < live.length; at += columns) {
      const row = live.slice(at, at + columns);
      if (lines.length) lines.push("");
      const cards = row.map((exchange) => {
        const { task, role, model } = exchange.agent;
        const { hue } = stateOf(exchange);
        const title = `${named(task)} ${grey(`${role} · ${clean(model.slice(model.indexOf("/") + 1))}`)}`;
        const parts = { title, end: badge(exchange), heavy: stands(task) };
        return frame(hue, filled(face(exchange, Math.max(1, size - FRAME), height, threads), height), size, parts);
      });
      row.forEach(({ agent: { task } }, i) => {
        const from = i * (size + GAP);
        this.#places.push({ task, line: lines.length, height: cards[i]!.length, from, to: from + size });
      });
      for (let y = 0; y < cards[0]!.length; y++) lines.push(cards.map((card) => card[y]).join(" ".repeat(GAP)));
    }
    if (gone.length) {
      if (lines.length) lines.push("");
      // Their text begins where that of the cards does.
      const margin = " ".repeat(FRAME / 2);
      lines.push(margin + grey("Closed"));
      for (const exchange of gone) {
        const { task } = exchange.agent;
        this.#places.push({ task, line: lines.length, height: 1, from: 0, to: inner });
        lines.push(margin + titleLine(exchange, Math.max(1, inner - FRAME), stands(task) ? inverse : undefined, threads));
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
    // The chosen card has to be seen.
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

/** What the floating window asks for. */
export interface AgentWindowActions {
  /** Closes it. */
  close(): void;
  /** Shows the next agent, or the one before with -1. */
  step(by: 1 | -1): void;
}

/**
 * A floating window with everything that the commander and one agent said to each other.
 */
// TEST:agents.test.ts[window]
export class AgentWindow implements Component, Focusable {
  /** Whether the keys belong to this window. */
  focused = false;
  /** Which of how many agents this is, such as "2 of 5". */
  place = "";
  /** Tells how many lines it may have, with its frame. */
  readonly #height: () => number;
  readonly #actions: AgentWindowActions;
  #exchange: Exchange;
  /** A text is read from its end, where the newest stands. */
  readonly #scroll = new Scroll();
  #drawn?: { width: number; lines: string[] };

  /**
   * @param exchange - the agent and what was said
   * @param height - tells how many lines the window may have
   * @param actions - what it asks for
   */
  constructor(exchange: Exchange, height: () => number, actions: AgentWindowActions) {
    this.#exchange = exchange;
    this.#height = height;
    this.#actions = actions;
  }

  /** The agent and what was said. */
  get exchange(): Exchange {
    return this.#exchange;
  }

  set exchange(exchange: Exchange) {
    // Another agent is read from its end, as the first one was.
    if (exchange.agent.task !== this.#exchange.agent.task) this.#scroll.follow();
    this.#exchange = exchange;
    this.#drawn = undefined;
  }

  render(width: number): string[] {
    const inner = Math.max(1, width - FRAME);
    if (this.#drawn?.width !== inner) this.#drawn = { width: inner, lines: this.#draw(inner) };
    const { lines } = this.#drawn;
    // It is as high as its text, but not so low that it jumps from one agent to the next.
    const room = Math.max(1, Math.min(this.#height() - 2, Math.max(LOWEST, lines.length)));
    const top = this.#scroll.lay(lines.length, room);
    const { agent } = this.#exchange;
    const { hue } = stateOf(this.#exchange);
    return frame(hue, filled(lines.slice(top, top + room), room), width, {
      title: `${named(agent.task)} ${bold(clean(agent.title).replace(/\s+/g, " "))}`,
      end: `${badge(this.#exchange)} ${CROSS}`,
      foot: grey("Esc closes · ↑↓ scroll · ←→ other agents"),
      footEnd: grey(this.place),
      thumb: (line) => this.#scroll.thumb(line),
    });
  }

  invalidate(): void {
    this.#drawn = undefined;
  }

  #draw(width: number): string[] {
    const { agent, turns } = this.#exchange;
    const { role, task } = agent;
    const lines = wrapped(grey(clean(`${role} · ${agent.model} · ${agent.folder}`)), width);
    let before: Turn["kind"] | undefined;
    for (const turn of turns) {
      const { kind, text, facts = [], verdict, word } = turn;
      const small = kind === "ask" || kind === "event";
      // Questions and events stand close together, as the steps of the conversation do.
      if (!small || before === undefined || before === "order" || before === "report") lines.push("");
      const said = word ? ` ${ink(verdict ? VERDICTS[verdict] : "yellow")(word)}` : "";
      if (small) lines.push(...marked(markOf(turn, role), `${kind === "event" ? grey(text) : text}${said}`, width, agent.folder));
      else {
        const who = kind === "order" ? ink("violet")(`Commander to ${task}`) : ink(SEAT_HUES[role])(`${task} to the commander`);
        lines.push(truncateToWidth(`${bold(who)}${said}`, width));
        // The sentence for the user stands in front of the whole text, which is mostly in another language.
        if (turn.gist) lines.push(...marked(" ".repeat(BAR), bold(turn.gist), width, agent.folder), "");
        lines.push(...markdown(text, BAR, width, agent.folder));
        lines.push(...facts.flatMap((fact) => marked(" ".repeat(BAR), grey(fact), width, agent.folder)));
      }
      before = kind;
    }
    return lines;
  }

  handleInput(data: string): void {
    if (this.#scroll.key(data)) return;
    if (matchesKey(data, Key.left)) this.#actions.step(-1);
    else if (matchesKey(data, Key.right) || matchesKey(data, Key.tab)) this.#actions.step(1);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (onCross(event)) {
      this.#actions.close();
      return { handled: true };
    }
    return this.#scroll.mouse(event, 1);
  }
}
