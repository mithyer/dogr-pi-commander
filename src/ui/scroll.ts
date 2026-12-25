// Scrolls a text inside of a floating window. The toolkit lays out its scroll views only below the root of the window and not in what
// floats above it.

import { Key, type TuiMouseEvent, type TuiMouseEventResult, matchesKey } from "@earendil-works/pi-tui";

/** Which part of a text is shown. {@link Scroll.lay} has to be called at every drawing, before anything else is asked. */
// TEST:agents.test.ts[window]
export class Scroll {
  /** The first line that is shown. Without one the end is shown, also while something is added. */
  #top?: number;
  /** The first line when the end is shown. */
  #end = 0;
  /** How many lines are shown, and how many of them the thumb of the scroll bar has. */
  #room = 1;
  #size = 1;

  /** @param top - the first line at the start; without one the end is shown */
  constructor(top?: number) {
    this.#top = top;
  }

  /** Whether there is more than fits. */
  get long(): boolean {
    return this.#end > 0;
  }

  /** The first line that is shown. */
  get top(): number {
    return Math.min(this.#top ?? this.#end, this.#end);
  }

  /**
   * Takes the sizes of this drawing.
   *
   * @param count - how many lines the text has
   * @param room - how many of them fit
   * @returns the first line to show
   */
  lay(count: number, room: number): number {
    this.#room = room;
    this.#end = Math.max(0, count - room);
    this.#size = Math.max(1, Math.round(room ** 2 / Math.max(1, count)));
    return this.top;
  }

  /** Tells whether the thumb of the scroll bar is beside a line, counted from the first one that is shown. */
  thumb(line: number): boolean {
    if (!this.long) return false;
    const from = Math.round((this.top / this.#end) * (this.#room - this.#size));
    return line >= from && line < from + this.#size;
  }

  /** Shows the text from another line on. At the end it follows again what is added. */
  to(top: number): void {
    this.#top = top >= this.#end ? undefined : Math.max(0, top);
  }

  /** Goes on by some lines, or back with a negative number. */
  by(lines: number): void {
    this.to(this.top + lines);
  }

  /** Shows the end again and follows it. */
  follow(): void {
    this.#top = undefined;
  }

  /**
   * Takes a key.
   *
   * @param data - what the terminal sent
   * @returns whether it was one that scrolls
   */
  key(data: string): boolean {
    const page = Math.max(1, this.#room - 2);
    if (matchesKey(data, Key.up)) this.by(-1);
    else if (matchesKey(data, Key.down)) this.by(1);
    else if (matchesKey(data, Key.pageUp)) this.by(-page);
    else if (matchesKey(data, Key.pageDown) || matchesKey(data, Key.space)) this.by(page);
    else if (matchesKey(data, Key.home)) this.to(0);
    else if (matchesKey(data, Key.end)) this.to(this.#end);
    else return false;
    return true;
  }

  /**
   * Takes the wheel anywhere, and the mouse on the scroll bar, which is the right side of the frame. Everything else is left to the
   * terminal, which selects text.
   *
   * @param event - what the mouse did
   * @param first - the line of the frame where the text begins
   */
  mouse(event: TuiMouseEvent, first: number): TuiMouseEventResult | undefined {
    const { type, button, x, y, width } = event;
    if (type === "wheel") {
      this.by(event.wheelDelta ?? 0);
      return { handled: true, render: true };
    }
    if (button !== "left" || !this.long) return undefined;
    const line = y - first;
    if (type === "press" ? x < width - 1 || line < 0 || line >= this.#room : type !== "drag") return undefined;
    this.to(Math.round((line / Math.max(1, this.#room - 1)) * this.#end));
    return { handled: true, capture: true };
  }
}
