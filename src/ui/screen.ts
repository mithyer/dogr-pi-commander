// The window of the commander: the conversation, the state of the space, buttons, and a box for plain text. It has no commands.

import {
  type Component,
  Editor,
  type EditorTheme,
  HStack,
  isAppleTerminalSession,
  isKeyRelease,
  Key,
  Markdown,
  matchesKey,
  type OverlayHandle,
  ProcessTerminal,
  type ProgramStatus,
  ScrollView,
  Spacer,
  type Terminal,
  type TerminalColors,
  TuiAltScreen,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  VStack,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { Choice } from "../roles.ts";
import { AgentCards, AgentWindow } from "./agents.ts";
import {
  BAR,
  type Hue,
  block,
  bold,
  ink,
  inverse,
  onBlock,
  setTerminalColors,
} from "./colors.ts";
import { VERSION } from "../version.ts";
import type { Exchange } from "./exchange.ts";
import { FRAME, Inset, buttonText, frame, pill } from "./frame.ts";
import { logo } from "./logo.ts";
import { ModelsPage, type NoticeTone, type Part, type Store } from "./models.ts";
import type { Entry, Question, Sense, Talk } from "./talk.ts";
import { MARKDOWN, STATES, marked, named } from "./text.ts";
import { Scroll } from "./scroll.ts";
import type { ShareStore } from "./view.ts";

/** How long a new question ignores keys and clicks, in milliseconds: somebody who was typing must not answer it by accident. */
const ARM_AFTER = 500;

/** How long the second press of a key counts that ends something, in milliseconds. */
const PRESS_AGAIN = 2000;

/** How long the terminal has to tell its colors, in milliseconds. A later answer counts, too. */
const COLORS_WITHIN = 1000;

/** The least time between two questions for the colors of the terminal, in milliseconds. */
const COLORS_AGAIN = 2000;

/** The least width of a window that shows the conversation and the agents beside each other. */
const SPLIT_FROM = 100;

/** From this width on the agents get more room than the conversation, so that two cards fit beside each other. */
const WIDE_FROM = 160;

/** The columns of the line between the two sides, with the space around it. */
const DIVIDER = 3;

/** The least width of a side, however far the user moves the line. */
const LEAST_SIDE = 36;

/** How far a key moves the line, in columns. */
const LINE_STEP = 4;

/** The most columns of the floating window: longer lines are hard to read. */
const FLOAT_WIDTH = 110;

const grey = ink("grey");

/** The box belongs to the user, so it has the color of the user's texts. */
const EDITOR: EditorTheme = {
  borderColor: ink("blue"),
  selectList: { selectedPrefix: ink("blue"), selectedText: inverse, description: grey, scrollInfo: grey, noMatch: grey },
};

/** The color of a piece of news. */
const SENSES: Record<Sense, Hue> = { good: "green", bad: "red", attention: "yellow", plain: "grey" };

/** A version that is to take over, and how far the change to it is. */
export interface Renewal {
  /** A newer one that is installed, or the one that runs when it only starts again for its plugins. */
  version: string;
  /** Offered to the user, tried out, or waiting for the commander to finish what it is doing. */
  step: "offered" | "trying" | "waiting";
}

/** What the buttons and keys do. */
export interface ScreenActions {
  /** Changes to the newer version, or gives that up while it waits. */
  renew(): void;
  /** The user sent a text. */
  say(text: string): void;
  /** Stops the run of the commander. */
  stop(): void;
  /** Starts a new conversation. */
  restart(): void;
  /** Starts the commander again with the plugins the user wants now, as soon as it is done. */
  reload(): void;
  /** Answers a question with one of its buttons. */
  answer(question: Question, choice: number): void;
  /** Ends the program. */
  quit(): void;
  /** The models page was opened and wants the models of pi. */
  models(): void;
  /** The first model of the commander was changed on the models page. */
  use(choice: Choice): void;
}

/** Draws the state of the space: its name, and each agent in the color of what it does. */
function stateLine(busy: boolean, status: string, width: number): string {
  const [space = "", ...agents] = status.split(" · ");
  const parts = agents.map((agent) => onBlock(STATES[agent.split(" ").at(-1)!] ?? "grey", ` ${named(agent)} `));
  return truncateToWidth([...(busy ? [pill("violet", "working")] : []), grey(space), ...parts].join(" "), width);
}

/** Tells whether the side with the agents shows an entry of the conversation, too. */
const isBeside = (entry: Entry) => (entry.kind === "news" || entry.kind === "line") && entry.beside === true;

/** A row of buttons, which goes on in the next line when they do not fit beside each other. */
export class Buttons implements Component {
  /** The button that Enter presses. */
  chosen = 0;
  labels: string[];
  /** The colors of the buttons; grey where none is given. */
  hues: (Hue | undefined)[] = [];
  /** Called with the number of the pressed button. */
  #press: (at: number) => void;
  /** Whether the chosen button is shown as such. */
  #showsChosen: boolean;
  /** Where each button was drawn: line, first column and the column behind it. */
  #places: { y: number; from: number; to: number }[] = [];

  constructor(labels: string[], press: (at: number) => void, showsChosen = true) {
    this.labels = labels;
    this.#press = press;
    this.#showsChosen = showsChosen;
  }

  render(width: number): string[] {
    this.#places = [];
    let column = 0;
    const lines: string[] = [""];
    this.labels.forEach((label, at) => {
      const text = truncateToWidth(buttonText(label, this.hues[at], this.#showsChosen && at === this.chosen), width);
      const size = visibleWidth(text);
      if (column && column + 1 + size > width) {
        lines.push("");
        column = 0;
      } else if (column) {
        lines[lines.length - 1] += " ";
        column++;
      }
      this.#places.push({ y: lines.length - 1, from: column, to: column + size });
      column += size;
      lines[lines.length - 1] += text;
    });
    return lines;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    const at = this.#places.findIndex((place) => place.y === event.y && event.x >= place.from && event.x < place.to);
    if (at < 0) return undefined;
    this.#press(at);
    return { handled: true };
  }

  invalidate(): void {}
}

/** What stands in the lower edge of a question. */
const HINT = "Click, or ←→ and Enter · Esc takes the last";

/** A question of the program with its buttons, in a floating window. A long one scrolls, and its buttons are always to be seen. */
// TEST:ui.test.ts[card]
export class Card implements Component {
  readonly question: Question;
  readonly #buttons: Buttons;
  /** Before this time nothing is taken. */
  readonly #armedAt: number;
  readonly #answer: (choice: number) => void;
  /** Tells how many lines the window may have. */
  readonly #height: () => number;
  readonly #now: () => number;
  readonly #scroll = new Scroll(0);
  /** The lines of the frame where the message and where the buttons begin, as they were drawn last. */
  #message = 0;
  #below = 0;

  /**
   * @param question - the question
   * @param answer - called with the number of the pressed button
   * @param height - tells how many lines the window may have
   * @param now - the clock; only tests give another
   */
  constructor(question: Question, answer: (choice: number) => void, height: () => number, now = Date.now) {
    this.question = question;
    this.#answer = answer;
    this.#height = height;
    this.#now = now;
    this.#armedAt = now() + ARM_AFTER;
    this.#buttons = new Buttons(question.choices.map(({ label }) => label), (at) => this.#choose(at));
    this.#buttons.chosen = question.choices.length - 1;
  }

  /**
   * Tells how wide the window should be, so that a short question gets a small one.
   *
   * @param most - the columns there are
   */
  width(most: number): number {
    const { title, message, choices } = this.question;
    const buttons = choices.reduce((sum, { label }) => sum + visibleWidth(label) + 5, 0);
    const texts = [title, HINT, ...message.split("\n")].map((line) => visibleWidth(line));
    // The edge takes some columns more than the sides.
    return Math.max(1, Math.min(most, Math.max(buttons, ...texts) + FRAME + 2));
  }

  render(width: number): string[] {
    const inner = Math.max(1, width - FRAME);
    const head = [...wrapTextWithAnsi(bold(ink("yellow")(this.question.title)), inner), ""];
    // Further lines of an indented one keep its indent: it belongs to the parameter above it.
    const lines = this.question.message.split("\n").flatMap((line) => {
      const [indent] = /^ */.exec(line)!;
      return marked(indent.slice(0, inner - 1), line.slice(indent.length), inner);
    });
    const buttons = this.#buttons.render(inner);
    // Besides the message there are the two edges and the empty line above the buttons.
    const room = Math.max(1, Math.min(lines.length, this.#height() - head.length - buttons.length - 3));
    const top = this.#scroll.lay(lines.length, room);
    this.#message = 1 + head.length;
    this.#below = this.#message + room + 1;
    return frame("yellow", [...head, ...lines.slice(top, top + room), "", ...buttons], width, {
      foot: grey(this.#scroll.long ? `↑↓ scroll · ${HINT}` : HINT),
      footEnd: this.#scroll.long ? ink("yellow")(`${top + 1}-${top + room} of ${lines.length}`) : undefined,
      thumb: (line) => line >= head.length && line < head.length + room && this.#scroll.thumb(line - head.length),
    });
  }

  handleInput(data: string): void {
    const count = this.question.choices.length;
    // Up and down belong to a text that is longer than the window; otherwise they choose, too.
    if (this.#scroll.long && this.#scroll.key(data)) return;
    if (matchesKey(data, Key.left) || matchesKey(data, Key.up)) this.#buttons.chosen = (this.#buttons.chosen + count - 1) % count;
    else if (matchesKey(data, Key.right) || matchesKey(data, Key.down) || matchesKey(data, Key.tab)) {
      this.#buttons.chosen = (this.#buttons.chosen + 1) % count;
    } else if (matchesKey(data, Key.enter)) this.#choose(this.#buttons.chosen);
    else if (matchesKey(data, Key.escape)) this.#choose(count - 1);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const pressed = this.#buttons.handleMouse({ ...event, x: event.x - FRAME / 2, y: event.y - this.#below });
    return pressed ?? this.#scroll.mouse(event, this.#message);
  }

  invalidate(): void {}

  /** Takes an answer, unless the question has only just appeared. */
  #choose(at: number): void {
    if (this.#now() >= this.#armedAt) this.#answer(at);
  }
}

/** The conversation, below the logo. */
export class Transcript implements Component {
  readonly #talk: Talk;
  /** Tells the height of the window. */
  readonly #rows: () => number;
  /** Tells whether the agents are shown beside the conversation. */
  readonly #beside: () => boolean;
  /** The lines of each entry, for the text and width they were made from. */
  #drawn = new WeakMap<Entry, { of: string; lines: readonly string[] }>();

  constructor(talk: Talk, rows: () => number, beside: () => boolean) {
    this.#talk = talk;
    this.#rows = rows;
    this.#beside = beside;
  }

  render(width: number): string[] {
    const inner = Math.max(1, width - 2 * BAR);
    const margin = " ".repeat(BAR);
    const lines = logo(this.#talk.about, inner, this.#rows(), isAppleTerminalSession()).map((line) => margin + line);
    let before: Entry | undefined;
    for (const entry of this.#beside() ? this.#talk.entries.filter((each) => !isBeside(each)) : this.#talk.entries) {
      // As in pi there is an empty line before everything; only the short steps stay together.
      if (!(before && isStep(before) && isStep(entry))) lines.push("");
      lines.push(...this.#entry(entry, width));
      before = entry;
    }
    if (!before) {
      const hint = "Say what you want to get done. The commander directs agents; it writes nothing itself.";
      lines.push("", ...marked(margin, grey(hint), width - BAR));
    }
    return lines;
  }

  invalidate(): void {
    this.#drawn = new WeakMap();
  }

  #entry(entry: Entry, width: number): readonly string[] {
    const of = JSON.stringify([width, entry]);
    const known = this.#drawn.get(entry);
    if (known?.of === of) return known.lines;
    const lines = draw(entry, width);
    this.#drawn.set(entry, { of, lines });
    return lines;
  }
}

/** Tells whether an entry is one of the short steps, which are a single grey line each. */
const isStep = (entry: Entry) => entry.kind === "line" && entry.tone === "info";

/**
 * Draws one entry of the conversation. As in pi, every text begins in the same column, whether it stands on a block, in a frame or on
 * nothing; only marks stand before it. Who speaks is told by the block, so there is no line with a name.
 */
function draw(entry: Entry, width: number): readonly string[] {
  const inner = Math.max(1, width - 2 * BAR);
  /** A point of the plan behind its title. */
  const point = (title: string, text: string) =>
    text ? marked(`${bold(ink("violet")(title))}  `, named(text.replaceAll("\n", " ")), Math.max(1, width - FRAME)) : [];
  switch (entry.kind) {
    case "user":
      return block("blue", entry.text.split("\n").flatMap((line) => wrapTextWithAnsi(line, inner)), width);
    case "commander":
      return new Markdown(entry.text, BAR, 0, MARKDOWN).render(width);
    case "plan":
      return frame("violet", [...point("Sees", entry.saw), ...point("Plan", entry.plan)], width);
    case "news":
      return block(SENSES[entry.sense], wrapTextWithAnsi(named(entry.text), inner), width);
    case "line": {
      if (isStep(entry)) return marked(grey("› "), named(entry.text, grey), width - BAR);
      return marked(" ".repeat(BAR), ink(entry.tone === "error" ? "red" : "yellow")(entry.text), width - BAR);
    }
  }
}

/** The line between the two sides. It is moved with the mouse, and two clicks bring it back to its own place. */
// TEST:ui.test.ts[divider]
class Divider implements Component {
  readonly #height: () => number;
  /** Called with the column of the pointer while the line is moved. */
  readonly #move: (column: number) => void;
  /** Called when the line was let go at another place. */
  readonly #keep: () => void;
  /** Called to bring the line back. */
  readonly #reset: () => void;
  /** Whether the user holds the line, and whether it was moved since. */
  #held = false;
  #moved = false;

  constructor(height: () => number, move: (column: number) => void, keep: () => void, reset: () => void) {
    this.#height = height;
    this.#move = move;
    this.#keep = keep;
    this.#reset = reset;
  }

  render(): string[] {
    const height = this.#height();
    // The heavy piece in the middle shows that the line can be taken.
    const grip = Math.floor(height / 2) - 1;
    return Array.from({ length: height }, (_line, at) => {
      if (this.#held) return ` ${ink("violet")("┃")} `;
      return ` ${grey(at >= grip && at < grip + 3 ? "┃" : "│")} `;
    });
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.button !== "left") return undefined;
    if (event.type === "press") {
      this.#held = true;
      this.#moved = false;
      return { handled: true, capture: true };
    }
    if (event.type === "drag" && this.#held) {
      this.#moved = true;
      this.#move(event.screenX);
    } else if (event.type === "release" && this.#held) {
      this.#held = false;
      if (this.#moved) this.#keep();
    } else if (event.type === "click" && event.clickCount === 2) this.#reset();
    else return undefined;
    return { handled: true, render: true };
  }

  invalidate(): void {}
}

/**
 * Tells how wide the conversation is beside the agents.
 *
 * @param width - the width of the window
 * @param share - the part of it that the user gave the conversation, if any
 * @returns the columns; each side keeps its least width
 */
// TEST:ui.test.ts[leftWidth]
export function leftWidth(width: number, share = width < WIDE_FROM ? 0.5 : 0.42): number {
  return Math.max(LEAST_SIDE, Math.min(width - DIVIDER - LEAST_SIDE, Math.round(width * share)));
}

/**
 * The conversation at the left, the agents at the right and the line between them. The widths are set at every drawing, so they follow
 * the window. They are not left to `grow`: the toolkit shares out what is left again after every entry, so that two equal ones get two
 * thirds and one third.
 */
class Sides extends HStack {
  /**
   * @param left - the conversation with everything below it
   * @param divider - the line
   * @param right - the agents
   * @param split - tells for a width of the window whether the agents are shown
   * @param share - tells which part the user gave the conversation
   */
  constructor(left: Component, divider: Component, right: Component, split: (width: number) => boolean, share: () => number | undefined) {
    super([], { gap: 0 });
    this.addChild(left, { shrink: 0 });
    this.addChild(divider, { shrink: 0, basis: DIVIDER, visible: ({ width }) => split(width) });
    this.addChild(right, { grow: 1, basis: 0, visible: ({ width }) => split(width) });
    const [side] = this.entries;
    // The toolkit asks for this right before it shares out the width.
    side!.visible = ({ width }) => {
      side!.basis = split(width) ? leftWidth(width, share()) : width;
      return true;
    };
  }
}

/** The box for the text of the user in a frame. The editor itself draws only the lines above and below it. */
class Box implements Component {
  readonly #editor: Editor;
  /** Called when the user clicks into the box. */
  readonly #enter: () => void;

  constructor(editor: Editor, enter: () => void) {
    this.#editor = editor;
    this.#enter = enter;
  }

  render(width: number): string[] {
    if (width <= FRAME) return this.#editor.render(width);
    const lines = this.#editor.render(width - 2);
    const sides = (line: string, [left, right]: string) => `${EDITOR.borderColor(left!)}${line}${EDITOR.borderColor(right!)}`;
    return lines.map((line, at) => sides(line, at === 0 ? "╭╮" : at === lines.length - 1 ? "╰╯" : "││"));
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    // Only the place of the cursor is up to the editor: who gets the keys is decided by the window.
    if (!this.#editor.handleMouse({ ...event, x: event.x - 1, width: event.width - 2 })) return undefined;
    this.#enter();
    return { handled: true };
  }

  invalidate(): void {
    this.#editor.invalidate();
  }
}

/** The screen of the terminal. Other than the one of the toolkit it tells when the mouse is used beside a floating window. */
class Desk extends TuiAltScreen {
  /** Called for the mouse outside of everything that floats. What it takes does not reach the window below. */
  outside: (event: TuiMouseEvent) => boolean = () => false;

  protected override dispatchMouseToOverlay(event: TuiMouseEvent): ReturnType<TuiAltScreen["dispatchMouseToOverlay"]> {
    const found = super.dispatchMouseToOverlay(event);
    return !found.hit && this.outside(event) ? { hit: true } : found;
  }
}

/** The line above the agents: a button that leads back, when there is a way back, and a text. */
class Head implements Component {
  /** Writes the text for the width that is left. */
  text: (width: number) => string = () => "";
  readonly #back: Buttons;

  /** @param back - goes back */
  constructor(back: () => void) {
    this.#back = new Buttons([], back, false);
  }

  /** What stands on the button; without it there is none. */
  set label(label: string | undefined) {
    this.#back.labels = label ? [label] : [];
  }

  render(width: number): string[] {
    // The text begins where that of the cards does. A button has an empty column of its own.
    const button = this.#back.labels.length ? ` ${this.#back.render(width - 1)[0]} ` : " ".repeat(BAR);
    return [truncateToWidth(button + this.text(Math.max(1, width - visibleWidth(button) - 1)), width), ""];
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    return this.#back.labels.length ? this.#back.handleMouse({ ...event, x: event.x - 1 }) : undefined;
  }

  invalidate(): void {}
}

/** The whole window. */
export class Screen {
  readonly #talk: Talk;
  readonly #actions: ScreenActions;
  readonly #tui: Desk;
  readonly #editor: Editor;
  /** The editor in its frame. */
  readonly #box: Box;
  /** What stands below the conversation. */
  readonly #bottom = new VStack();
  /** The conversation with what stands below it, and the agents beside it when there is room. */
  readonly #main: Sides;
  /** The part of the window that the user gave the conversation, if the line was ever moved. */
  #share?: number;
  /** The cards of the agents below their head. It is the right side, or a page of its own in a narrow window. */
  readonly #agents = new VStack();
  readonly #head: Head;
  readonly #cards: AgentCards;
  /** The agent that is shown whole in a floating window, and what hides that window. */
  #whole?: AgentWindow;
  #float?: OverlayHandle;
  /** The agents as they were read last. */
  #exchanges: Exchange[] = [];
  /** Whether an agent was at work in this conversation. Those that were closed long ago take no room from the conversation. */
  #directed = false;
  /** Whether the keys belong to the agents. In a narrow window they are shown then in place of the conversation. */
  #atAgents = false;
  /** Whether the agents stood beside the conversation when the window was drawn last. */
  #wasSplit = false;
  /** The models page, and the window that holds nothing else. */
  readonly #page: ModelsPage;
  readonly #paged: VStack;
  /** Which page is open. A question of the program covers it until it is answered. */
  #open?: Part;
  readonly #status: Component;
  /** Set while a newer version is installed than the one that runs. */
  renewal?: Renewal;
  /** Says so above the buttons. */
  readonly #outdated: Component;
  readonly #buttons: Buttons;
  /** The buttons in their place. */
  readonly #row: Component;
  /** What each of the buttons does. */
  #presses: (() => void)[] = [];
  /** The question that is shown. */
  #card?: Card;
  /** Hides its window. */
  #cardFloat?: OverlayHandle;
  /** Tells whether the agents stand beside the conversation, in a window of this width or as it is now. */
  readonly #split: (width?: number) => boolean;
  /** Moves the line between the sides by some columns. */
  readonly #moveLine: (by: number) => void;
  /** Which button was pressed once and waits to be pressed again, and since when. */
  #armed?: { what: "new" | "quit"; at: number };
  /** When the terminal was asked for its colors; unknown when it does not tell them. */
  #asked?: number;

  /**
   * @param talk - the conversation
   * @param actions - what the buttons and keys do
   * @param store - the settings
   * @param terminal - where to draw
   * @param shares - keeps where the user put the line between the two sides
   */
  constructor(talk: Talk, actions: ScreenActions, store: Store, terminal: Terminal = new ProcessTerminal(), shares?: ShareStore) {
    this.#talk = talk;
    this.#actions = actions;
    this.#share = shares?.read();
    this.#tui = new Desk(terminal, false);
    this.#tui.outside = (event) => {
      // The wheel still scrolls the conversation behind a question. A click there is no answer, and nothing below may take it.
      if (this.#card) return event.type !== "wheel";
      if (!this.#whole || this.#float?.isHidden()) return false;
      // Not the press: the click that follows it would reach what stands below the window that is gone by then.
      if (event.type === "click") this.#closeAgent();
      return true;
    };
    this.#editor = new Editor(this.#tui, EDITOR, { paddingX: 1 });
    this.#editor.onSubmit = (text) => {
      if (!text.trim()) return;
      this.#editor.addToHistory(text);
      this.#actions.say(text);
    };
    this.#box = new Box(this.#editor, () => {
      if (!this.#atAgents) return;
      this.#atAgents = false;
      this.update();
    });
    this.#buttons = new Buttons([], (at) => this.#presses[at]?.(), false);
    this.#outdated = {
      render: (width) => {
        const { version } = this.renewal!;
        const text = version === VERSION ? "The commander starts again to change its plugins." : `dgrm ${version} is installed. This window still runs ${VERSION}.`;
        return block("red", wrapTextWithAnsi(bold(ink("red")(text)), Math.max(1, width - 2 * BAR)), width);
      },
      invalidate: () => {},
    };
    this.#page = new ModelsPage(store, {
      use: (choice) => this.#actions.use(choice),
      restart: () => {
        this.#showPage(undefined);
        this.#actions.reload();
      },
      close: () => this.#showPage(undefined),
      height: () => terminal.rows,
    });
    this.#paged = new VStack([{ component: new Inset(this.#page, BAR), grow: 1, basis: 0 }]);
    const status: Component = {
      // The agents have cards of their own beside the conversation, so only the space is named then.
      render: (width) => [stateLine(this.#talk.busy, this.#wasSplit ? this.#talk.status.split(" · ")[0]! : this.#talk.status, width)],
      invalidate: () => {},
    };
    // What stands on a small block has an empty column of its own before its text.
    this.#status = new Inset(status, BAR - 1);
    this.#row = new Inset(this.#buttons, BAR - 1);
    const height = () => terminal.rows;
    this.#cards = new AgentCards((task) => this.#openAgent(task), height);
    this.#head = new Head(() => this.#leaveAgents());
    this.#agents.addChild(this.#head);
    this.#agents.addChild(this.#cards.view, { grow: 1, basis: 0 });
    /** Puts the line somewhere else, as far as the sides allow it. */
    const place = (left: number) => {
      this.#share = leftWidth(terminal.columns, left / terminal.columns) / terminal.columns;
      this.#tui.requestRender();
    };
    const keep = () => shares?.write(this.#share);
    // The line itself stands behind one empty column.
    const divider = new Divider(height, (column) => place(column - 1), keep, () => {
      this.#share = undefined;
      keep();
    });
    this.#moveLine = (by) => {
      place(leftWidth(terminal.columns, this.#share) + by);
      keep();
    };
    this.#split = (width = terminal.columns) => this.#directed && width >= SPLIT_FROM;
    const conversation = new ScrollView(new Transcript(talk, height, () => this.#wasSplit), { follow: "end", primary: true, scrollbar: "auto" });
    const split = (width: number) => {
      const now = this.#split(width);
      // The window changed its width. What depends on it is made anew, but not in the middle of a drawing.
      if (now !== this.#wasSplit) queueMicrotask(() => this.update());
      return now;
    };
    const left = new VStack([{ component: conversation, grow: 1, basis: 0 }, this.#bottom]);
    this.#main = new Sides(left, divider, this.#agents, split, () => this.#share);
    this.#tui.addInputListener((data) => {
      // Not every terminal tells when its theme changes, and a dark block under the text of a light theme cannot be read.
      if (this.#asked !== undefined && Date.now() - this.#asked >= COLORS_AGAIN) this.#askColors();
      return this.#key(data);
    });
    this.#tui.onTerminalColorSchemeChange(() => this.#askColors());
    this.update();
  }

  start(): void {
    this.#tui.start();
    this.#tui.setTerminalColorSchemeNotifications(true);
    this.#askColors();
  }

  /** Asks the terminal for its colors and draws anew when they are others than before. */
  #askColors(): void {
    this.#asked = Date.now();
    const take = (colors: TerminalColors) => {
      // No answer says nothing about the colors, so what is known stays.
      if (!colors.background) {
        this.#asked = undefined;
        return;
      }
      this.#asked ??= Date.now();
      if (!setTerminalColors(colors)) return;
      this.#tui.invalidate();
      this.#tui.requestRender();
    };
    void this.#tui.queryTerminalColors({ timeoutMs: COLORS_WITHIN, onLateReply: take }).then(take);
  }

  stop(): void {
    this.#tui.stop();
  }

  /**
   * Tells the terminal what the commander does. A terminal that does not know such reports gets none, and the end of the window takes
   * the last one back.
   *
   * @param status - the status
   */
  report(status: ProgramStatus): void {
    this.#tui.terminal.setProgramStatus(status);
  }

  /** Brings the window up to date with the conversation. */
  update(): void {
    const question = this.#talk.questions[0];
    if (this.#card?.question !== question) {
      this.#cardFloat?.hide();
      this.#card = question && new Card(question, (choice) => this.#actions.answer(question, choice), this.#highest);
      this.#cardFloat = this.#card && this.#showFloat(this.#card, (most) => this.#card?.width(most) ?? most);
    }
    const { step, version } = this.renewal ?? {};
    const renew = {
      offered: "Restart dgrm (Ctrl+R)",
      trying: `Trying dgrm ${version}...`,
      waiting: "Restarting when done (Ctrl+R to cancel)",
    };
    const again = this.#pressed("new");
    const split = (this.#wasSplit = this.#split());
    const buttons: { label: string; hue?: Hue; press: () => void }[] = [
      ...(step ? [{ label: renew[step], hue: "red" as const, press: () => this.#actions.renew() }] : []),
      ...(this.#talk.busy ? [{ label: "Stop (Esc)", hue: "red" as const, press: () => this.#actions.stop() }] : []),
      { label: again ? "Press again to start over" : "New chat (Ctrl+N)", hue: again ? "yellow" : undefined, press: () => this.#again("new") },
      ...(this.#exchanges.length && !split ? [{ label: "Agents (Ctrl+T)", press: () => this.#goToAgents() }] : []),
      { label: "Models (Ctrl+O)", press: () => this.#showPage("models") },
      { label: "Plugins (Ctrl+P)", press: () => this.#showPage("plugins") },
    ];
    this.#buttons.labels = buttons.map(({ label }) => label);
    this.#buttons.hues = buttons.map(({ hue }) => hue);
    this.#presses = buttons.map(({ press }) => press);
    this.#bottom.clear();
    // The newest text must not touch the line with the state.
    this.#bottom.addChild(new Spacer(1));
    this.#bottom.addChild(this.#status);
    if (step) this.#bottom.addChild(this.#outdated);
    this.#bottom.addChild(this.#box);
    this.#bottom.addChild(this.#row);
    if (!this.#exchanges.length) this.#atAgents = false;
    const keys = this.#atAgents;
    this.#head.label = split ? undefined : "Back (Esc)";
    const hint = !keys ? "Click one to read everything (Ctrl+T)" : `The arrows choose, Enter opens${split ? ", Shift+←→ moves the line" : ""}`;
    this.#head.text = () => `${bold("Agents")}  ${grey(hint)}`;
    // A question floats above whatever is shown and gets the keys.
    const page = this.#open;
    const floats = this.#whole !== undefined && !page && !this.#card;
    if (this.#whole) {
      const { order } = this.#cards;
      this.#whole.place = `${order.indexOf(this.#whole.exchange.agent.task) + 1} of ${order.length}`;
    }
    // Before the keys are given to somebody: hiding and showing gives them away, too.
    this.#float?.setHidden(!floats);
    this.#tui.setLayoutRoot(page ? this.#paged : keys && !split ? this.#agents : this.#main);
    this.#tui.setFocus(this.#card ?? (page ? this.#page : floats ? this.#whole! : keys ? this.#cards : this.#editor));
    this.#tui.requestRender();
  }

  /**
   * Takes the agents of the space.
   *
   * @param exchanges - the most urgent first
   */
  // TEST:ui.test.ts[agents]
  set exchanges(exchanges: Exchange[]) {
    this.#exchanges = exchanges;
    this.#directed ||= this.#anyAtWork();
    this.#cards.exchanges = exchanges;
    if (this.#whole) {
      const now = exchanges.find(({ agent }) => agent.task === this.#whole!.exchange.agent.task);
      if (!now) {
        this.#closeAgent();
        return;
      }
      this.#whole.exchange = now;
    }
    this.update();
  }

  /** Whether an agent is there that was not closed. */
  #anyAtWork(): boolean {
    return this.#exchanges.some(({ agent }) => agent.state !== "gone");
  }

  /** Shows everything of one agent in the floating window, which stays where it is when another agent was shown there. */
  #openAgent(task: string): void {
    const exchange = this.#exchanges.find(({ agent }) => agent.task === task);
    if (!exchange) return;
    this.#cards.choose(task);
    if (this.#whole) this.#whole.exchange = exchange;
    else {
      this.#whole = new AgentWindow(exchange, this.#highest, {
        close: () => this.#closeAgent(),
        step: (by) => {
          const { order } = this.#cards;
          const at = order.indexOf(this.#whole!.exchange.agent.task);
          this.#openAgent(order[(at + by + order.length) % order.length]!);
        },
      });
      this.#float = this.#showFloat(this.#whole, (most) => most);
    }
    this.update();
  }

  /** The most lines of a floating window. */
  readonly #highest = () => Math.max(5, Math.floor(this.#tui.terminal.rows * 0.85));

  /** Shows something in the middle, above everything else. `width` tells its columns from those there are. */
  #showFloat(component: Component, width: (most: number) => number): OverlayHandle {
    const { terminal } = this.#tui;
    return this.#tui.showOverlay(component, {
      // The toolkit reads this for every drawing, so the window follows the size of the terminal.
      get width() {
        return width(Math.max(1, Math.min(FLOAT_WIDTH, terminal.columns - 4)));
      },
    });
  }

  /** Closes the floating window. */
  #closeAgent(): void {
    this.#float?.hide();
    this.#float = this.#whole = undefined;
    this.update();
  }

  /** Gives the keys to the agents, and shows them where they do not stand beside the conversation. */
  #goToAgents(): void {
    this.#atAgents = this.#exchanges.length > 0;
    this.update();
  }

  /** Goes from one agent back to where it was opened, and from the cards back to the conversation. */
  #leaveAgents(): void {
    if (this.#whole) return this.#closeAgent();
    this.#atAgents = false;
    this.update();
  }

  /** What stands in the box and was not sent. */
  get draft(): string {
    return this.#editor.getExpandedText();
  }

  set draft(text: string) {
    this.#editor.setText(text);
  }

  /**
   * Takes the list of models of pi for the models page.
   *
   * @param models - as `provider/id`
   */
  setModels(models: string[]): void {
    this.#page.setModels(models);
    this.#tui.requestRender();
  }

  /**
   * Shows a line on the models page.
   *
   * @param text - the line
   * @param tone - whether it tells of a mistake
   */
  tell(text: string, tone: NoticeTone): void {
    this.#page.tell(text, tone);
    this.#tui.requestRender();
  }

  /** Opens one of the pages or goes back to the conversation. */
  #showPage(part: Part | undefined): void {
    this.#open = part;
    if (part) this.#page.open(part);
    if (part === "models") this.#actions.models();
    this.update();
  }

  /** Whether a press of this kind waits for the second one. */
  #pressed(what: "new" | "quit"): boolean {
    return this.#armed?.what === what && Date.now() - this.#armed.at < PRESS_AGAIN;
  }

  /** Does at the second press what cannot be taken back. */
  #again(what: "new" | "quit"): void {
    if (this.#pressed(what)) {
      this.#armed = undefined;
      if (what === "new") {
        this.#directed = this.#anyAtWork();
        this.#actions.restart();
      } else this.#actions.quit();
      return;
    }
    this.#armed = { what, at: Date.now() };
    if (what === "quit") this.#talk.note("Press Ctrl+C again to close the commander.", "info");
    this.update();
    setTimeout(() => this.update(), PRESS_AGAIN).unref();
  }

  /** The keys that work wherever the focus is. */
  #key(data: string): { consume: true } | undefined {
    if (isKeyRelease(data)) return undefined;
    const part = matchesKey(data, Key.ctrl("o")) ? "models" : matchesKey(data, Key.ctrl("p")) ? "plugins" : undefined;
    // On a page every other key belongs to the page: Ctrl+D or Ctrl+N must not act on what is not seen.
    if (this.#open && !this.#card) {
      if (!matchesKey(data, Key.ctrl("c")) && !part) return undefined;
      this.#showPage(part === this.#open ? undefined : part);
    } else if (part && !this.#card) this.#showPage(part);
    else if ((this.#atAgents || this.#whole) && !this.#card) {
      const line = this.#wasSplit && !this.#whole;
      // As on the pages: every other key belongs to what is shown.
      if (matchesKey(data, Key.ctrl("t"))) {
        this.#atAgents = false;
        this.#closeAgent();
      } else if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) this.#leaveAgents();
      else if (line && matchesKey(data, Key.shift("left"))) this.#moveLine(-LINE_STEP);
      else if (line && matchesKey(data, Key.shift("right"))) this.#moveLine(LINE_STEP);
      else return undefined;
    } else if (matchesKey(data, Key.ctrl("t")) && !this.#card) this.#goToAgents();
    else if (matchesKey(data, Key.ctrl("c"))) {
      if (!this.#card && this.#editor.getText()) {
        this.#editor.setText("");
        this.#tui.requestRender();
      } else this.#again("quit");
    } else if (matchesKey(data, Key.ctrl("d")) && !this.#card && !this.#editor.getText()) this.#actions.quit();
    else if (matchesKey(data, Key.ctrl("n"))) this.#again("new");
    else if (this.renewal && matchesKey(data, Key.ctrl("r"))) this.#actions.renew();
    // While a question is open Escape answers it.
    else if (matchesKey(data, Key.escape) && !this.#card && this.#talk.busy) this.#actions.stop();
    else return undefined;
    return { consume: true };
  }
}
