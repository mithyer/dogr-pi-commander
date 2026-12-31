// Frames with round corners, buttons and small labels: what the parts of the window are drawn with.

import { type Component, type TuiMouseEvent, type TuiMouseEventResult, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { type Hue, grey, hasBlocks, ink, inverse, onBlock } from "./colors.ts";

/** The columns that the sides of a frame take, with the space inside of them. */
export const FRAME = 4;

/** The lines of a frame: the two corners above, the two below, and what connects them. */
const ROUND = { top: "╭╮", bottom: "╰╯", across: "─", side: "│" };

/** The same for a frame that stands out. There are no round corners of this weight. */
const HEAVY = { top: "┏┓", bottom: "┗┛", across: "━", side: "┃" };

/** The thumb of every scroll bar. It fills its column, because many fonts draw a heavy line hardly wider than a thin one. */
const THUMB = "█";

/** Draws the thumb of a scroll bar of the toolkit, which is a heavy line there until the pointer is on it. */
// TEST:ui.test.ts[wheel]
export const thumbStyle = () => `\x1b[37m${THUMB}\x1b[39m`;

/** What a frame shows besides its lines. The texts may hold colors of their own. */
export interface FrameParts {
  /** Stands in the upper edge, at the left. It is cut when there is no room. */
  title?: string;
  /** Stands in the upper edge, at the right. It is left out when there is no room. */
  end?: string;
  /** Stands in the lower edge, at the left. */
  foot?: string;
  /** Stands in the lower edge, at the right. */
  footEnd?: string;
  /** Stands in the middle of the lower edge, in place of `foot` and `footEnd`. It is left out when it needs more than {@link middleRoom}. */
  footMiddle?: string;
  /** Draws the frame with heavy lines. */
  heavy?: boolean;
  /** Tells for a line whether the right side is heavy there, which makes a scroll bar of it. */
  thumb?: (line: number) => boolean;
}

/** Closes a floating window. It stands at the end of the upper edge. */
export const CROSS = "✕";

/**
 * Tells whether the mouse closes a floating window.
 *
 * @param event - what the mouse did, counted from the corner of the frame
 * @returns whether it clicked the cross; the columns beside it count, too
 */
// TEST:settings.test.ts[cross], agents.test.ts[window]
export const onCross = ({ type, button, x, y, width }: TuiMouseEvent): boolean => type === "click" && button === "left" && y === 0 && x >= width - 6;

/** Draws the upper or the lower edge with a text at each of its ends. */
function edge(paint: (text: string) => string, corners: string, across: string, width: number, start = "", end = ""): string {
  const room = width - 2;
  // A piece of the line stays visible, and beside a title the end leaves room for its first letters.
  const tail = end && visibleWidth(end) + (start ? 10 : 4) <= room ? ` ${end} ${paint(across)}` : "";
  const left = room - visibleWidth(tail) - 4;
  const head = start && left > 0 ? `${paint(across)} ${truncateToWidth(start, left, "…")} ` : "";
  const line = across.repeat(Math.max(0, room - visibleWidth(head) - visibleWidth(tail)));
  return `${paint(corners[0]!)}${head}${paint(line)}${tail}${paint(corners[1]!)}`;
}

/**
 * Tells how much room there is for a text in the middle of an edge.
 *
 * @param width - the width of the frame
 * @returns the columns of the text; a piece of the line, a space and the corner stay visible at each side of it
 */
export const middleRoom = (width: number): number => Math.max(0, width - 6);

/** Draws an edge with a text in its middle. A column that cannot be halved goes to the right of it. */
function middleEdge(paint: (text: string) => string, corners: string, across: string, width: number, middle: string): string {
  if (visibleWidth(middle) > middleRoom(width)) return edge(paint, corners, across, width);
  const line = width - 4 - visibleWidth(middle);
  const left = Math.floor(line / 2);
  return `${paint(corners[0]! + across.repeat(left))} ${middle} ${paint(across.repeat(line - left) + corners[1]!)}`;
}

/**
 * Draws a frame around lines.
 *
 * @param hue - the color of the frame
 * @param lines - the lines; each is cut or filled up to {@link FRAME} columns less than the frame has
 * @param width - the width of the frame
 * @param parts - what it shows besides
 * @returns two lines more than there were. Where not even a letter fits into a frame there is none.
 */
// TEST:frame.test.ts[frame, middle]
export function frame(hue: Hue, lines: string[], width: number, parts: FrameParts = {}): string[] {
  const inner = width - FRAME;
  if (inner < 1) return lines.map((line) => truncateToWidth(line, Math.max(1, width), ""));
  const { top, bottom, across, side } = parts.heavy ? HEAVY : ROUND;
  const paint = ink(hue);
  return [
    edge(paint, top, across, width, parts.title, parts.end),
    ...lines.map((line, at) => {
      const text = truncateToWidth(line, inner, "…");
      const right = paint(parts.thumb?.(at) ? THUMB : side);
      return `${paint(side)} ${text}${" ".repeat(Math.max(0, inner - visibleWidth(text)))} ${right}`;
    }),
    parts.footMiddle ? middleEdge(paint, bottom, across, width, parts.footMiddle) : edge(paint, bottom, across, width, parts.foot, parts.footEnd),
  ];
}

/** The key behind the text of a button, such as "(Ctrl+N)". */
const KEY = /\((?:Esc|Ctrl\+\w)[^)]*\)$/;

/**
 * Writes a button. It is a colored block; a terminal without blocks gets brackets, or a button could not be told from text.
 *
 * @param label - what stands on it; a key in brackets at its end is written in grey
 * @param hue - its color
 * @param chosen - whether Enter presses it
 * @returns the text
 */
// TEST:frame.test.ts[buttonText]
export function buttonText(label: string, hue: Hue = "grey", chosen = false): string {
  const [before, after] = hasBlocks() ? [" ", " "] : ["[ ", " ]"];
  if (chosen) return inverse(`${before}${label}${after}`);
  const text = hue === "grey" ? label.replace(KEY, grey) : ink(hue)(label);
  return onBlock(hue, `${before}${text}${after}`);
}

/**
 * Writes a word on a small block, such as the state of an agent.
 *
 * @param hue - its color
 * @param word - the word
 * @param write - makes the function that colors the word
 * @returns the text; without blocks only the color is left
 */
export const pill = (hue: Hue, word: string, write = ink) => (hasBlocks() ? onBlock(hue, ` ${write(hue)(word)} `) : write(hue)(word));

/** Below this width every column is needed for the text. */
const NARROW = 20;

/** Keeps a component away from the left and the right side of the window, so that its text begins where all other text does. */
// TEST:frame.test.ts[Inset]
export class Inset implements Component {
  readonly #child: Component;
  readonly #columns: number;

  /**
   * @param child - the component
   * @param columns - how many columns stay empty at each side
   */
  constructor(child: Component, columns: number) {
    this.#child = child;
    this.#columns = columns;
  }

  /** The empty columns at each side of a window of this width. */
  #by(width: number): number {
    return width < NARROW ? 0 : this.#columns;
  }

  render(width: number): string[] {
    const by = this.#by(width);
    return this.#child.render(width - 2 * by).map((line) => " ".repeat(by) + line);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const by = this.#by(event.width);
    return this.#child.handleMouse?.({ ...event, x: event.x - by, width: event.width - 2 * by });
  }

  invalidate(): void {
    this.#child.invalidate();
  }
}
