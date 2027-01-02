// The window of the commander: the conversation, the agents, a box for plain text with a few commands of its own, and what floats above.

import {
  type Component,
  Editor,
  type EditorTheme,
  HStack,
  isAppleTerminalSession,
  isKeyRelease,
  Key,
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
  compositeTuiLine,
  stripTerminalSequences,
  truncateToWidth,
  VStack,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { Conversation } from "../conversation.ts";
import type { Ask, End } from "../phone.ts";
import type { Choice, Settings } from "../roles.ts";
import { alwaysShown, onlyOnce } from "../ask.ts";
import { Countdown, agreesAt, clock, shownFor } from "../unattended.ts";
import { AgentCards, AgentWindow } from "./agents.ts";
import { TICK, spinner } from "./beat.ts";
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
import { Buttons } from "./buttons.ts";
import { type Command, CommandList, typed } from "./commands.ts";
import type { Exchange } from "./exchange.ts";
import { Footer, LastLine } from "./footer.ts";
import { Form } from "./form.ts";
import { FRAME, Inset, frame, pill, thumbStyle } from "./frame.ts";
import { logo } from "./logo.ts";
import { SessionsWindow } from "./sessions.ts";
import { VERSION } from "../version.ts";
import { type Renewal, SettingsWindow, type Store, renewLabel, renewText } from "./settings.ts";
import type { NoticeTone, Steps } from "./steps.ts";
import type { Entry, Question, Sense, Talk } from "./talk.ts";
import { STATES, markdown, marked, named, wrapped } from "./text.ts";
import { Scroll } from "./scroll.ts";
import type { ShareStore } from "./view.ts";

/** How long a new question ignores keys and clicks, in milliseconds: somebody who was typing must not answer it by accident. */
const ARM_AFTER = 500;

/** After how long without a key or the mouse the user counts as coming back, in milliseconds. */
const BREAK = 5000;

/** How long the second press of the key counts that closes the commander, in milliseconds. */
const PRESS_AGAIN = 2000;

/** How long the terminal has to tell its colors, in milliseconds. A later answer counts, too. */
const COLORS_WITHIN = 1000;

/** The least time between two questions for the colors of the terminal, in milliseconds. */
const COLORS_AGAIN = 2000;

/** How often the time is looked at that a question has left, in milliseconds. */
const COUNT_EVERY = 1000;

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

/** What the buttons and keys do. */
export interface ScreenActions {
  /** Changes to the newer version, or gives that up while it waits. */
  renew(): void;
  /** The user uses this window again after a break, or for the first time. */
  returned(): void;
  /** The user sent a text. `own` is what of it they wrote themselves, when that is not all. */
  say(text: string, own?: string): void;
  /** Stops the run of the commander. */
  stop(): void;
  /**
   * Stops the run of the commander and takes back what the user agreed to beside the work, when they answered such a question since the
   * last time. Returns whether it did; whether that was used up only our extension knows.
   */
  takeBack(): boolean;
  /** Stops the run of the commander and those of all its agents. */
  stopAll(): void;
  /** Brings a closed agent back. */
  bringBack(task: string): void;
  /** Starts a new conversation. */
  restart(): void;
  /** Lists the earlier conversations of the space, the newest first. */
  conversations(): Conversation[];
  /** Goes back to one of them. */
  resume(path: string): void;
  /** Has the older part of the conversation shortened. */
  shorten(): void;
  /** Starts the commander again with the plugins the user wants now, as soon as it is done. */
  reload(): void;
  /** Tells whether a question that is agreed to only once without the user has to wait for them now. */
  waits(question: Question): boolean;
  /** Answers a question with one of its buttons. `alone` tells how long it waited in seconds when the user did not press it. */
  answer(question: Question, choice: number, alone?: number): void;
  /** The user put the form aside or brought it back, or a question of the window itself came or went: {@link Screen.waitsFor} may be another. */
  turned(): void;
  /** The window was brought up to date, or the time that is left was looked at: {@link Screen.asks} may be others. */
  shown(): void;
  /** A question that pi knows nothing of is about to leave the window: one of the window itself or, as a list, those of the commander. */
  ended(about: object, end: End): void;
  /** Ends the program. */
  quit(): void;
  /** The settings were opened and want the models of pi. */
  models(): void;
  /** The first model of the commander was changed in the settings. */
  use(choice: Choice): void;
  /** The user chose another preset of models for this space. */
  switched(name: string): void;
}

/**
 * Draws the state of the space: its name, and each agent in the color of what it does. A spinner stands before it while the commander
 * (violet) or only an agent of it (blue) works.
 */
function stateLine(doing: string | undefined, agentsWork: boolean, status: string, width: number): string {
  const [space = "", ...agents] = status.split(" · ");
  const parts = agents.map((agent) => onBlock(STATES[agent.split(" ").at(-1)!] ?? "grey", ` ${named(agent)} `));
  const spin = doing || agentsWork ? [ink(doing ? "violet" : STATES.working!)(spinner())] : [];
  return truncateToWidth([...spin, ...(doing ? [pill("violet", doing)] : []), grey(space), ...parts].join(" "), width);
}

/** Tells whether the side with the agents tells what an entry of the conversation does. */
const isBeside = (entry: Entry) => (entry.kind === "news" || entry.kind === "line") && entry.beside === true;

/** Says in one line that another version can take over, with the button for it right behind. Both are red, so that it is not overlooked. */
// TEST:ui.test.ts[update line]
export class UpdateLine implements Component {
  /** The version it tells about. Without one nothing is drawn. */
  renewal?: Renewal;
  readonly #button: Buttons;
  /** Where the button was drawn. */
  #at = { x: 0, y: 0 };

  /** @param press - called when the button is pressed */
  constructor(press: () => void) {
    this.#button = new Buttons([], press, false);
  }

  render(width: number): string[] {
    if (!this.renewal) return [];
    this.#button.labels = [renewLabel(this.renewal)];
    // Once it was pressed there is nothing left to do, so the color goes.
    this.#button.hues = [this.renewal.step === "offered" ? "red" : "grey"];
    const [button = ""] = this.#button.render(width);
    const whole = renewText(this.renewal);
    // The same version only starts again, for its plugins.
    const word = pill("red", this.renewal.version === VERSION ? "Plugins" : "Update");
    const line = (text: string) => `${word} ${text}`;
    const fits = (text: string) => visibleWidth(line(text)) + 2 + visibleWidth(button) <= width;
    // Where there is little room the version that runs is left out before the button gets a line of its own.
    const short = whole.replace(/ This window .*$/, "");
    const text = [whole, short].find(fits);
    if (text !== undefined) {
      this.#at = { x: visibleWidth(line(text)) + 2, y: 0 };
      return [`${line(text)}  ${button}`];
    }
    // Under the text when there is room: right below the word the two blocks would look like one.
    const indent = visibleWidth(word) + 1;
    this.#at = { x: indent + visibleWidth(button) <= width ? indent : 0, y: 1 };
    return [truncateToWidth(line(short), width, "…"), " ".repeat(this.#at.x) + button];
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    return this.#button.handleMouse({ ...event, x: event.x - this.#at.x, y: event.y - this.#at.y });
  }

  invalidate(): void {}
}

/** What stands in the lower edge of a question. */
const HINT = "Click, or ←→ and Enter · Esc takes the last";

/** The same for a question that the work does not wait for. Only the button refuses it. */
const HINT_BESIDE = "Click, or ←→ and Enter · Esc puts it aside";

/** A question of the program with its buttons, in a floating window. A long one scrolls, and its buttons are always to be seen. */
// TEST:ui.test.ts[card]
export class Card implements Component {
  readonly question: Question;
  /** What stands above the buttons while the question is about to be answered without the user. */
  counts?: string;
  readonly #buttons: Buttons;
  /** Before this time nothing is taken. */
  #armedAt: number;
  readonly #answer: (choice: number) => void;
  /** Puts the question aside. One for which the work stands still has none. */
  readonly #later?: () => void;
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
   * @param later - puts the question aside, when that is possible; Escape does it then, and refuses otherwise
   */
  constructor(question: Question, answer: (choice: number) => void, height: () => number, now = Date.now, later?: () => void) {
    this.question = question;
    this.#later = later;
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
    const texts = [title, this.#hint, this.counts ?? "", ...message.split("\n")].map((line) => visibleWidth(line));
    // The edge takes some columns more than the sides.
    return Math.max(1, Math.min(most, Math.max(buttons, ...texts) + FRAME + 2));
  }

  /** What stands in the lower edge. */
  get #hint(): string {
    return this.#later ? HINT_BESIDE : HINT;
  }

  render(width: number): string[] {
    const inner = Math.max(1, width - FRAME);
    const head = [...wrapped(bold(ink("yellow")(this.question.title)), inner), ""];
    // Further lines of an indented one keep its indent: it belongs to the parameter above it.
    const lines = this.question.message.split("\n").flatMap((line) => {
      const [indent] = /^ */.exec(line)!;
      return marked(indent.slice(0, inner - 1), line.slice(indent.length), inner);
    });
    const buttons = this.#buttons.render(inner);
    const counts = this.counts === undefined ? [] : wrapped(ink("yellow")(this.counts), inner);
    // Besides the message there are the two edges and the empty line above the buttons.
    const room = Math.max(1, Math.min(lines.length, this.#height() - head.length - counts.length - buttons.length - 3));
    const top = this.#scroll.lay(lines.length, room);
    this.#message = 1 + head.length;
    this.#below = this.#message + room + 1 + counts.length;
    return frame("yellow", [...head, ...lines.slice(top, top + room), "", ...counts, ...buttons], width, {
      foot: grey(this.#scroll.long ? `↑↓ scroll · ${this.#hint}` : this.#hint),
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
    else if (matchesKey(data, Key.escape)) {
      if (!this.#later) this.#choose(count - 1);
      else if (this.#now() >= this.#armedAt) this.#later();
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const pressed = this.#buttons.handleMouse({ ...event, x: event.x - FRAME / 2, y: event.y - this.#below });
    return pressed ?? this.#scroll.mouse(event, this.#message);
  }

  invalidate(): void {}

  /** Takes keys at once, because the user has just asked for the question. */
  ready(): void {
    this.#armedAt = 0;
  }

  /** Takes an answer, unless the question has only just appeared. */
  #choose(at: number): void {
    if (this.#now() >= this.#armedAt) this.#answer(at);
  }
}

/** Several steps in a row, for which one line stands. */
interface Fold {
  /** The line that a click opens and closes. */
  line: number;
  /** The steps, the oldest first. */
  steps: Call[];
}

/** The conversation, below the logo. */
// TEST:ui.test.ts[transcript, steps]
export class Transcript implements Component {
  /** What scrolls it. */
  readonly view: ScrollView;
  readonly #talk: Talk;
  /** Tells the height of the window. */
  readonly #rows: () => number;
  /** Tells whether what the side with the agents tells, too, is left out. */
  readonly #beside: () => boolean;
  /** The lines of each entry, for the text and width they were made from. */
  #drawn = new WeakMap<Entry, { of: string; lines: readonly string[] }>();
  /** Steps in a row that the user opened, each named by one of them: more can follow while the commander works. */
  #opened = new WeakSet<Entry>();
  /** Where the steps in a row were drawn, and how high and wide everything was. */
  #folds: Fold[] = [];
  #size = { height: 0, width: 1 };

  constructor(talk: Talk, rows: () => number, beside: () => boolean) {
    this.#talk = talk;
    this.#rows = rows;
    this.#beside = beside;
    this.view = new ScrollView(this, { follow: "end", primary: true, scrollbar: "auto", scrollbarThumbStyle: thumbStyle });
  }

  render(width: number): string[] {
    const inner = Math.max(1, width - 2 * BAR);
    const margin = " ".repeat(BAR);
    const lines = logo(this.#talk.about, inner, this.#rows(), isAppleTerminalSession()).map((line) => margin + line);
    let before: Entry | undefined;
    const shown = this.#beside() ? this.#talk.entries.filter((each) => !isBeside(each)) : this.#talk.entries;
    this.#folds = [];
    for (let at = 0; at < shown.length; ) {
      const entry = shown[at]!;
      // As in pi there is an empty line before everything; only the short steps stay together.
      if (!(before && isStep(before) && isStep(entry))) lines.push("");
      const steps: Call[] = [];
      for (let next = shown[at]; next && isCall(next); next = shown[at + steps.length]) steps.push(next);
      if (steps.length > 1) {
        const open = steps.some((step) => this.#opened.has(step));
        this.#folds.push({ line: lines.length, steps });
        lines.push(foldLine(steps, open, width));
        if (open) lines.push(...this.#steps(steps, width));
      } else lines.push(...this.#entry(entry, width));
      at += Math.max(1, steps.length);
      before = entry;
    }
    if (!before) {
      const hint = "Say what you want to get done. The commander directs agents; it writes nothing itself.";
      lines.push("", ...marked(margin, grey(hint), width - BAR));
    }
    this.#size = { height: lines.length, width };
    return lines;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type !== "click" || event.button !== "left") return undefined;
    const fold = this.#folds.find(({ line }) => line === event.y);
    if (!fold) return undefined;
    const { line, steps } = fold;
    if (steps.some((step) => this.#opened.has(step))) for (const step of steps) this.#opened.delete(step);
    else {
      this.#opened.add(steps[0]!);
      const height = this.#size.height + this.#steps(steps, this.#size.width).length;
      // The view stays at the end while something is added, which would push the line that was clicked out of it.
      if (this.view.isFollowingEnd && line < height - this.view.viewportHeight) this.view.scrollTo(this.view.scrollTop, { disableFollow: true });
    }
    return { handled: true, render: true };
  }

  invalidate(): void {
    this.#drawn = new WeakMap();
  }

  /** Draws every one of some steps. */
  #steps(steps: Call[], width: number): string[] {
    return steps.flatMap((step) => this.#entry(step, width));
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

/** A step that is a tool call of the commander. */
type Call = Extract<Entry, { kind: "line" }>;

/** Tells whether a step is a tool call. What the user decided and what the program tells is never folded away. */
const isCall = (entry: Entry): entry is Call => entry.kind === "line" && entry.tone === "info" && !entry.notice;

/**
 * Draws the line that stands for several steps in a row.
 *
 * @param steps - the steps
 * @param open - whether they are shown below it
 * @param width - the columns there are
 * @returns how many there are and, while they are hidden, which: each text once, behind how often it is there, which a narrow window
 *   would cut off otherwise
 */
// TEST:ui.test.ts[steps]
function foldLine(steps: Call[], open: boolean, width: number): string {
  const count = new Map<string, number>();
  for (const { text } of steps) count.set(text, (count.get(text) ?? 0) + 1);
  const texts = [...count].map(([text, times]) => (times > 1 ? `${times}× ${text}` : text)).join(", ");
  const line = grey(`${open ? "▾" : "▸"} ${steps.length} steps`) + (open ? "" : named(`: ${texts.replaceAll("\n", " ")}`, grey));
  return truncateToWidth(line, Math.max(1, width - BAR), grey("…"));
}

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
      return block("blue", entry.text.split("\n").flatMap((line) => wrapped(line, inner)), width);
    case "commander":
      return markdown(entry.text, BAR, width);
    case "plan":
      return frame("violet", [...point("Sees", entry.saw), ...point("Plan", entry.plan)], width);
    case "asked":
      return frame("violet", entry.questions.flatMap((each) => marked(`${bold(ink("violet")("Asks"))}  `, each, Math.max(1, width - FRAME))), width);
    case "news":
      return block(SENSES[entry.sense], wrapped(named(entry.text), inner), width);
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
  /** What an empty box says. Without it nobody would find the commands. */
  static readonly #HINT = "/ for commands";
  /** The marks around the cursor that the editor draws. The toolkit turns them into inverse text and does not export them. */
  static readonly #CURSOR = /\x1b_pi:\/?fc\x07/g;

  constructor(editor: Editor, enter: () => void) {
    this.#editor = editor;
    this.#enter = enter;
  }

  render(width: number): string[] {
    if (width <= FRAME) return this.#editor.render(width);
    const drawn = this.#editor.render(width - 2);
    // The editor draws its cursor always. While a floating window has the keys there must not be a second one here.
    const lines = this.#editor.focused ? [...drawn] : drawn.map((line) => line.replace(Box.#CURSOR, ""));
    // The text begins behind one empty column, and the cursor stands there.
    if (!this.#editor.getText() && width > Box.#HINT.length + 8) lines[1] = compositeTuiLine(lines[1]!, grey(Box.#HINT), 3, Box.#HINT.length, width - 2);
    // Below the lower line stands the list of the commands while it is open.
    const lower = lines.findLastIndex((line) => stripTerminalSequences(line).startsWith("─"));
    const sides = (line: string, [left, right]: string) => `${EDITOR.borderColor(left!)}${line}${EDITOR.borderColor(right!)}`;
    return lines.map((line, at) => (at > lower ? ` ${line} ` : sides(line, at === 0 ? "╭╮" : at === lower ? "╰╯" : "││")));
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
  /** Called whenever the user moves the mouse or presses something with it. */
  touched: () => void = () => {};

  protected override dispatchMouseToOverlay(event: TuiMouseEvent): ReturnType<TuiAltScreen["dispatchMouseToOverlay"]> {
    this.touched();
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
  /** Whether an agent works for the commander now. */
  #agentsWork = false;
  /** Draws the window again and again while something in it moves. */
  #ticker?: NodeJS.Timeout;
  /**
   * Whether an agent was there in this conversation that was not closed. Only then the news of agents are left to the side: an earlier
   * conversation that is opened again keeps them, because its agents are folded away there or gone.
   */
  #directed = false;
  /** Whether the keys belong to the agents. In a narrow window they are shown then in place of the conversation. */
  #atAgents = false;
  /** Whether the agents stood beside the conversation when the window was drawn last. */
  #wasSplit = false;
  readonly #settings: SettingsWindow;
  /** The settings or the list of conversations while they are open, and what hides them. A question covers them until it is answered. */
  #steps?: Steps;
  #stepsFloat?: OverlayHandle;
  /** Why the last command did nothing. It stands in the place of the last line until the text in the box changes. */
  #hint?: string;
  readonly #status: Component;
  /** The numbers of the session and what plugins tell, behind the buttons. It gets every record of pi. */
  readonly footer = new Footer();
  /** When the user last pressed a key here or used the mouse. */
  #usedAt = Date.now();
  /** Set while there is a newer version than the one that runs. */
  renewal?: Renewal;
  /** Says so above the buttons. */
  readonly #outdated: Component;
  /** The line inside of it. */
  readonly #update: UpdateLine;
  readonly #buttons: Buttons;
  /** The last line in its place: the buttons and the footer. */
  readonly #row: Component;
  /** What each of the buttons does. */
  #presses: (() => void)[] = [];
  /** A question of the window itself, with what each of its buttons does. Those of pi come first. */
  #own?: { question: Question; presses: (() => void)[] };
  /** The question that is shown. */
  #card?: Card;
  /** The questions beside the work that the user put aside. */
  readonly #cardsAside = new WeakSet<Question>();
  /** Hides its window. */
  #cardFloat?: OverlayHandle;
  /** The questions of the commander while they are open, and what hides them. */
  #form?: Form;
  #formFloat?: OverlayHandle;
  /** Whether the user put the form aside, and whether it was shown when the window was brought up to date last. */
  #formAside = false;
  #formWasShown = false;
  /** Before this time no key is taken, because an answer from the phone has just closed what the keys were for. */
  #deafUntil = 0;
  /** Counts down to the answer that a question gets without the user, if the user set that. */
  readonly #countdown = new Countdown();
  /** Reads what the user set for that. */
  readonly #unattended: () => Settings["unattended"] | undefined;
  /** Looks at the time that is left, as long as a question waits. */
  #counter?: NodeJS.Timeout;
  /** Tells whether the agents stand beside the conversation, in a window of this width or as it is now. */
  readonly #split: (width?: number) => boolean;
  /** Moves the line between the sides by some columns. */
  readonly #moveLine: (by: number) => void;
  /** When the key that closes the commander was pressed the first time. */
  #quitting = 0;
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
    this.#unattended = () => {
      try {
        return store.read().unattended;
      } catch {
        // With a mistake in the settings every question waits; the extension shows the mistake.
        return undefined;
      }
    };
    this.#tui = new Desk(terminal, false);
    this.#tui.touched = () => this.#used();
    this.#tui.outside = (event) => {
      // The wheel still scrolls the conversation behind a question. A click there is no answer, and nothing below may take it.
      if (this.#card) {
        // Nothing is lost when it is put aside.
        if (event.type === "click" && this.#besides) this.#putCardAside();
        return event.type !== "wheel";
      }
      if (this.#steps) {
        // The click and not the press, for the reason below.
        if (event.type === "click") {
          this.#steps.clickBeside();
          this.update();
        }
        return event.type !== "wheel";
      }
      if (this.#formShown) {
        // Nothing is lost: the form keeps what was filled in.
        if (event.type === "click") this.#putAside();
        return event.type !== "wheel";
      }
      if (!this.#whole || this.#float?.isHidden()) return false;
      // Not the press: the click that follows it would reach what stands below the window that is gone by then.
      if (event.type === "click") this.#closeAgent();
      return true;
    };
    this.#editor = new Editor(this.#tui, EDITOR, { paddingX: 1 });
    this.#editor.onSubmit = (text) => {
      if (!text.trim()) return;
      const command = typed(text);
      if (!command) {
        this.#editor.addToHistory(text);
        this.#actions.say(text);
      } else if ("command" in command) this.#run(command.command);
      else {
        // It stays there to be put right.
        this.#editor.setText(text);
        this.#refuse(command.problem);
      }
    };
    this.#editor.onChange = () => {
      if (this.#hint === undefined) return;
      this.#hint = undefined;
      this.update();
    };
    this.#editor.setAutocompleteProvider(new CommandList());
    this.#box = new Box(this.#editor, () => {
      if (!this.#atAgents) return;
      this.#atAgents = false;
      this.update();
    });
    this.#buttons = new Buttons([], (at) => this.#presses[at]?.(), false);
    this.#update = new UpdateLine(() => this.#actions.renew());
    this.#outdated = new Inset(this.#update, BAR - 1);
    this.#settings = new SettingsWindow(store, {
      use: (choice) => this.#actions.use(choice),
      switched: (name) => this.#actions.switched(name),
      restart: () => {
        this.#closeSteps();
        this.#actions.reload();
      },
      renewal: () => this.renewal,
      renew: () => this.#actions.renew(),
      close: () => this.#closeSteps(),
      height: this.#highest,
    });
    const status: Component = {
      // The agents have cards of their own beside the conversation, so only the space is named then.
      render: (width) => [stateLine(this.#talk.busy ? "working" : this.#talk.shortening ? "shortening" : undefined, this.#agentsWork, this.#wasSplit ? this.#talk.status.split(" · ")[0]! : this.#talk.status, width)],
      invalidate: () => {},
    };
    // What stands on a small block has an empty column of its own before its text.
    this.#status = new Inset(status, BAR - 1);
    // A hint takes the last line, so that the box does not move under the hands of the user.
    const hint = () => (this.#hint === undefined ? undefined : ` ${ink("yellow")(this.#hint)}`);
    this.#row = new Inset(new LastLine(this.#buttons, this.footer, hint), BAR - 1);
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
    this.#split = (width = terminal.columns) => width >= SPLIT_FROM;
    const conversation = new Transcript(talk, height, () => this.#wasSplit && this.#directed).view;
    const split = (width: number) => {
      const now = this.#split(width);
      // The window changed its width. What depends on it is made anew, but not in the middle of a drawing.
      if (now !== this.#wasSplit) queueMicrotask(() => this.update());
      return now;
    };
    const left = new VStack([{ component: conversation, grow: 1, basis: 0 }, this.#bottom]);
    this.#main = new Sides(left, divider, this.#agents, split, () => this.#share);
    this.#tui.addInputListener((data) => {
      this.#used();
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
    clearInterval(this.#ticker);
    clearInterval(this.#counter);
    this.#ticker = this.#counter = undefined;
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

  /** Lets the spinner and the blinking words move while somebody works. A window at rest is not drawn for nothing. */
  // TEST:ui.test.ts[spinner]
  #move(): void {
    const moves = this.#talk.busy || this.#talk.shortening || this.#agentsWork;
    if (moves === (this.#ticker !== undefined)) return;
    clearInterval(this.#ticker);
    // It must not hold the program open.
    this.#ticker = moves ? setInterval(() => this.#tui.requestRender(), TICK).unref() : undefined;
  }

  /** Brings the window up to date with the conversation. */
  update(): void {
    this.#move();
    const question = this.#onTop;
    if (this.#card?.question !== question) {
      this.#cardFloat?.hide();
      this.#card = question && new Card(question, (choice) => this.#answer(question, choice), this.#highest, undefined, question.beside === undefined ? undefined : () => this.#putCardAside());
      this.#cardFloat = this.#card && this.#showFloat(this.#card, (most) => this.#card?.width(most) ?? most);
    }
    this.#updateForm();
    this.#count();
    const { renewal } = this;
    const open = this.#form && !this.#formShown ? this.#talk.asked.length : 0;
    const split = (this.#wasSplit = this.#split());
    const aside = this.#aside;
    const buttons: { label: string; hue?: Hue; press: () => void }[] = [
      ...(aside.length ? [{ label: `${aside.length > 1 ? `Decide ${aside.length} questions` : `Decide: ${aside[0]!.title}`} (Ctrl+G)`, hue: "yellow" as const, press: () => this.#openCards() }] : []),
      ...(open ? [{ label: `${open > 1 ? `Answer ${open} questions` : "Answer the question"}${aside.length ? "" : " (Ctrl+G)"}`, hue: "violet" as const, press: () => this.#openForm() }] : []),
      ...(this.#talk.busy ? [{ label: "Stop (Esc)", hue: "red" as const, press: () => this.#actions.stop() }] : []),
      ...(this.#exchanges.length && !split ? [{ label: "Agents (Ctrl+T)", press: () => this.#goToAgents() }] : []),
    ];
    this.#buttons.labels = buttons.map(({ label }) => label);
    this.#buttons.hues = buttons.map(({ hue }) => hue);
    this.#presses = buttons.map(({ press }) => press);
    this.#bottom.clear();
    // The newest text must not touch the line with the state.
    this.#bottom.addChild(new Spacer(1));
    this.#bottom.addChild(this.#status);
    this.#update.renewal = renewal;
    if (renewal) {
      // Its word must not touch the one of the state.
      this.#bottom.addChild(new Spacer(1));
      this.#bottom.addChild(this.#outdated);
    }
    this.#bottom.addChild(this.#box);
    this.#bottom.addChild(this.#row);
    if (!this.#exchanges.length) this.#atAgents = false;
    const keys = this.#atAgents;
    this.#head.label = split ? undefined : "Back (Esc)";
    const hint = !keys ? "Click one to read everything (Ctrl+T)" : `The arrows choose, Enter opens${split ? ", Shift+←→ moves the line" : ""}`;
    // Without an agent there is nothing to click.
    this.#head.text = () => bold("Agents") + (this.#exchanges.length ? `  ${grey(hint)}` : "");
    // A question floats above whatever is shown and gets the keys.
    const steps = this.#card ? undefined : this.#steps;
    const form = this.#formShown ? this.#form : undefined;
    const floats = this.#whole !== undefined && !this.#steps && !this.#card && !form;
    if (this.#whole) {
      const { order } = this.#cards;
      this.#whole.place = `${order.indexOf(this.#whole.exchange.agent.task) + 1} of ${order.length}`;
    }
    // Before the keys are given to somebody: hiding and showing gives them away, too.
    this.#float?.setHidden(!floats);
    // Hidden behind a question, too: a click beside the question must not press anything there.
    this.#stepsFloat?.setHidden(!steps);
    this.#formFloat?.setHidden(!form);
    this.#tui.setLayoutRoot(keys && !split ? this.#agents : this.#main);
    this.#tui.setFocus(this.#card ?? steps ?? form ?? (floats ? this.#whole! : keys ? this.#cards : this.#editor));
    this.#tui.requestRender();
    this.#actions.shown();
  }

  /**
   * Shows how long the question on top still waits for the user, and tells how long that is. Only what is on top counts: below it nobody
   * could read what is about to happen. A confirmation of the window itself does not, because the user has just begun something there (owner's
   * decision of 2027-01-01), nor does a form or a question that the user put aside, or one that was agreed to without them once already.
   *
   * @returns the seconds that are left, how long it was to wait, and how it is answered then; undefined when it waits for good
   */
  // TEST:ui.test.ts[unattended, once]
  #count(): { left: number; whole: number; go: () => void } | undefined {
    const card = this.#card?.question === this.#own?.question ? undefined : this.#card;
    const form = this.#formShown ? this.#form : undefined;
    // It is looked at also while nothing is counted: the user may switch it on in another window.
    if (card || form) this.#counter ??= setInterval(() => this.#countOn(), COUNT_EVERY).unref();
    else {
      clearInterval(this.#counter);
      this.#counter = undefined;
    }
    const set = (card || form) && this.#unattended()?.[card ? "confirmations" : "form"];
    const wait = set && card ? shownFor(set, alwaysShown(card.question.title)) : set;
    const at = card && !(onlyOnce(card.question.title) && this.#actions.waits(card.question)) ? agreesAt(card.question) : undefined;
    const about = card ? (at === undefined ? undefined : card.question) : form && this.#talk.asked;
    const left = this.#countdown.look(about, wait || { on: false, seconds: 0 });
    const anew = "A key or the mouse starts the time anew.";
    const text = (what: string) => (left === undefined ? undefined : `${what} in ${clock(left)}. ${anew}`);
    if (card) card.counts = text(`Without you: "${card.question.choices[at ?? 0]!.label}"`);
    if (form) form.counts = text(form.undecided ? "Without you the commander decides" : "Without you the recommended answers are sent");
    if (left === undefined || !wait) return undefined;
    const whole = wait.seconds;
    return { left, whole, go: () => (card ? this.#actions.answer(card.question, at!, whole) : form!.sendAlone(whole)) };
  }

  /** Looks at the time that is left and answers when there is none. */
  #countOn(): void {
    const count = this.#count();
    if (count?.left === 0) return count.go();
    if (count) this.#tui.requestRender();
    // A key may have started the time anew, or the user changed it in the settings.
    this.#actions.shown();
  }

  /**
   * The question that is shown, if any: first one for which the commander stands still, then one of the window itself, which the user has
   * just begun, and then one beside the work that the user did not put aside.
   */
  // TEST:ui.test.ts[beside]
  get #onTop(): Question | undefined {
    const { questions } = this.#talk;
    return questions.find(({ beside }) => beside === undefined) ?? this.#own?.question ?? questions.find((each) => !this.#cardsAside.has(each));
  }

  /** The questions that the user put aside, the oldest first. */
  get #aside(): Question[] {
    return this.#talk.questions.filter((each) => this.#cardsAside.has(each));
  }

  /**
   * Tells whether the user put a question aside.
   *
   * @param question - the question
   */
  // TEST:ui.test.ts[beside]
  isAside(question: Question): boolean {
    return this.#cardsAside.has(question);
  }

  /** Whether the question that is shown is one beside the work. */
  get #besides(): boolean {
    return this.#card?.question.beside !== undefined;
  }

  /** Puts the question that is shown aside. A button below the box brings it back. */
  #putCardAside(): void {
    if (this.#card) this.#cardsAside.add(this.#card.question);
    this.update();
    this.#actions.turned();
  }

  /** Shows the questions again that were put aside, one after the other. */
  #openCards(): void {
    for (const each of this.#aside) this.#cardsAside.delete(each);
    this.update();
    this.#card?.ready();
    this.#actions.turned();
  }

  /** Whether the form is to be seen. The questions of the program and the settings cover it until they are gone. */
  get #formShown(): boolean {
    return this.#form !== undefined && !this.#formAside && !this.#card && !this.#steps;
  }

  /** Opens the form for new questions of the commander and closes it when none is left. */
  // TEST:ui.test.ts[form]
  #updateForm(): void {
    const { asked } = this.#talk;
    if (!asked.length) {
      this.#formFloat?.hide();
      this.#form = this.#formFloat = undefined;
    } else {
      if (!this.#form) {
        const send = (text: string, own: string, alone?: number) => {
          this.#actions.ended(this.#talk.asked, { how: alone === undefined ? "computer" : "alone" });
          this.#talk.asked = [];
          this.#actions.say(text, own);
        };
        this.#form = new Form({ send, later: () => this.#putAside() }, this.#highest);
        this.#formFloat = this.#showFloat(this.#form, (most) => most);
      }
      if (this.#form.take(asked)) this.#formAside = false;
    }
    const shown = this.#formShown;
    // It comes up below something that was just closed, perhaps with a key that is pressed once more.
    if (shown && !this.#formWasShown) this.#form!.arm();
    this.#formWasShown = shown;
  }

  /**
   * Everything that waits for the user, in the order in which {@link update} shows it: what is on top comes first, and only that is
   * counted down for. What the user put aside comes last. New questions open the form in {@link update}, so this is right only after it.
   */
  // TEST:ui.test.ts[phone]
  get asks(): Ask[] {
    const { questions, asked } = this.#talk;
    const besides = questions.filter(({ beside }) => beside !== undefined).map((about) => ({ kind: "card" as const, about, aside: this.#cardsAside.has(about) }));
    const form: Ask[] = asked.length ? [{ kind: "form", about: asked, aside: this.#formAside }] : [];
    const asks: Ask[] = [
      ...questions.filter(({ beside }) => beside === undefined).map((about) => ({ kind: "card" as const, about })),
      ...(this.#own ? [{ kind: "local" as const, about: this.#own.question }] : []),
      ...besides.filter(({ aside }) => !aside),
      ...(this.#formAside ? [] : form),
      ...besides.filter(({ aside }) => aside),
      ...(this.#formAside ? form : []),
    ];
    const [top] = asks;
    const { ends } = this.#countdown;
    if (top && top.kind !== "local" && ends !== undefined) {
      top.answersAt = ends;
      if (top.kind === "card") top.answersWith = agreesAt(top.about);
    }
    return asks;
  }

  /**
   * The title of the question that the window waits with, if any, in the order of {@link asks}. One of pi or of the
   * window itself always counts: its card has the keys, and a text that came now would answer it. What the user has put aside, a question
   * beside the work or the form, does not: the box is free then, and a text for it must not be held back. What only covers the form for a
   * moment changes nothing. New questions open the form in {@link update}, so this is right only after it.
   */
  // TEST:ui.test.ts[form, confirmation]
  get waitsFor(): string | undefined {
    return this.#onTop?.title ?? (this.#formAside ? undefined : this.#talk.asked[0]?.question);
  }

  /**
   * Has the keys rest for a moment, because a phone answers what is on top. Enter would send the draft in the box otherwise, and Escape
   * stop the commander, when somebody here was just about to answer.
   */
  // TEST:ui.test.ts[reply]
  restKeys(): void {
    if (this.#card || this.#formShown) this.#deafUntil = performance.now() + ARM_AFTER;
  }

  /** Notes that the user is at this window, by a key or the mouse. */
  // TEST:ui.test.ts[unattended, looked for]
  #used(): void {
    this.#countdown.restart();
    const now = Date.now();
    const back = Math.abs(now - this.#usedAt) >= BREAK;
    this.#usedAt = now;
    if (back) this.#actions.returned();
  }

  /** Starts the time of what is on top anew, because the user is at the phone. */
  // TEST:ui.test.ts[reply]
  touch(): void {
    this.#countdown.restart();
    this.update();
  }

  /** Puts the form aside. A button below the box brings it back. */
  #putAside(): void {
    this.#formAside = true;
    this.update();
    this.#actions.turned();
  }

  /** Shows the form again. The user asked for it, so it takes keys at once. */
  #openForm(): void {
    this.#formAside = false;
    this.#formWasShown = this.#formShown;
    this.update();
    this.#actions.turned();
  }

  /**
   * Takes the agents of the space.
   *
   * @param exchanges - the most urgent first
   */
  // TEST:ui.test.ts[agents]
  set exchanges(exchanges: Exchange[]) {
    this.#exchanges = exchanges;
    this.#agentsWork = exchanges.some(({ agent }) => agent.state === "working");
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
        bringBack: () => {
          const { task } = this.#whole!.exchange.agent;
          // What comes of it is said in the conversation, which the window covers.
          this.#closeAgent();
          this.#actions.bringBack(task);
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
   * Takes the list of models of pi for the settings.
   *
   * @param models - as `provider/id`
   */
  setModels(models: string[]): void {
    this.#settings.setModels(models);
    this.#tui.requestRender();
  }

  /**
   * Shows a line in the settings.
   *
   * @param text - the line
   * @param tone - whether it tells of a mistake
   */
  tell(text: string, tone: NoticeTone): void {
    this.#settings.tell(text, tone);
    this.#tui.requestRender();
  }

  /** Does what a command of the box says. */
  // TEST:ui.test.ts[commands]
  #run(command: Command): void {
    const { busy, shortening } = this.#talk;
    const working = this.#exchanges.filter(({ agent }) => agent.state === "working").map(({ agent }) => `${agent.role} ${agent.task}`);
    if (command === "setting") return this.#showSettings();
    if (command === "preset") {
      const problem = this.#settings.openPresets();
      return problem === undefined ? this.#showSteps(this.#settings) : this.#refuse(problem);
    }
    if (command === "stop") {
      const open = this.#talk.questions.filter(({ beside }) => beside !== undefined).map(({ title }) => `"${title}"`);
      if (!working.length && !open.length) {
        const stopped = this.#actions.takeBack();
        if (!busy) this.#refuse("Nothing is at work.");
        else if (!stopped) this.#actions.stop();
        return;
      }
      const all = [...(busy ? ["the commander"] : []), ...working].join(", ");
      const notes = [
        ...(all ? [`This interrupts ${all}. Changes that were made stay, and everyone can go on later.`] : []),
        // Only our extension can take them back, and it does that when everything stops.
        ...(open.length ? [`Questions that are closed without an answer: ${open.join(", ")}.`] : []),
      ];
      return this.#ask("Stop all work?", notes.join("\n"), "Stop all", () => this.#actions.stopAll());
    }
    if (shortening) return this.#refuse("Wait until the conversation is shortened.");
    if (command === "compact") return busy ? this.#refuse("The commander is at work. Wait until it is done, or stop it with Escape.") : this.#actions.shorten();
    /** Leaves this conversation, after a question when something is at work in it. */
    const leave = (title: string, label: string, go: () => void) => {
      const leaving = () => {
        this.#directed = this.#anyAtWork();
        go();
      };
      if (!this.#talk.busy && !working.length) return leaving();
      const notes = [
        ...(this.#talk.busy ? ["The commander is at work and will be interrupted."] : []),
        ...(working.length ? [`These agents go on, and the commander will still direct them: ${working.join(", ")}.`] : []),
      ];
      this.#ask(title, notes.join("\n"), label, leaving);
    };
    if (command === "new") return leave("Start a new conversation?", "Start", () => this.#actions.restart());
    const conversations = this.#actions.conversations();
    if (!conversations.length) return this.#refuse("There is no earlier conversation in this space.");
    this.#showSteps(
      new SessionsWindow(conversations, {
        take: (path) => leave("Go back to that conversation?", "Go back", () => this.#actions.resume(path)),
        close: () => this.#closeSteps(),
        height: this.#highest,
      }),
    );
  }

  /** Says why a command did nothing. */
  #refuse(why: string): void {
    this.#hint = why;
    this.update();
  }

  /** Has the user confirm something of the window itself. The harmless button is chosen at the start. */
  // TEST:ui.test.ts[confirmation]
  #ask(title: string, message: string, label: string, go: () => void): void {
    const choices = [label, "Cancel"].map((each) => ({ label: each, reply: {} }));
    this.#own = { question: { id: "", title, message, choices }, presses: [go, () => {}] };
    this.update();
    this.#actions.turned();
  }

  /** Takes the answer of the user to a question of pi or of the window itself. */
  #answer(question: Question, choice: number): void {
    const own = this.#own;
    if (question !== own?.question) return this.#actions.answer(question, choice);
    this.#actions.ended(question, { how: "computer" });
    this.#own = undefined;
    own.presses[choice]?.();
    this.update();
    // After the button did its work: it may have taken the questions of the commander away, too.
    this.#actions.turned();
  }

  #showSettings(): void {
    this.#settings.open();
    this.#showSteps(this.#settings);
    this.#actions.models();
  }

  /** Opens the settings or the list of conversations. */
  #showSteps(steps: Steps): void {
    this.#stepsFloat?.hide();
    this.#steps = steps;
    this.#stepsFloat = this.#showFloat(steps, (most) => most);
    this.update();
  }

  #closeSteps(): void {
    this.#stepsFloat?.hide();
    this.#stepsFloat = this.#steps = undefined;
    this.update();
  }

  /** Closes the commander at the second press. */
  #quit(): void {
    if (Date.now() - this.#quitting < PRESS_AGAIN) return this.#actions.quit();
    this.#quitting = Date.now();
    this.#talk.note("Press Ctrl+C again to close the commander.", "info");
    this.update();
  }

  /** The keys that work wherever the focus is. */
  #key(data: string): { consume: true } | undefined {
    if (isKeyRelease(data)) return undefined;
    if (performance.now() < this.#deafUntil) return { consume: true };
    const settings = matchesKey(data, Key.ctrl("o"));
    // Every other key belongs to what floats: Ctrl+D must not act on what is behind it.
    if (this.#besides && (matchesKey(data, Key.ctrl("c")) || matchesKey(data, Key.ctrl("g")))) this.#putCardAside();
    else if (this.#steps && !this.#card) {
      if (!matchesKey(data, Key.ctrl("c")) && !settings) return undefined;
      this.#closeSteps();
    } else if (settings && !this.#card) this.#showSettings();
    else if (this.#formShown) {
      if (!matchesKey(data, Key.ctrl("c")) && !matchesKey(data, Key.ctrl("g"))) return undefined;
      this.#putAside();
    } else if (!this.#card && this.#aside.length && matchesKey(data, Key.ctrl("g"))) this.#openCards();
    else if (this.#form && !this.#card && matchesKey(data, Key.ctrl("g"))) this.#openForm();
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
      } else this.#quit();
    } else if (matchesKey(data, Key.ctrl("d")) && !this.#card && !this.#editor.getText()) this.#actions.quit();
    else if (this.renewal && matchesKey(data, Key.ctrl("r"))) this.#actions.renew();
    // While a question is open Escape answers it.
    else if (matchesKey(data, Key.escape) && !this.#card && this.#talk.busy) this.#actions.stop();
    else return undefined;
    return { consume: true };
  }
}
