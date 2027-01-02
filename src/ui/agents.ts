// The side of the window with the agents: a card for each one with the newest of what the commander and it said to each other, and a
// floating window with everything of one agent. Nothing can be said to an agent from here, because the commander has to know what its agents
// were told. Only a closed one can be brought back.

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
import { Buttons } from "./buttons.ts";
import { type Exchange, type Glance, type Turn, glance } from "./exchange.ts";
import { CROSS, FRAME, frame, middleRoom, onCross, pill, thumbStyle } from "./frame.ts";
import { Scroll } from "./scroll.ts";
import { clean, oneLine } from "./talk.ts";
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

/** What stands in place of the cards when there is no agent. */
const NONE = "There are no agents. Each one that the commander starts gets a card here.";

/** What a debugger's card says whose finding was repaired without another look. */
const UNCHECKED = "repaired, not re-checked";

/** The columns the floating window needs in its upper edge beside the state and the cross; with fewer the frame leaves both out. */
const BESIDE = 12;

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
export function stateOf({ agent, turns, repair }: Exchange): { word: string; hue: Hue } {
  if (agent.asks) return { word: "asks", hue: STATES.asks! };
  const report = turns.findLast((turn) => turn.kind === "report");
  // Problems that were repaired must not look as if they were still there.
  if (repair && (agent.state === "report" || agent.state === "gone")) {
    const hue = agent.state === "gone" ? "grey" : repair === "waiting" ? "yellow" : "green";
    return { word: repair === "waiting" ? UNCHECKED : "repaired", hue };
  }
  if (agent.state === "report" && report?.verdict) return { word: report.word!, hue: VERDICTS[report.verdict] };
  // How the work of a closed agent ended says more than that it is closed.
  if (agent.state === "gone") return { word: report?.word ?? RESTS.gone!, hue: "grey" };
  return { word: RESTS[agent.state] ?? agent.state, hue: STATES[agent.state] ?? "grey" };
}

/** Tells whether an agent is at work now. One that waits for an answer is not. */
const works = ({ agent }: Exchange): boolean => agent.state === "working" && !agent.asks;

/** Writes the state of an agent on a small block. That of an agent at work blinks slowly: every other second its word is a little pale. Where the longest word needs more than `room` columns, a shorter one stands. */
// TEST:agents.test.ts[blink, badge]
function badge(exchange: Exchange, room: number): string {
  const { word, hue } = stateOf(exchange);
  const drawn = pill(hue, word, works(exchange) && !bright() ? pale : ink);
  return word === UNCHECKED && visibleWidth(drawn) > room ? pill(hue, "not re-checked") : drawn;
}

/** Writes the agent, its role, its model and its thinking level in so many columns. The model is cut first: the level stands behind it and would be lost. */
// TEST:agents.test.ts[level]
function headOf({ task, role, model, level }: Exchange["agent"], room: number): string {
  const [start, end] = [`${named(task)} ${grey(`${role} · `)}`, level ? grey(` · ${clean(level)}`) : ""];
  const name = clean(model.slice(model.indexOf("/") + 1));
  return `${start}${grey(truncateToWidth(name, Math.max(1, room - visibleWidth(start) - visibleWidth(end)), "…"))}${end}`;
}

/** Writes the name of an agent's work in one line. */
const workOf = ({ title }: Exchange["agent"]): string => bold(clean(title).replace(/\s+/g, " "));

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
  const title = truncateToWidth(`${named(exchange.agent.task)} ${workOf(exchange.agent)}`, Math.max(1, width - word.length - 2));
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
 * @returns the lines
 */
