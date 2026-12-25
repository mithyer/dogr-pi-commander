// The window of the commander: the conversation, the state of the space, buttons, and a box for plain text. It has no commands.

import {
  type Component,
  Editor,
  type EditorTheme,
  isAppleTerminalSession,
  isKeyRelease,
  Key,
  Markdown,
  type MarkdownTheme,
  matchesKey,
  ProcessTerminal,
  ScrollView,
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
import {
  BAR,
  type Hue,
  SEAT_HUES,
  block,
  bold,
  ink,
  inverse,
  italic,
  onBlock,
  setTerminalColors,
  strikethrough,
  underline,
} from "./colors.ts";
import { VERSION } from "../version.ts";
import { logo } from "./logo.ts";
import { ModelsPage, type NoticeTone, type Part, type Store } from "./models.ts";
import type { Entry, Question, Sense, Talk } from "./talk.ts";

/** How long a new question ignores keys and clicks, in milliseconds: somebody who was typing must not answer it by accident. */
const ARM_AFTER = 500;

/** How long the second press of a key counts that ends something, in milliseconds. */
const PRESS_AGAIN = 2000;

/** How long the terminal has to tell its colors, in milliseconds. A later answer counts, too. */
const COLORS_WITHIN = 1000;

/** The least time between two questions for the colors of the terminal, in milliseconds. */
const COLORS_AGAIN = 2000;

const grey = ink("grey");

const MARKDOWN: MarkdownTheme = {
  heading: (text) => bold(ink("yellow")(text)),
  link: ink("blue"),
  linkUrl: grey,
  code: ink("cyan"),
  codeBlock: ink("green"),
  codeBlockBorder: grey,
  quote: grey,
  quoteBorder: grey,
  hr: grey,
  listBullet: ink("violet"),
  bold,
  italic,
  strikethrough,
  underline,
};

/** The box belongs to the user, so it has the color of the user's texts. */
const EDITOR: EditorTheme = {
  borderColor: ink("blue"),
  selectList: { selectedPrefix: ink("blue"), selectedText: inverse, description: grey, scrollInfo: grey, noMatch: grey },
};

/** The color of a piece of news. */
const SENSES: Record<Sense, Hue> = { good: "green", bad: "red", attention: "yellow", plain: "grey" };

/** The color of what an agent is doing, by the word in the state of the space. */
const STATES: Record<string, Hue> = {
  working: "blue",
  asks: "yellow",
  silent: "yellow",
  report: "green",
  error: "red",
  gone: "red",
};

/** A role or the number of a task, such as "coder" or "c1". */
const NAMES = /\b(?:(planner|coder|debugger)|([pcd])\d+)\b/g;
const OWNERS: Record<string, keyof typeof SEAT_HUES> = { p: "planner", c: "coder", d: "debugger" };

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

/**
 * Wraps a text behind a mark, so that further lines stand under the first.
 *
 * @param mark - what stands before the first line
 * @param text - the text
 * @param width - the width of the terminal
 * @returns the lines
 */
function marked(mark: string, text: string, width: number): string[] {
  const indent = " ".repeat(visibleWidth(mark));
  return wrapTextWithAnsi(text, Math.max(1, width - indent.length)).map((line, at) => truncateToWidth((at ? indent : mark) + line, width));
}

/**
 * Gives the names of agents in a text the color of their role.
 *
 * @param text - the text, without styles
 * @param rest - writes everything else
 * @returns the text
 */
// TEST:ui.test.ts[named]
export function named(text: string, rest: (text: string) => string = (same) => same): string {
  let out = "";
  let from = 0;
  for (const { 0: name, 1: role, 2: letter, index } of text.matchAll(NAMES)) {
    if (index > from) out += rest(text.slice(from, index));
    out += bold(ink(SEAT_HUES[(role ?? OWNERS[letter!]) as keyof typeof SEAT_HUES])(name));
    from = index + name.length;
  }
  return from < text.length ? out + rest(text.slice(from)) : out;
}

/** Draws the state of the space: its name, and each agent in the color of what it does. */
function stateLine(busy: boolean, status: string, width: number): string {
  const [space = "", ...agents] = status.split(" · ");
  const parts = agents.map((agent) => onBlock(STATES[agent.split(" ").at(-1)!] ?? "grey", ` ${named(agent)} `));
  return truncateToWidth([...(busy ? [onBlock("violet", ` ${ink("violet")("working")} `)] : []), grey(space), ...parts].join(" "), width);
}

/** A row of buttons, one below the other when they do not fit beside each other. */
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
    const texts = this.labels.map((label) => truncateToWidth(`[ ${label} ]`, width));
    const together = texts.reduce((sum, text) => sum + visibleWidth(text) + 1, -1);
    const stacked = together > width;
    this.#places = [];
    let column = 0;
    const lines: string[] = [""];
    texts.forEach((text, at) => {
      if (stacked && at) lines.push("");
      if (stacked) column = 0;
      else if (at) lines[0] += " ";
      if (!stacked && at) column++;
      const size = visibleWidth(text);
      this.#places.push({ y: lines.length - 1, from: column, to: column + size });
      column += size;
      lines[lines.length - 1] += this.#showsChosen && at === this.chosen ? inverse(text) : onBlock(this.hues[at] ?? "grey", text);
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

/** A question of the program with its buttons. It takes the place of the text box until it is answered. */
export class Card implements Component {
  readonly question: Question;
  readonly #buttons: Buttons;
  /** Before this time nothing is taken. */
  readonly #armedAt: number;
  readonly #answer: (choice: number) => void;
  readonly #now: () => number;

  constructor(question: Question, answer: (choice: number) => void, now = Date.now) {
    this.question = question;
    this.#answer = answer;
    this.#now = now;
    this.#armedAt = now() + ARM_AFTER;
    this.#buttons = new Buttons(question.choices.map(({ label }) => label), (at) => this.#choose(at));
    this.#buttons.chosen = question.choices.length - 1;
  }

  render(width: number): string[] {
    const inner = Math.max(1, width - BAR);
    const lines = [
      ...wrapTextWithAnsi(bold(ink("yellow")(this.question.title)), inner),
      ...(this.question.message ? this.question.message.split("\n").flatMap((line) => wrapTextWithAnsi(line, inner)) : []),
      "",
      ...this.#buttons.render(inner),
      grey(truncateToWidth("Click, or choose with the arrows and press Enter. Esc takes the last one.", inner)),
    ];
    return block("yellow", lines, width);
  }

  handleInput(data: string): void {
    const count = this.question.choices.length;
    if (matchesKey(data, Key.left) || matchesKey(data, Key.up)) this.#buttons.chosen = (this.#buttons.chosen + count - 1) % count;
    else if (matchesKey(data, Key.right) || matchesKey(data, Key.down) || matchesKey(data, Key.tab)) {
      this.#buttons.chosen = (this.#buttons.chosen + 1) % count;
    } else if (matchesKey(data, Key.enter)) this.#choose(this.#buttons.chosen);
    else if (matchesKey(data, Key.escape)) this.#choose(count - 1);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    // The buttons begin behind the bar and below the title and the message.
    const width = Math.max(1, event.width - BAR);
    const top = this.render(event.width).length - this.#buttons.render(width).length - 1;
    return this.#buttons.handleMouse({ ...event, x: event.x - BAR, y: event.y - top });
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
  /** The lines of each entry, for the text and width they were made from. */
  #drawn = new WeakMap<Entry, { of: string; lines: string[] }>();

  constructor(talk: Talk, rows: () => number) {
    this.#talk = talk;
    this.#rows = rows;
  }

  render(width: number): string[] {
    const lines = [...logo(this.#talk.about, width, this.#rows(), isAppleTerminalSession()), ""];
    let before: Entry["kind"] | undefined;
    for (const entry of this.#talk.entries) {
      // Steps stay together, and so does news; everything else stands apart.
      if (before && !(before === entry.kind && (before === "line" || before === "news"))) lines.push("");
      lines.push(...this.#entry(entry, width));
      before = entry.kind;
    }
    if (!before) {
      const hint = "Say what you want to get done. The commander directs agents; it writes nothing itself.";
      lines.push(...wrapTextWithAnsi(grey(hint), width));
    }
    return lines;
  }

  invalidate(): void {
    this.#drawn = new WeakMap();
  }

  #entry(entry: Entry, width: number): string[] {
    const of = JSON.stringify([width, entry]);
    const known = this.#drawn.get(entry);
    if (known?.of === of) return known.lines;
    const lines = draw(entry, width);
    this.#drawn.set(entry, { of, lines });
    return lines;
  }
}

/** Draws one entry of the conversation. */
function draw(entry: Entry, width: number): string[] {
  const inner = Math.max(1, width - BAR);
  /** A point of the plan behind its title. */
  const point = (title: string, text: string) =>
    text ? marked(`${bold(ink("violet")(title))}  `, named(text.replaceAll("\n", " ")), inner) : [];
  switch (entry.kind) {
    case "user":
      return block("blue", [bold(ink("blue")("You")), ...entry.text.split("\n").flatMap((line) => wrapTextWithAnsi(line, inner))], width);
    case "commander":
      return [bold(ink("violet")("Commander")), ...new Markdown(entry.text, 2, 0, MARKDOWN).render(width)];
    case "plan":
      return block("violet", [...point("Sees", entry.saw), ...point("Plan", entry.plan)], width);
    case "news":
      return block(SENSES[entry.sense], wrapTextWithAnsi(named(entry.text), inner), width);
    case "line": {
      if (entry.tone === "info") return marked(grey("› "), named(entry.text, grey), width);
      const hue = entry.tone === "error" ? "red" : "yellow";
      return block(hue, wrapTextWithAnsi(ink(hue)(entry.text), inner), width);
    }
  }
}

/** The whole window. */
export class Screen {
  readonly #talk: Talk;
  readonly #actions: ScreenActions;
  readonly #tui: TuiAltScreen;
  readonly #editor: Editor;
  /** What stands below the conversation. */
  readonly #bottom = new VStack();
  /** The conversation and what stands below it. */
  readonly #main: VStack;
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
  /** What each of the buttons does. */
  #presses: (() => void)[] = [];
  /** The question that is shown. */
  #card?: Card;
  /** Which button was pressed once and waits to be pressed again, and since when. */
  #armed?: { what: "new" | "quit"; at: number };
  /** When the terminal was asked for its colors; unknown when it does not tell them. */
  #asked?: number;

  constructor(talk: Talk, actions: ScreenActions, store: Store, terminal: Terminal = new ProcessTerminal()) {
    this.#talk = talk;
    this.#actions = actions;
    this.#tui = new TuiAltScreen(terminal, false);
    this.#editor = new Editor(this.#tui, EDITOR, { paddingX: 1 });
    this.#editor.onSubmit = (text) => {
      if (!text.trim()) return;
      this.#editor.addToHistory(text);
      this.#actions.say(text);
    };
    this.#buttons = new Buttons([], (at) => this.#presses[at]?.(), false);
    this.#outdated = {
      render: (width) => {
        const { version } = this.renewal!;
        const text = version === VERSION ? "The commander starts again to change its plugins." : `dgrm ${version} is installed. This window still runs ${VERSION}.`;
        return block("red", wrapTextWithAnsi(bold(ink("red")(text)), Math.max(1, width - BAR)), width);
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
    this.#paged = new VStack([{ component: this.#page, grow: 1, basis: 0 }]);
    this.#status = {
      render: (width) => [stateLine(this.#talk.busy, this.#talk.status, width)],
      invalidate: () => {},
    };
    const conversation = new ScrollView(new Transcript(talk, () => terminal.rows), { follow: "end", primary: true, scrollbar: "auto" });
    this.#main = new VStack([{ component: conversation, grow: 1, basis: 0 }, this.#bottom]);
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

  /** Brings the window up to date with the conversation. */
  update(): void {
    const question = this.#talk.questions[0];
    if (this.#card?.question !== question) {
      this.#card = question && new Card(question, (choice) => this.#actions.answer(question, choice));
    }
    const { step, version } = this.renewal ?? {};
    const renew = {
      offered: "Restart dgrm (Ctrl+R)",
      trying: `Trying dgrm ${version}...`,
      waiting: "Restarting when done (Ctrl+R to cancel)",
    };
    const again = this.#pressed("new");
    const buttons: { label: string; hue?: Hue; press: () => void }[] = [
      ...(step ? [{ label: renew[step], hue: "red" as const, press: () => this.#actions.renew() }] : []),
      ...(this.#talk.busy ? [{ label: "Stop (Esc)", hue: "red" as const, press: () => this.#actions.stop() }] : []),
      { label: again ? "Press again to start over" : "New conversation (Ctrl+N)", hue: again ? "yellow" : undefined, press: () => this.#again("new") },
      { label: "Models (Ctrl+O)", press: () => this.#showPage("models") },
      { label: "Plugins (Ctrl+P)", press: () => this.#showPage("plugins") },
    ];
    this.#buttons.labels = buttons.map(({ label }) => label);
    this.#buttons.hues = buttons.map(({ hue }) => hue);
    this.#presses = buttons.map(({ press }) => press);
    this.#bottom.clear();
    this.#bottom.addChild(this.#status);
    if (step) this.#bottom.addChild(this.#outdated);
    this.#bottom.addChild(this.#buttons);
    this.#bottom.addChild(this.#card ?? this.#editor);
    // A question has to be seen, so it covers the models page.
    const page = this.#open && !this.#card;
    this.#tui.setLayoutRoot(page ? this.#paged : this.#main);
    this.#tui.setFocus(page ? this.#page : (this.#card ?? this.#editor));
    this.#tui.requestRender();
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
      if (what === "new") this.#actions.restart();
      else this.#actions.quit();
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
