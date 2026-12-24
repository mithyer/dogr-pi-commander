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
  TuiAltScreen,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  VStack,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { Choice } from "../roles.ts";
import { logo } from "./logo.ts";
import { ModelsPage, type NoticeTone, type Store } from "./models.ts";
import type { Entry, Question, Talk, Tone } from "./talk.ts";

/** How long a new question ignores keys and clicks, in milliseconds: somebody who was typing must not answer it by accident. */
const ARM_AFTER = 500;

/** How long the second press of a key counts that ends something, in milliseconds. */
const PRESS_AGAIN = 2000;

/** Colors of the terminal's own scheme, so that every theme of Dogr Desktop fits. */
const paint = (code: string) => (text: string) => `\x1b[${code}m${text}\x1b[0m`;
const bold = paint("1");
const dim = paint("2");
const inverse = paint("7");
const red = paint("31");
const yellow = paint("33");
const cyan = paint("36");
const TONES: Record<Tone, (text: string) => string> = { info: dim, warning: yellow, error: red };

const MARKDOWN: MarkdownTheme = {
  heading: bold,
  link: cyan,
  linkUrl: dim,
  code: cyan,
  codeBlock: (text) => text,
  codeBlockBorder: dim,
  quote: dim,
  quoteBorder: dim,
  hr: dim,
  listBullet: cyan,
  bold,
  italic: paint("3"),
  strikethrough: paint("9"),
  underline: paint("4"),
};

const EDITOR: EditorTheme = {
  borderColor: dim,
  selectList: { selectedPrefix: cyan, selectedText: inverse, description: dim, scrollInfo: dim, noMatch: dim },
};

/** What the buttons and keys do. */
export interface ScreenActions {
  /** The user sent a text. */
  say(text: string): void;
  /** Stops the run of the commander. */
  stop(): void;
  /** Starts a new conversation. */
  restart(): void;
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

/** A row of buttons, one below the other when they do not fit beside each other. */
export class Buttons implements Component {
  /** The button that Enter presses. */
  chosen = 0;
  labels: string[];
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
      lines[lines.length - 1] += this.#showsChosen && at === this.chosen ? inverse(text) : text;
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
    const inner = Math.max(1, width - 2);
    const lines = [
      ...wrapTextWithAnsi(bold(yellow(this.question.title)), inner),
      ...(this.question.message ? this.question.message.split("\n").flatMap((line) => wrapTextWithAnsi(line, inner)) : []),
      "",
      ...this.#buttons.render(inner),
      dim(truncateToWidth("Click, or choose with the arrows and press Enter. Esc takes the last one.", inner)),
    ];
    return lines.map((line) => truncateToWidth(`${yellow("┃")} ${line}`, width));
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
    const width = Math.max(1, event.width - 2);
    const top = this.render(event.width).length - this.#buttons.render(width).length - 1;
    return this.#buttons.handleMouse({ ...event, x: event.x - 2, y: event.y - top });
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
      // Steps stay together; everything else stands apart.
      if (before && !(before === "line" && entry.kind === "line")) lines.push("");
      lines.push(...this.#entry(entry, width));
      before = entry.kind;
    }
    if (!before) {
      const hint = "Say what you want to get done. The commander directs agents; it writes nothing itself.";
      lines.push(...wrapTextWithAnsi(dim(hint), width));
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
  switch (entry.kind) {
    case "user":
      return [bold(cyan("You")), ...entry.text.split("\n").flatMap((line) => marked("  ", line, width))];
    case "commander":
      return [bold("Commander"), ...new Markdown(entry.text, 2, 0, MARKDOWN).render(width)];
    case "plan":
      return [
        ...(entry.saw ? marked(`${cyan("│")} ${bold("Sees")}  `, entry.saw.replaceAll("\n", " "), width) : []),
        ...(entry.plan ? marked(`${cyan("│")} ${bold("Plan")}  `, entry.plan.replaceAll("\n", " "), width) : []),
      ];
    case "line":
      return marked(TONES[entry.tone]("· "), TONES[entry.tone](entry.text), width);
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
  /** Whether the models page is open. A question of the program covers it until it is answered. */
  #open = false;
  readonly #status: Component;
  readonly #buttons: Buttons;
  /** The question that is shown. */
  #card?: Card;
  /** Which button was pressed once and waits to be pressed again, and since when. */
  #armed?: { what: "new" | "quit"; at: number };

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
    // The buttons are Stop (only while the commander works), New and Models.
    this.#buttons = new Buttons(
      [],
      (at) => {
        const which = this.#talk.busy ? at : at + 1;
        if (which === 0) this.#actions.stop();
        else if (which === 1) this.#again("new");
        else this.#showPage(true);
      },
      false,
    );
    this.#page = new ModelsPage(store, {
      use: (choice) => this.#actions.use(choice),
      close: () => this.#showPage(false),
      height: () => terminal.rows,
    });
    this.#paged = new VStack([{ component: this.#page, grow: 1, basis: 0 }]);
    this.#status = {
      render: (width) => [dim(truncateToWidth(`${this.#talk.busy ? "working · " : ""}${this.#talk.status}`, width))],
      invalidate: () => {},
    };
    const conversation = new ScrollView(new Transcript(talk, () => terminal.rows), { follow: "end", primary: true, scrollbar: "auto" });
    this.#main = new VStack([{ component: conversation, grow: 1, basis: 0 }, this.#bottom]);
    this.#tui.addInputListener((data) => this.#key(data));
    this.update();
  }

  start(): void {
    this.#tui.start();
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
    this.#buttons.labels = [
      ...(this.#talk.busy ? ["Stop (Esc)"] : []),
      this.#pressed("new") ? "Press again to start over" : "New conversation (Ctrl+N)",
      "Models (Ctrl+O)",
    ];
    this.#bottom.clear();
    this.#bottom.addChild(this.#status);
    this.#bottom.addChild(this.#buttons);
    this.#bottom.addChild(this.#card ?? this.#editor);
    // A question has to be seen, so it covers the models page.
    const page = this.#open && !this.#card;
    this.#tui.setLayoutRoot(page ? this.#paged : this.#main);
    this.#tui.setFocus(page ? this.#page : (this.#card ?? this.#editor));
    this.#tui.requestRender();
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

  /** Opens the models page or goes back to the conversation. */
  #showPage(open: boolean): void {
    this.#open = open;
    if (open) {
      this.#page.open();
      this.#actions.models();
    }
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
    // On the models page every other key belongs to the page: Ctrl+D or Ctrl+N must not act on what is not seen.
    if (this.#open && !this.#card) {
      if (!matchesKey(data, Key.ctrl("c")) && !matchesKey(data, Key.ctrl("o"))) return undefined;
      this.#showPage(false);
    } else if (matchesKey(data, Key.ctrl("o")) && !this.#card) this.#showPage(true);
    else if (matchesKey(data, Key.ctrl("c"))) {
      if (!this.#card && this.#editor.getText()) {
        this.#editor.setText("");
        this.#tui.requestRender();
      } else this.#again("quit");
    } else if (matchesKey(data, Key.ctrl("d")) && !this.#card && !this.#editor.getText()) this.#actions.quit();
    else if (matchesKey(data, Key.ctrl("n"))) this.#again("new");
    // While a question is open Escape answers it.
    else if (matchesKey(data, Key.escape) && !this.#card && this.#talk.busy) this.#actions.stop();
    else return undefined;
    return { consume: true };
  }
}
