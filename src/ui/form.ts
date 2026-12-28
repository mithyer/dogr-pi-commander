// The form in which the user answers questions of the commander: a page for each question, its options as cards with what speaks for and
// against them, a line for an own answer, and a last page that shows all answers before they are sent.

import {
  type Component,
  type Focusable,
  Input,
  Key,
  matchesKey,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { type Answer, type Asked, type Option, answersText } from "../questions.ts";
import { Buttons } from "./buttons.ts";
import { type Hue, bold, green, grey, ink, red, yellow } from "./colors.ts";
import { CROSS, FRAME, frame, onCross, pill } from "./frame.ts";
import { Scroll } from "./scroll.ts";
import { marked, wrapped } from "./text.ts";

/** How long a form that opened by itself ignores keys and clicks, in milliseconds: somebody who was typing must not answer by accident. */
const ARM_AFTER = 500;

/** From this width on the pros and the cons stand beside each other. */
const COLUMNS_FROM = 56;

/** What the form does to the window. */
export interface FormActions {
  /**
   * Gives the commander the answers. `own` is what the user wrote in their own words; the rest of the text is from the commander.
   * `alone` tells how long the form waited in seconds when the user did not send it.
   */
  send(text: string, own: string, alone?: number): void;
  /** Puts the form aside. What was filled in stays. */
  later(): void;
}

/** One question with what is filled in. The rows are the options, then the own answer, then the button. */
interface Page {
  asked: Asked;
  /** The numbers of the chosen options. */
  picked: Set<number>;
  own: Input;
  /** Whether the own answer counts. A text stays there when an option is chosen instead. */
  ownCounts: boolean;
  /** The row the keys are on. */
  row: number;
  scroll: Scroll;
}

/** The text of a page, and which lines of it belong to something that can be clicked. */
interface Body {
  lines: string[];
  zones: { from: number; to: number }[];
}

/** The form in its floating window. */
// TEST:form.test.ts
export class Form implements Component, Focusable {
  focused = false;
  readonly #actions: FormActions;
  /** Tells how many lines the window may have. */
  readonly #height: () => number;
  readonly #now: () => number;
  #pages: Page[] = [];
  /** The page that is shown. Behind the last question of several comes the page with all answers. */
  #at = 0;
  /** Before this time nothing is taken. */
  #armedAt = 0;
  readonly #tabs = new Buttons([], (at) => this.#open(at));
  readonly #buttons = new Buttons([], (at) => (at ? this.#actions.later() : this.#next()));
  /** The place of the page with the answers in its text. */
  readonly #end = new Scroll(0);
  /** Whether the view moves with the keys. The wheel turns this off until the next key. */
  #follow = true;
  /** What was drawn last: the lines of the frame where the text and the buttons begin, how much of the text is shown, and the text. */
  #drawn = { first: 0, below: 0, room: 0, body: { lines: [], zones: [] } as Body };

  /**
   * @param actions - what the form does to the window
   * @param height - tells how many lines the window may have
   * @param now - the clock; only tests give another
   */
  constructor(actions: FormActions, height: () => number, now = Date.now) {
    this.#actions = actions;
    this.#height = height;
    this.#now = now;
  }

  /**
   * Takes the questions that are open. What is filled in stays for those that were there before.
   *
   * @param questions - the questions
   * @returns whether there is a new one
   */
  // TEST:form.test.ts[more questions]
  take(questions: Asked[]): boolean {
    const before = this.#pages;
    this.#pages = questions.map((asked) => before.find((page) => page.asked === asked) ?? blank(asked));
    const fresh = this.#pages.findIndex((page) => !before.includes(page));
    if (fresh < 0) {
      this.#at = Math.min(this.#at, this.#last);
      return false;
    }
    this.arm();
    // Somebody who answers another question at the moment stays there.
    const present = before[this.#at];
    const stays = present ? this.#pages.indexOf(present) : -1;
    this.#open(stays < 0 ? fresh : stays);
    return true;
  }

  /** What stands above the buttons while the form is about to be sent without the user. */
  counts?: string;

  /** Whether nothing is filled in and nothing recommended, so that the commander would have to decide everything. */
  get undecided(): boolean {
    return !this.#pages.some((page) => isAnswered(page) || page.asked.options.some(({ recommended }) => recommended));
  }

  /**
   * Sends the form although the user did not: what is filled in, and what is recommended where nothing is.
   *
   * @param seconds - how long it waited for the user
   */
  // TEST:form.test.ts[alone]
  sendAlone(seconds: number): void {
    const answers = this.#pages.map((page) =>
      isAnswered(page) ? answerOf(page) : { chosen: page.asked.options.filter(({ recommended }) => recommended).map(({ label }) => label) },
    );
    this.#send(answers, seconds);
  }

  /** Sends the answers, one for each page. */
  #send(answers: Answer[], alone?: number): void {
    const own = answers.map((answer) => answer.own ?? "").join("\n");
    this.#actions.send(answersText(this.#pages.map(({ asked }) => asked), answers, alone), own, alone);
  }

  /** Ignores keys and clicks for a moment, because the form comes up by itself. */
  arm(): void {
    this.#armedAt = this.#now() + ARM_AFTER;
  }

  render(width: number): string[] {
    const inner = Math.max(1, width - FRAME);
    const page = this.#page;
    const many = this.#pages.length > 1;
    this.#tabs.labels = [...this.#pages.map((each) => `${isAnswered(each) ? "✓ " : ""}${each.asked.topic}`), "Send"];
    this.#tabs.hues = this.#pages.map((each) => (isAnswered(each) ? "green" : undefined));
    this.#tabs.chosen = this.#at;
    const head = many ? [...this.#tabs.render(inner), ""] : [];
    this.#pages.forEach((each) => (each.own.focused = this.focused && each === page && each.row === each.asked.options.length));
    const bodies = [...this.#pages.map((each) => bodyOf(each, inner)), ...(many ? [this.#answers(inner)] : [])];
    const body = bodies[this.#at] ?? { lines: [], zones: [] };
    this.#buttons.labels = [this.#goOn(), "Later (Esc)"];
    this.#buttons.hues = [this.#pages.some(isAnswered) ? "green" : undefined];
    this.#buttons.chosen = !page || page.row > page.asked.options.length ? 0 : -1;
    const buttons = this.#buttons.render(inner);
    const counts = this.counts === undefined ? [] : wrapped(yellow(this.counts), inner);
    // All pages get the height of the longest, so that the window stands still. Besides the text there are the two edges and an empty line.
    const room = Math.max(1, Math.min(Math.max(...bodies.map(({ lines }) => lines.length)), this.#height() - head.length - counts.length - buttons.length - 3));
    const scroll = page?.scroll ?? this.#end;
    scroll.lay(body.lines.length, room);
    if (this.#follow && page) show(scroll, body.zones[page.row], page.row === 0, room);
    const { top } = scroll;
    this.#drawn = { first: 1 + head.length, below: head.length + room + 2 + counts.length, room, body };
    const text = body.lines.slice(top, top + room);
    const filled = [...text, ...Array.from({ length: room - text.length }, () => "")];
    return frame("violet", [...head, ...filled, "", ...counts, ...buttons], width, {
      title: bold(ink("violet")("The commander asks")),
      end: CROSS,
      foot: grey(this.#keys()),
      footEnd: scroll.long ? ink("violet")(`${top + 1}-${top + room} of ${body.lines.length}`) : undefined,
      thumb: (line) => line >= head.length && line < head.length + room && scroll.thumb(line - head.length),
    });
  }

  handleInput(data: string): void {
    if (this.#now() < this.#armedAt) return;
    this.#follow = true;
    if (matchesKey(data, Key.escape)) return this.#actions.later();
    if (matchesKey(data, Key.shift("tab"))) return this.#turn(-1);
    if (matchesKey(data, Key.tab)) return this.#turn(1);
    const page = this.#page;
    if (!page) {
      if (matchesKey(data, Key.enter)) this.#next();
      else if (matchesKey(data, Key.left)) this.#turn(-1);
      else this.#end.key(data);
      return;
    }
    const own = page.asked.options.length;
    const [left, right] = [matchesKey(data, Key.left), matchesKey(data, Key.right)];
    // The rows go around: options, own answer, button.
    if (matchesKey(data, Key.up)) page.row = (page.row + own + 1) % (own + 2);
    else if (matchesKey(data, Key.down)) page.row = (page.row + 1) % (own + 2);
    else if (matchesKey(data, Key.enter)) this.#enter(page);
    else if ((left || right) && !(page.row === own && page.own.getValue())) this.#turn(right ? 1 : -1);
    else if (page.row === own) write(page, data);
    else if (matchesKey(data, Key.space)) {
      if (page.row < own) pick(page, page.row);
    } else if (/^[1-9]$/.test(data) && Number(data) <= own) pick(page, (page.row = Number(data) - 1));
    // Whoever just begins to write means an own answer. A paste begins with a control sequence.
    else if (!/[\x00-\x1f\x7f]/.test(data) || data.startsWith("\x1b[200~")) write(page, data);
    else if (page.scroll.key(data)) this.#follow = false;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const scroll = this.#page?.scroll ?? this.#end;
    const { first, below, room, body } = this.#drawn;
    if (event.type === "click" && event.button === "left") {
      if (this.#now() < this.#armedAt) return { handled: true };
      if (onCross(event)) {
        this.#actions.later();
        return { handled: true };
      }
      this.#follow = true;
      const x = event.x - FRAME / 2;
      const pressed = this.#tabs.labels.length > 2 && event.y < first ? this.#tabs.handleMouse({ ...event, x, y: event.y - 1 }) : undefined;
      const done = pressed ?? this.#buttons.handleMouse({ ...event, x, y: event.y - below });
      if (done) return { ...done, render: true };
      const line = event.y - first;
      const row = line < 0 || line >= room ? -1 : body.zones.findIndex(({ from, to }) => line + scroll.top >= from && line + scroll.top < to);
      if (row < 0) return undefined;
      const page = this.#page;
      if (!page) this.#open(row);
      else {
        page.row = row;
        // A click never sends: the card is large and easily hit.
        if (row < page.asked.options.length) pick(page, row);
      }
      return { handled: true, render: true };
    }
    if (event.type === "wheel" || event.type === "drag") this.#follow = false;
    return scroll.mouse(event, first);
  }

  invalidate(): void {}

  /** The question that is shown; none on the page with the answers. */
  get #page(): Page | undefined {
    return this.#pages[this.#at];
  }

  /** The number of the last page. */
  get #last(): number {
    return this.#pages.length > 1 ? this.#pages.length : 0;
  }

  /** Shows a page. */
  #open(at: number): void {
    this.#at = Math.max(0, Math.min(at, this.#last));
    this.#follow = true;
  }

  /** Goes some pages on or back, around the ends. */
  #turn(by: number): void {
    this.#open((this.#at + by + this.#last + 1) % (this.#last + 1));
  }

  /** Does what Enter means on the row the keys are on. */
  #enter(page: Page): void {
    const own = page.asked.options.length;
    if (page.row < own) {
      pick(page, page.row);
      if (page.asked.several) return;
    } else if (page.row === own) {
      if (!page.own.getValue().trim()) return;
      counts(page);
    }
    this.#next();
  }

  /** Goes on to the next page, and from the last one sends the answers. */
  #next(): void {
    if (this.#at < this.#last) return this.#open(this.#at + 1);
    this.#send(this.#pages.map(answerOf));
  }

  /** What stands on the button that goes on. */
  #goOn(): string {
    if (this.#at < this.#last) return this.#at === this.#last - 1 ? "Look over the answers" : "Next question";
    if (this.#pages.length > 1) return "Send the answers";
    return this.#pages.some(isAnswered) ? "Send the answer" : "Let the commander decide";
  }

  /** What the keys do now. */
  #keys(): string {
    const pages = this.#pages.length > 1 ? " · Tab next page" : "";
    if (!this.#page) return `Enter sends${pages}`;
    if (this.#page.asked.several) return `↑↓ move · Space ticks · or just type${pages}`;
    return `↑↓ move · Enter takes it · or just type${pages}`;
  }

  /** The page that shows every answer. A click on one goes back to its question. */
  #answers(width: number): Body {
    const body: Body = { lines: [], zones: [] };
    this.#pages.forEach((page, at) => {
      const from = body.lines.length;
      const { chosen, own } = answerOf(page);
      const said = [...chosen, ...(own ? [own] : [])];
      body.lines.push(
        ...marked(grey(`${at + 1}. `), bold(page.asked.question), width),
        ...said.flatMap((each) => marked(green("   → "), green(each), width)),
        ...(said.length ? [] : marked(yellow("   → "), yellow("No answer. The commander decides."), width)),
        "",
      );
      body.zones.push({ from, to: body.lines.length - 1 });
    });
    body.lines.pop();
    return body;
  }
}

/** A question of which nothing is filled in. The keys begin at the option that is recommended. */
function blank(asked: Asked): Page {
  const own = new Input({ prompt: "", placeholder: "Write your answer here", placeholderStyle: grey });
  const row = Math.max(0, asked.options.findIndex(({ recommended }) => recommended));
  return { asked, picked: new Set(), own, ownCounts: false, row, scroll: new Scroll(0) };
}

/** Chooses an option. Where several go together a second time takes it back. */
function pick(page: Page, at: number): void {
  if (page.asked.several) {
    if (!page.picked.delete(at)) page.picked.add(at);
    return;
  }
  page.picked = new Set([at]);
  page.ownCounts = false;
}

/** Lets the own answer count, which takes the place of an option unless several go together. */
function counts(page: Page): void {
  page.ownCounts = true;
  if (!page.asked.several) page.picked.clear();
}

/** Gives a key to the line of the own answer. Moving in it does not make it count, only a change of the text does. */
function write(page: Page, data: string): void {
  page.row = page.asked.options.length;
  const before = page.own.getValue();
  page.own.handleInput(data);
  if (page.own.getValue() === before) return;
  if (page.own.getValue().trim()) counts(page);
  else page.ownCounts = false;
}

/** What is filled in on a page. */
function answerOf({ asked, picked, own, ownCounts }: Page): Answer {
  const chosen = asked.options.filter((_option, at) => picked.has(at)).map(({ label }) => label);
  return { chosen, ...(ownCounts ? { own: own.getValue().trim() } : {}) };
}

const isAnswered = (page: Page) => page.picked.size > 0 || page.ownCounts;

/** Moves a text so that the row the keys are on is seen. The first row brings what stands above it along. */
function show(scroll: Scroll, zone: { from: number; to: number } | undefined, first: boolean, room: number): void {
  if (!zone || !scroll.long) return;
  if (first && zone.to <= room) scroll.to(0);
  else if (zone.from < scroll.top || zone.to - zone.from > room) scroll.to(zone.from);
  else if (zone.to > scroll.top + room) scroll.to(zone.to - room);
}

/** Draws a question with its options and the line for an own answer. */
function bodyOf(page: Page, width: number): Body {
  const { question, background, several, options } = page.asked;
  const lines = wrapped(bold(question), width);
  if (background) lines.push(...wrapped(background, width));
  if (several) lines.push(grey("Several can be chosen."));
  lines.push("");
  const zones: Body["zones"] = [];
  const add = (card: string[]) => {
    zones.push({ from: lines.length, to: lines.length + card.length });
    lines.push(...card);
  };
  const marks = several ? ["■", "□"] : ["●", "○"];
  /** Draws one card: heavy where the keys are, green when it is chosen. */
  const card = (at: number, chosen: boolean, label: string, end: string | undefined, content: (width: number) => string[]) => {
    const on = page.row === at;
    const hue: Hue = chosen ? "green" : on ? "blue" : "grey";
    const mark = `${ink(hue)(chosen ? marks[0]! : marks[1]!)} ${at < options.length ? `${grey(`${at + 1}`)} ` : ""}`;
    const name = bold(chosen || on ? ink(hue)(label) : label);
    // A label must be read whole. One that does not fit into the edge stands below it.
    const fits = visibleWidth(mark + label) + (end ? visibleWidth(end) + 3 : 0) <= width - 6;
    const inner = Math.max(1, width - FRAME);
    const text = [...(fits ? [] : wrapped(name, inner)), ...content(inner)];
    add(frame(hue, text, width, { title: fits ? mark + name : mark.trimEnd(), end, heavy: on }));
  };
  options.forEach((option, at) =>
    card(at, page.picked.has(at), option.label, option.recommended ? pill("green", "Recommended") : undefined, (inner) => contentOf(option, inner)),
  );
  card(options.length, page.ownCounts, "In your own words", undefined, (inner) => page.own.render(inner));
  return { lines, zones };
}

/** Writes what an option means, what speaks for and against it, and why it is recommended. */
function contentOf({ what, pros, cons, recommended }: Option, width: number): string[] {
  const list = (texts: string[], mark: string, size: number) => texts.flatMap((each) => marked(mark, each, size));
  const both = width >= COLUMNS_FROM && pros.length > 0 && cons.length > 0;
  const half = both ? Math.floor((width - 3) / 2) : width;
  const [plus, minus] = [list(pros, green("+ "), half), list(cons, red("- "), half)];
  const points = both
    ? Array.from({ length: Math.max(plus.length, minus.length) }, (_none, at) => {
        const left = plus[at] ?? "";
        return `${left}${" ".repeat(Math.max(0, half - visibleWidth(left)))} ${grey("│")} ${minus[at] ?? ""}`;
      })
    : [...plus, ...minus];
  return [...wrapped(what, width), ...points, ...(recommended ? marked(`${bold(ink("violet")("Advice"))}  `, recommended, width) : [])];
}
