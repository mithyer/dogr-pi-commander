// A floating window that is worked through in steps: rows of buttons, fields to type in and lists to choose from. The settings and the
// list of earlier conversations are made of it. It keeps its size whatever a step holds.

import {
  type Component,
  type Focusable,
  Input,
  Key,
  matchesKey,
  truncateToWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { type Hue, bold, ink, inverse } from "./colors.ts";
import { CROSS, FRAME, buttonText, frame, onCross } from "./frame.ts";
import { linked } from "./links.ts";
import { wrapped } from "./text.ts";

/** How a notice of the window is drawn. */
export type NoticeTone = "info" | "error";

/** Something that can be pressed. */
export interface Button {
  label: string;
  /** `armed` names what waited for a second press before this one. */
  press: (armed?: string) => void;
  /** Drawn without a block or brackets: a row of a list or a cell of a table. Such buttons may stand right below each other. */
  plain?: boolean;
  /** Its color; without one a block is grey and a plain one has the color of the text. */
  hue?: Hue;
}

/**
 * A line with buttons: a text before and one behind them, and perhaps an explanation below, which moves into view with the line. Without a
 * button the keys pass over it; it keeps the count of the rows when its button comes and goes.
 */
interface Line {
  lead?: string;
  buttons: Button[];
  /** Is cut when there is no room for all of it. */
  tail?: string;
  below?: string;
}

/** One line of a step. */
export type Row = string | Line;

/** One step of the window: an overview, a form or a list to choose from. */
export interface View {
  /** Makes the first line. It is row 0 and stays where it is when the rest scrolls. */
  head: () => Line;
  /** Makes the other lines from the present state. */
  rows: (width: number) => Row[];
  /** Given when the buttons of the first line are tabs: which one is open, and what goes to another. `from` is the row the keys are on. */
  tabs?: { at: number; turn: (by: number, from: number) => void };
  /** Takes what is typed. */
  field?: Input;
  /** Whether the field is a search: then a change puts the keys on the first find, which is row 1. */
  searches?: boolean;
  /** Tells whether something was entered here that closing the window would lose. */
  unsaved?: () => boolean;
  /** Which row with buttons, and which button of it, the keys are on. */
  row: number;
  button: number;
}

/** A button of a list to choose from. */
export interface Option {
  label: string;
  value: string;
  /** Stands before the label in grey. The search does not look at it. */
  note?: string;
  /** Stands behind the label in grey. The search does not look at it. */
  tail?: string;
}

export const grey = ink("grey");
export const red = ink("red");
export const yellow = ink("yellow");
/** What waits for the second click beside the window. */
const BESIDE = "beside";

/** The title of a part of a step. */
export const heading = (text: string) => bold(ink("blue")(text));

/** The window. What it shows comes from the class that extends it. */
// TEST:settings.test.ts, sessions.test.ts
export abstract class Steps implements Component, Focusable {
  focused = false;
  readonly #title: string;
  /** Tells how many lines the window has, its frame included. */
  readonly #height: () => number;
  readonly #close: () => void;
  /** The steps that were entered; the last one is shown. */
  #views: View[] = [];
  #notice?: { text: string; tone: NoticeTone };
  /** What waits for the second press. */
  protected armed?: string;
  /** The first line that is shown below those that stay. */
  #top = 0;
  /** How many lines at the top stay where they are. */
  #fixed = 0;
  /** Whether the view moves with the keys. The wheel turns this off until the next key. */
  #follow = true;
  /** The width inside of the frame at the last drawing. */
  #width = 80;
  /** Where each button was drawn, counted from the first line inside of the frame as if nothing had scrolled. */
  #places: { line: number; from: number; to: number; row: number; button: number }[] = [];

  /**
   * @param title - stands in the frame
   * @param height - tells how many lines the window has, its frame included
   * @param close - closes the window
   */
  constructor(title: string, height: () => number, close: () => void) {
    this.#title = title;
    this.#height = height;
    this.#close = close;
  }

  /**
   * Shows a line about what just happened.
   *
   * @param text - the line
   * @param tone - whether it tells of a mistake
   */
  tell(text: string, tone: NoticeTone): void {
    this.#notice = { text, tone };
  }

  /** Begins anew with a step. */
  protected begin(view: View): void {
    this.#views = [view];
    this.#notice = undefined;
    this.armed = undefined;
    this.#top = 0;
    this.#follow = true;
  }

  /** Goes on to a further step. */
  protected enter(view: View): void {
    this.#views.push(view);
    this.#top = 0;
  }

  /** Goes one step back, and from the first one out of the window. */
  protected back(): void {
    this.#notice = undefined;
    this.armed = undefined;
    if (this.#views.length > 1) this.#views.pop();
    else this.#close();
  }

  /** The button of a further step that does the same as Escape. The first step has none: the cross of the frame closes the window. */
  protected get leave(): Button[] {
    return this.#views.length > 1 ? [{ label: "Back (Esc)", press: () => this.back() }] : [];
  }

  /** Closes the window after a click beside it. Such a click can be a slip, so what is not saved yet asks for a second one. */
  // TEST:settings.test.ts[beside], ui.test.ts[settings]
  clickBeside(): void {
    if (this.armed === BESIDE || !this.#views.some((view) => view.unsaved?.())) return this.#close();
    this.armed = BESIDE;
    this.tell("This is not saved yet. Click beside the window again to close it without saving.", "info");
  }

  /**
   * Makes a list to choose from, with a search.
   *
   * @param title - what is chosen
   * @param options - the list, or a line that says why there is none
   * @param take - gets the value of the chosen one
   * @param keep - when true, keeps this list on the stack so `take` can enter a follow-up step that Escape returns to
   */
  protected list(title: string, options: () => Option[] | string, take: (value: string) => void, keep = false): View {
    const filter = new Input({ prompt: "  > ", placeholder: "type to search", placeholderStyle: grey });
    return {
      // Row 0 leads back, where there is a way back; Enter has to take the first find.
      row: 1,
      button: 0,
      field: filter,
      searches: true,
      head: () => ({ lead: `${heading(title)}  `, buttons: this.leave }),
      rows: (width) => {
        const all = options();
        if (typeof all === "string") return [`  ${all}`];
        const words = filter.getValue().toLowerCase().split(/\s+/).filter(Boolean);
        const found = all.filter(({ label }) => words.every((word) => label.toLowerCase().includes(word)));
        return [
          ...filter.render(width),
          "",
          ...(found.length ? [] : [grey("  Nothing is called that.")]),
          ...found.map(({ label, value, note, tail }) => ({
            lead: `  ${note ? `${grey(note)}  ` : ""}`,
            ...(tail ? { tail: grey(`  ${tail}`) } : {}),
            buttons: [
              {
                label,
                plain: true,
                press: () => {
                  if (!keep) this.back();
                  take(value);
                },
              },
            ],
          })),
        ];
      },
    };
  }

  invalidate(): void {}

  render(width: number): string[] {
    const inner = (this.#width = Math.max(1, width - FRAME));
    const view = this.#view;
    const { rows, fixed } = this.#rows(view, inner);
    this.#settle(view, rows.filter((row) => typeof row !== "string"));
    const lines: string[] = [];
    this.#places = [];
    let pressable = -1;
    /** The line of the button the keys are on. */
    let focus = 0;
    /** The last line that belongs to that button. */
    let end = 0;
    const write = (text: string) => {
      // What goes on in the next line stays under the first.
      const indent = visibleWidth(text) > inner ? /^ */.exec(text)![0] : "";
      lines.push(...(visibleWidth(text) > inner ? wrapped(text.slice(indent.length), Math.max(1, inner - indent.length)).map((line) => indent + line) : [linked(text)]));
    };
    rows.forEach((row, index) => {
      if (index === fixed) this.#fixed = lines.length;
      if (typeof row === "string") return write(row);
      pressable++;
      const selected = pressable === view.row;
      if (selected) view.button = Math.max(0, Math.min(view.button, row.buttons.length - 1));
      let line = row.lead ?? "";
      let column = visibleWidth(line);
      row.buttons.forEach((button, at) => {
        const on = selected && at === view.button;
        const plain = () => (on ? inverse(button.label) : button.hue ? ink(button.hue)(button.label) : button.label);
        const whole = button.plain ? plain() : buttonText(button.label, button.hue, on);
        // What does not fit goes on in the next line.
        if (column + (at ? 1 : 0) + visibleWidth(whole) > inner && column > 4) {
          lines.push(truncateToWidth(line, inner));
          line = "    ";
          column = 4;
        } else if (at) {
          line += " ";
          column++;
        }
        const text = truncateToWidth(whole, Math.max(1, inner - column));
        const size = visibleWidth(text);
        this.#places.push({ line: lines.length, from: column, to: column + size, row: pressable, button: at });
        if (on) focus = lines.length;
        line += text;
        column += size;
      });
      lines.push(truncateToWidth(line + (row.tail ?? ""), inner, row.tail ? "…" : undefined));
      if (selected) end = focus;
      if (row.below) {
        write(row.below);
        if (selected) end = lines.length - 1;
      }
    });
    if (rows.length <= fixed) this.#fixed = lines.length;

    // The frame takes two lines. In a very low window at least one line has to scroll, or most of a step could not be reached.
    const height = Math.max(1, this.#height() - 2);
    const pinned = (this.#fixed = Math.min(this.#fixed, height - 1));
    const room = height - pinned;
    const long = lines.length - pinned;
    if (this.#follow && focus >= pinned) {
      const [first, last] = [focus - pinned, end - pinned];
      // The first buttons come with what stands above them.
      if (first < room && view.row <= 1) this.#top = 0;
      else if (first < this.#top) this.#top = first;
      // In a window that is too low for the whole explanation the button stays in sight.
      else if (last >= this.#top + room) this.#top = Math.min(first, last - room + 1);
    }
    this.#top = Math.max(0, Math.min(this.#top, long - room));
    const from = pinned + this.#top;
    const shown = [...lines.slice(0, pinned), ...lines.slice(from, from + room)];
    /** The scroll bar: how long its thumb is, and where it begins. */
    const size = Math.max(1, Math.round((room * room) / Math.max(1, long)));
    const start = pinned + Math.round((this.#top * (room - size)) / Math.max(1, long - room));
    const keys = view.tabs ? "Tab: next page · ↑↓←→ choose · Enter presses" : view.searches ? "Type to search · ↑↓ choose · Enter takes" : "↑↓←→ choose · Enter presses";
    const escape = this.#views.length > 1 ? "Esc goes back" : "Esc closes";
    return frame("blue", [...shown, ...Array.from({ length: height - shown.length }, () => "")], width, {
      title: bold(this.#title),
      end: CROSS,
      foot: grey(`${escape} · ${keys}`),
      footEnd: long > room ? grey(`${this.#top + 1}-${this.#top + room} of ${long}`) : undefined,
      thumb: (line) => long > room && line >= start && line < start + size,
    });
  }

  handleInput(data: string): void {
    const view = this.#view;
    const buttons = this.#rows(view, this.#width).rows.filter((row) => typeof row !== "string");
    this.#follow = true;
    /** Goes some rows up or down, around the ends. */
    const move = (by: number) => {
      const before = view.row;
      do view.row = (view.row + by + buttons.length) % buttons.length;
      while (!buttons[view.row]!.buttons.length && view.row !== before);
      // Up at the tabs the keys are on the one that is open.
      if (view.tabs && view.row === 0) view.button = view.tabs.at;
      else if (view.tabs && before === 0) view.button = 0;
      // The next key can come before the window is drawn again, and a row may have fewer buttons than the one before.
      else view.button = Math.max(0, Math.min(view.button, buttons[view.row]!.buttons.length - 1));
    };
    this.#settle(view, buttons);
    const across = buttons[view.row]?.buttons.length ?? 0;
    const [before, after] = [matchesKey(data, Key.left), matchesKey(data, Key.right)];
    const [previous, next] = [matchesKey(data, Key.shift("tab")), matchesKey(data, Key.tab)];
    if (matchesKey(data, Key.escape)) this.back();
    else if (view.tabs && (previous || next)) view.tabs.turn(next ? 1 : -1, view.row);
    else if (view.tabs && view.row === 0 && (before || after)) view.tabs.turn(after ? 1 : -1, 0);
    else if (matchesKey(data, Key.up) || previous) move(-1);
    else if (matchesKey(data, Key.down) || next) move(1);
    else if (matchesKey(data, Key.enter)) this.#press();
    // In a row with several buttons the arrows choose one; else they move the cursor of the field.
    else if (across > 1 && before) view.button = (view.button + across - 1) % across;
    else if (across > 1 && after) view.button = (view.button + 1) % across;
    else if (view.field) {
      const old = view.field.getValue();
      view.field.handleInput(data);
      if (view.field.getValue() !== old) {
        // The warning is gone with the notice, so the next click beside the window warns again.
        this.#notice = this.armed = undefined;
        if (view.searches) view.row = 1;
      }
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "wheel") {
      this.#follow = false;
      this.#top += event.wheelDelta ?? 0;
      return { handled: true, render: true };
    }
    if (onCross(event)) {
      this.#close();
      return { handled: true };
    }
    if (event.type !== "click" || event.button !== "left") return undefined;
    const [x, y] = [event.x - FRAME / 2, event.y - 1];
    const line = y < this.#fixed ? y : y + this.#top;
    const place = this.#places.find((each) => each.line === line && x >= each.from && x < each.to);
    if (!place) return undefined;
    this.#view.row = place.row;
    this.#view.button = place.button;
    this.#follow = true;
    this.#press();
    return { handled: true, render: true };
  }

  /** Puts the keys on a row that is there and has a button, or on the first row when none has one. */
  #settle(view: View, buttons: Line[]): void {
    view.row = Math.max(0, Math.min(view.row, buttons.length - 1));
    if (buttons[view.row]?.buttons.length) return;
    const next = buttons.findIndex((row, at) => at > view.row && row.buttons.length);
    view.row = Math.max(0, next);
    view.button = view.tabs && view.row === 0 ? view.tabs.at : 0;
  }

  /** The step that is shown. */
  get #view(): View {
    return this.#views.at(-1)!;
  }

  /** All lines of a step, and how many of them stay when the rest scrolls. A mistake in a file is named instead of ending the program. */
  #rows(view: View, width: number): { rows: Row[]; fixed: number } {
    if (view.field) view.field.focused = this.focused;
    const notice = this.#notice ? [(this.#notice.tone === "error" ? red : yellow)(this.#notice.text), ""] : [];
    const top = [view.head(), "", ...notice];
    let rows: Row[];
    try {
      rows = view.rows(width);
    } catch (error) {
      rows = [red((error as Error).message)];
    }
    return { rows: [...top, ...rows], fixed: top.length };
  }

  /** Presses the button the keys are on. */
  #press(): void {
    const view = this.#view;
    const button = this.#rows(view, this.#width).rows.filter((row) => typeof row !== "string")[view.row]?.buttons[view.button];
    if (!button) return;
    // Every press ends the wait for a second one.
    const { armed } = this;
    this.armed = undefined;
    this.#notice = undefined;
    button.press(armed);
  }
}
