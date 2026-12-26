// A row of buttons that the mouse and the keys can press.

import { type Component, type TuiMouseEvent, type TuiMouseEventResult, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Hue } from "./colors.ts";
import { buttonText } from "./frame.ts";

/** A row of buttons, which goes on in the next line when they do not fit beside each other. */
// TEST:ui.test.ts[buttons]
export class Buttons implements Component {
  /** The button that Enter presses; -1 when the keys are somewhere else. */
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