// TEST:agents.test.ts[card]
function face({ agent, turns }: Exchange, width: number, height: number): string[] {
  const seen = glance(turns);
  const lines = [
    truncateToWidth(workOf(agent), width, "…"),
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

/** The agents that work for one thread, or for none. */
interface Area {
  /** The id of the thread; missing for the agents without one. */
  thread?: string;
  /** What the thread is about, if that is known. */
  goal?: string;
  /** Those that are there, in the order of their cards. */
  live: Exchange[];
  /** Those that are closed. */
  gone: Exchange[];
}

/**
 * Puts the agents of each thread together.
 *
 * @param exchanges - the agents, the most urgent first
 * @returns the areas in the order of their first agent, so the thread with the most urgent one comes first, and those with nothing but
 *   closed agents come last
 */
// TEST:agents.test.ts[threads]
function areasOf(exchanges: Exchange[]): Area[] {
  const areas = new Map<string | undefined, Area>();
  for (const exchange of exchanges) {
    const { thread, state } = exchange.agent;
    let area = areas.get(thread);
    if (!area) areas.set(thread, (area = { ...(thread ? { thread } : {}), ...(exchange.goal ? { goal: exchange.goal } : {}), live: [], gone: [] }));
    (state === "gone" ? area.gone : area.live).push(exchange);
  }
  return [...areas.values()];
}

/** Tells whether all agents of an area are closed. Only such a one can be folded. */
const isOver = ({ live }: Area): boolean => !live.length;

/** The name by which the keys choose the line of an area. No task has such a one. */
const keyOf = (thread?: string): string => `thread:${thread ?? ""}`;

/**
 * Draws the line above an area: which thread it is and, as far as there is room, its goal. That of an area whose agents are all closed
 * also tells how many they are and, with its mark, whether they are shown below it.
 *
 * @param area - the area
 * @param width - the columns there are
 * @param open - whether the closed agents of such an area are shown
 * @param style - draws what the line says
 * @returns the line
 */
// TEST:agents.test.ts[threads, fold]
function areaLine(area: Area, width: number, open: boolean, style = (text: string) => text): string {
  const { thread, goal, gone } = area;
  const name = thread ? `${bold(oneLine(thread))}${goal ? grey(` · ${oneLine(goal)}`) : ""}` : grey("No thread");
  const [mark, count] = isOver(area) ? [grey(open ? "▾ " : "▸ "), grey(` · ${gone.length} closed`)] : ["", ""];
  // A piece of the line stays visible behind a long goal, and the number is never cut for it.
  const room = Math.max(1, width - 6 - visibleWidth(mark) - visibleWidth(count));
  const start = `${grey("──")} ${style(mark + truncateToWidth(name, room, "…") + count)} `;
  return truncateToWidth(start + grey("─".repeat(Math.max(0, width - visibleWidth(start)))), width, "");
}

/** What the keys can choose and a click can press: a card, the line of a closed agent, or that of an area whose agents are all closed. */
interface Place {
  /** The task of the agent, or the name of the area, see `keyOf`. */
  key: string;
  /** Set where an area is folded and unfolded; missing where an agent is opened. */
  folds?: true;
  /** The first line. */
  line: number;
  /** How many lines it has. */
  height: number;
  /** The first column. */
  from: number;
  /** The column behind the last one. */
  to: number;
  /** The line to be seen with it: that above its area for the first ones. */
  top: number;
}

/** The cards of all agents, those of each thread in an area of their own. An area whose agents are all closed is folded into its line. */
// TEST:agents.test.ts[cards, badge, threads, fold]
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
  /** The key of the place that Enter presses. */
  #chosen?: string;
  /** The areas that the user unfolded although their agents are all closed, each by its name, see `keyOf`. */
  readonly #unfolded = new Set<string>();
  /** Where everything was drawn, in the order of the keys. */
  #places: Place[] = [];
  /** The columns there were last. */
  #width = 1;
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
    // An area in which an agent is there again is folded anew when all of them are closed the next time.
    for (const { agent } of exchanges) if (agent.state !== "gone") this.#unfolded.delete(keyOf(agent.thread));
    this.#drawn = undefined;
  }

  render(width: number): string[] {
    this.#width = width;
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

  /** The tasks area by area, in each one those at work and at rest, then the closed ones, also where they are folded away. */
  get order(): string[] {
    return areasOf(this.#exchanges).flatMap(({ live, gone }) => [...live, ...gone].map(({ agent }) => agent.task));
  }

  /** Makes another card the one that Enter opens. */
  choose(task: string): void {
    this.#chosen = task;
  }

  /** Tells whether only the line of an area is shown. */
  #isFolded(area: Area): boolean {
    return isOver(area) && !this.#unfolded.has(keyOf(area.thread));
  }

  /** Shows the closed agents of an area below its line, or hides them again. `key` is its name, see `keyOf`. */
  #toggle(key: string): void {
    this.#chosen = key;
    this.#drawn = undefined;
    if (this.#unfolded.delete(key)) return;
    this.#unfolded.add(key);
    const { view } = this;
    const height = this.render(this.#width).length;
    const at = this.#places.findIndex((place) => place.key === key);
    if (at < 0 || !view.viewportHeight) return;
    // Such areas stand at the end, where nothing of what was unfolded would be seen. The view has to know the new height to go there.
    view.updateLayout(height, view.viewportHeight, () => {});
    const count = areasOf(this.#exchanges).find((area) => keyOf(area.thread) === key)!.gone.length;
    const end = this.#places[at + count]!.line + 1;
    view.scrollTo(Math.max(view.scrollTop, Math.min(this.#places[at]!.line, end - view.viewportHeight)));
  }

  /** Keeps the choice on what is shown: an agent that was folded away leaves it to its area, the line of an area to its first agent. */
  #settle(areas: Area[]): void {
    const tasks = ({ live, gone }: Area) => [...live, ...gone].map(({ agent }) => agent.task);
    /** What can be chosen in an area, from the top. */
    const keys = (area: Area) => [...(isOver(area) ? [keyOf(area.thread)] : []), ...(this.#isFolded(area) ? [] : tasks(area))];
    const chosen = this.#chosen ?? "";
    if (areas.some((area) => keys(area).includes(chosen))) return;
    const own = areas.find((area) => keyOf(area.thread) === chosen || tasks(area).includes(chosen)) ?? areas[0];
    this.#chosen = own && keys(own)[0];
  }

  /** Draws all cards, each with this many lines inside of its frame: of one height, they do not jump when something is said. */
  #draw(width: number, height: number): string[] {
    // The scroll bar covers the last column.
    const inner = Math.max(1, width - 1);
    const areas = areasOf(this.#exchanges);
    this.#settle(areas);
    const lines: string[] = [];
    this.#places = [];
    // An empty side would look broken.
    if (!areas.length) return marked(" ".repeat(BAR), grey(NONE), Math.max(1, inner - BAR));
    areas.forEach((area, at) => {
      const folded = this.#isFolded(area);
      // Folded areas stand together like a list.
      if (at && !(folded && this.#isFolded(areas[at - 1]!))) lines.push("");
      const top = lines.length;
      if (isOver(area)) {
        const key = keyOf(area.thread);
        this.#places.push({ key, folds: true, line: top, height: 1, from: 0, to: inner, top });
        lines.push(areaLine(area, inner, !folded, this.focused && key === this.#chosen ? inverse : undefined));
        if (folded) return;
        lines.push("");
      } else if (areas.length > 1) {
        // With one area there is nothing to tell apart.
        lines.push(areaLine(area, inner, true), "");
      }
      this.#drawArea(area, inner, height, lines, top);
    });
    return lines;
  }

  /** Adds the cards of one area and its closed agents to the lines. `top` is the line where the area begins. */
  #drawArea({ live, gone }: Area, inner: number, height: number, lines: string[], top: number): void {
    /** The chosen one stands out while the keys belong to this side. */
    const stands = (task: string) => this.focused && task === this.#chosen;
    const columns = Math.max(1, Math.floor((inner + GAP) / (LEAST + GAP)));
    const size = Math.floor((inner - GAP * (columns - 1)) / columns);
    for (let at = 0; at < live.length; at += columns) {
      const row = live.slice(at, at + columns);
      if (at) lines.push("");
      const cards = row.map((exchange) => {
        const { task } = exchange.agent;
        const { hue } = stateOf(exchange);
        const title = headOf(exchange.agent, middleRoom(size));
        const parts = { title, footMiddle: badge(exchange, middleRoom(size)), heavy: stands(task) };
        return frame(hue, filled(face(exchange, Math.max(1, size - FRAME), height), height), size, parts);
      });
      row.forEach(({ agent: { task } }, i) => {
        const from = i * (size + GAP);
        this.#places.push({ key: task, line: lines.length, height: cards[i]!.length, from, to: from + size, top: at ? lines.length : top });
      });
      for (let y = 0; y < cards[0]!.length; y++) lines.push(cards.map((card) => card[y]).join(" ".repeat(GAP)));
    }
    if (!gone.length) return;
    if (live.length) lines.push("");
    const head = live.length ? lines.length : top;
    // Their text begins where that of the cards does.
    const margin = " ".repeat(FRAME / 2);
    lines.push(margin + grey("Closed"));
    gone.forEach((exchange, at) => {
      const { task } = exchange.agent;
      this.#places.push({ key: task, line: lines.length, height: 1, from: 0, to: inner, top: at ? lines.length : head });
      lines.push(margin + titleLine(exchange, Math.max(1, inner - FRAME), stands(task) ? inverse : undefined));
    });
  }

  handleInput(data: string): void {
    const at = this.#places.findIndex(({ key }) => key === this.#chosen);
    const count = this.#places.length;
    if (!count) return;
    if (matchesKey(data, Key.enter)) {
      return this.#places[at]?.folds ? this.#toggle(this.#chosen!) : this.#open(this.#chosen!);
    }
    const back = matchesKey(data, Key.up) || matchesKey(data, Key.left);
    if (!back && !matchesKey(data, Key.down) && !matchesKey(data, Key.right) && !matchesKey(data, Key.tab)) return;
    const { key, line, height, top } = this.#places[(at + (back ? count - 1 : 1)) % count]!;
    this.#chosen = key;
    // The chosen card has to be seen, and for the first ones of an area the line that says which thread it is.
    const { scrollTop, viewportHeight } = this.view;
    // In a low window there is no room for both, and the lower edge of the card with its state counts more.
    const from = line + height - top > viewportHeight ? line : top;
    if (from < scrollTop) this.view.scrollTo(from);
    else if (line + height > scrollTop + viewportHeight) this.view.scrollTo(Math.min(from, line + height - viewportHeight));
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return wheel(this.view, event);
    const hit = this.#places.find(({ line, height, from, to }) => event.y >= line && event.y < line + height && event.x >= from && event.x < to);
    if (!hit) return undefined;
    if (hit.folds) this.#toggle(hit.key);
    else {
      this.#chosen = hit.key;
      this.#open(hit.key);
    }
    return { handled: true, render: true };
  }
}

/** What the floating window asks for. */
export interface AgentWindowActions {
  /** Closes it. */
  close(): void;
  /** Shows the next agent, or the one before with -1. */
  step(by: 1 | -1): void;
  /** Brings the agent back, which is closed. */
  bringBack(): void;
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
  /** The button of a closed agent. */
  readonly #back: Buttons;
  /** The line of the frame where the button stands, as it was drawn last; nothing without one. */
  #backAt?: number;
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
    this.#back = new Buttons(["Bring back"], () => this.#actions.bringBack());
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
    const closed = this.#exchange.agent.state === "gone";
    const below = closed ? ["", ...this.#back.render(inner)] : [];
    const room = Math.max(1, Math.min(this.#height() - 2 - below.length, Math.max(LOWEST, lines.length)));
    this.#backAt = closed ? 1 + room + 1 : undefined;
    const top = this.#scroll.lay(lines.length, room);
    const { agent } = this.#exchange;
    const { hue } = stateOf(this.#exchange);
    return frame(hue, [...filled(lines.slice(top, top + room), room), ...below], width, {
      title: `${named(agent.task)} ${bold(clean(agent.title).replace(/\s+/g, " "))}`,
      end: `${badge(this.#exchange, width - visibleWidth(CROSS) - 1 - BESIDE)} ${CROSS}`,
      foot: grey(closed ? "Enter brings it back · Esc closes · ↑↓ scroll" : "Esc closes · ↑↓ scroll · ←→ other agents"),
      footEnd: grey(this.place),
      thumb: (line) => line < room && this.#scroll.thumb(line),
    });
  }

  invalidate(): void {
    this.#drawn = undefined;
  }

  #draw(width: number): string[] {
    const { agent, turns } = this.#exchange;
    const { role, task } = agent;
    const lines = wrapped(grey(clean([role, agent.model, ...(agent.level ? [agent.level] : []), agent.folder].join(" · "))), width);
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
    else if (this.#backAt !== undefined && matchesKey(data, Key.enter)) this.#actions.bringBack();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (onCross(event)) {
      this.#actions.close();
      return { handled: true };
    }
    const pressed = this.#backAt === undefined ? undefined : this.#back.handleMouse({ ...event, x: event.x - FRAME / 2, y: event.y - this.#backAt });
    return pressed ?? this.#scroll.mouse(event, 1);
  }
}
