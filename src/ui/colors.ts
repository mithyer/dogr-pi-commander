// The colors of the window. They are made from what the terminal says about its own, so that they fit every theme, light or dark.

import {
  type Color,
  type TerminalColors,
  backgroundAnsi,
  colorToOkhsl,
  colorToRgb,
  foregroundAnsi,
  getCapabilities,
  indexedColor,
  mixColors,
  okhslColor,
  rgbColor,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";

/** The colors there are. */
export type Hue = "red" | "green" | "yellow" | "blue" | "violet" | "cyan" | "orange" | "pink" | "grey";

/**
 * Which of the sixteen colors of a terminal each one is, and what it looks like when the terminal does not tell. Two are not among the
 * sixteen: they are mixed from others, and the slot is only the nearest one.
 */
const HUES: Record<Hue, { slot: number; own: Color; of?: [Hue, Hue] }> = {
  red: { slot: 1, own: rgbColor(214, 77, 77) },
  green: { slot: 2, own: rgbColor(63, 163, 95) },
  yellow: { slot: 3, own: rgbColor(204, 153, 41) },
  blue: { slot: 4, own: rgbColor(66, 126, 214) },
  violet: { slot: 5, own: rgbColor(156, 96, 206) },
  cyan: { slot: 6, own: rgbColor(41, 158, 168) },
  orange: { slot: 11, own: rgbColor(209, 115, 59), of: ["red", "yellow"] },
  pink: { slot: 13, own: rgbColor(205, 87, 142), of: ["red", "violet"] },
  grey: { slot: 8, own: rgbColor(128, 128, 128) },
};

/** The color of the commander and of each role. Green, red and yellow say how something went, so no role has them. */
export const SEAT_HUES = { commander: "violet", planner: "cyan", coder: "orange", debugger: "pink" } as const;

/** How much of its color a block has at most; the rest is the background. */
const TINT = 0.18;

/** The share of its contrast that plain text keeps on a block, in a theme that has little of it. */
const KEPT = 0.9;

/** The contrast that colored text has at least, as the guidelines for the web count it. */
const LEAST_CONTRAST = 4.5;

/** How much of the background shows through the text that is pale for a moment. */
const PALE = 0.4;

/** What begins each color: as text, as pale text, and as the background of a block. A terminal that does not tell its background gets no blocks. */
let codes: Record<Hue, { ink: string; pale?: string; block?: string }> = make({});

/** How bright a color is, from 0 to 1. */
function brightness(color: Color): number {
  const { r, g, b } = colorToRgb(color);
  const part = (value: number) => (value <= 10.31 ? value / 3294.6 : ((value / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
}

/**
 * Tells how well two colors can be told apart.
 *
 * @param one - a color
 * @param other - another one
 * @returns from 1, the same brightness, to 21
 */
export function contrast(one: Color, other: Color): number {
  const [low, high] = [brightness(one), brightness(other)].sort((a, b) => a - b) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/** Makes a color lighter or darker until it can be read on all of the backgrounds, as far as that goes. */
function readable(color: Color, on: Color[]): Color {
  const { h, s, l } = colorToOkhsl(color);
  const step = brightness(on[0]!) < 0.18 ? 0.02 : -0.02;
  let found = color;
  for (let at = l; on.some((each) => contrast(found, each) < LEAST_CONTRAST); ) {
    at += step;
    if (at < 0 || at > 1) break;
    found = okhslColor(h, s, at);
  }
  return found;
}

/**
 * Makes the colors of the window.
 *
 * @param terminal - what the terminal said about its own
 * @returns each color as text and as the background of a block
 */
// TEST:colors.test.ts
export function shades({ background, foreground, palette }: TerminalColors): Record<Hue, { ink: Color; block?: Color }> {
  const names = Object.keys(HUES) as Hue[];
  const each = <T>(of: (hue: Hue) => T) => Object.fromEntries(names.map((hue) => [hue, of(hue)])) as Record<Hue, T>;
  if (!background) return each((hue) => ({ ink: indexedColor(HUES[hue].slot) }));
  const below = rgbColor(background.r, background.g, background.b);
  const text = foreground && rgbColor(foreground.r, foreground.g, foreground.b);
  const told = (hue: Hue): Color => {
    const { slot, own, of } = HUES[hue];
    // The grey of many themes is hardly another color than their background; half of the text's color always is.
    if (hue === "grey") return text ? mixColors(below, text, 0.5, "srgb") : own;
    if (of) return mixColors(told(of[0]), told(of[1]), 0.5, "srgb");
    const color = palette?.[slot];
    return color ? rgbColor(color.r, color.g, color.b) : own;
  };
  const base = each(told);
  const least = text ? Math.min(LEAST_CONTRAST, contrast(text, below) * KEPT) : 0;
  const blocks = each((hue) => {
    // Plain text stands on the blocks, too: a block gets paler until that can be read.
    for (let tint = TINT; tint > 0.02; tint -= 0.02) {
      const block = mixColors(below, base[hue], tint, "srgb");
      if (!text || contrast(text, block) >= least) return block;
    }
    return below;
  });
  return each((hue) => ({ ink: readable(base[hue], [below, ...names.map((other) => blocks[other])]), block: blocks[hue] }));
}

/** Turns the colors into what is written to the terminal. */
function make(terminal: TerminalColors): typeof codes {
  const mode = getCapabilities().trueColor ? "truecolor" : "256color";
  const found = Object.entries(shades(terminal)).map(([hue, { ink, block }]) => {
    const pale = block && foregroundAnsi(mixColors(ink, block, PALE, "srgb"), mode);
    return [hue, { ink: foregroundAnsi(ink, mode), pale, block: block && backgroundAnsi(block, mode) }];
  });
  return Object.fromEntries(found);
}

/**
 * Takes the colors of the terminal. Everything has to be drawn anew then.
 *
 * @param terminal - what the terminal said
 * @returns whether anything changed
 */
export function setTerminalColors(terminal: TerminalColors): boolean {
  const before = JSON.stringify(codes);
  codes = make(terminal);
  return JSON.stringify(codes) !== before;
}

/** The columns that the bar of a block takes. */
export const BAR = 2;

/** Makes a function that writes in a style. Only this style is ended, not a color or a block around the text. */
const style = (begin: number, end: number) => (text: string) => `\x1b[${begin}m${text}\x1b[${end}m`;
export const bold = style(1, 22);
export const dim = style(2, 22);
export const italic = style(3, 23);
export const underline = style(4, 24);
export const inverse = style(7, 27);
export const strikethrough = style(9, 29);

/**
 * Makes a function that writes in a color.
 *
 * @param hue - the color
 * @returns the function
 */
export const ink = (hue: Hue) => (text: string) => `${codes[hue].ink}${text}\x1b[39m`;

/**
 * Makes a function that writes in a color as if it were a little transparent, for a text on the block of the same color.
 *
 * @param hue - the color
 * @returns the function; when the terminal did not tell its background, it leaves the paling to the terminal
 */
// TEST:colors.test.ts[pale]
export const pale = (hue: Hue) => (text: string) => {
  const begin = codes[hue].pale;
  return begin ? `${begin}${text}\x1b[39m` : dim(ink(hue)(text));
};
export const red = ink("red");
export const green = ink("green");
export const yellow = ink("yellow");
export const blue = ink("blue");
export const violet = ink("violet");
export const cyan = ink("cyan");
export const grey = ink("grey");

/** Whether there are blocks: a terminal that does not tell its background gets none. */
export const hasBlocks = () => codes.grey.block !== undefined;

/**
 * Puts a colored background behind a text.
 *
 * @param hue - the color
 * @param text - the text; it may hold colors of its own
 * @returns the text, unchanged when the terminal did not tell its background
 */
export function onBlock(hue: Hue, text: string): string {
  const { block } = codes[hue];
  if (!block) return text;
  // A cut text ends every style, and a block inside of this one ends its background: this one goes on behind both.
  return `${block}${text.replace(/\x1b\[(?:0|49)m/g, (end) => (end === "\x1b[0m" ? end + block : block))}\x1b[49m`;
}

/**
 * Draws lines as a block over the whole width, with an empty line of it above and below them, as pi does. A terminal without blocks shows
 * a bar at the left in its place.
 *
 * @param hue - the color of the block
 * @param lines - the lines, each at most twice {@link BAR} columns narrower than the window
 * @param width - the width of the window
 * @returns the lines
 */
// TEST:ui.test.ts[blocks]
export function block(hue: Hue, lines: string[], width: number): string[] {
  const [mark, all] = hasBlocks() ? [" ".repeat(BAR), ["", ...lines, ""]] : [`${ink(hue)("┃")} `, lines];
  return all.map((line) => {
    const whole = truncateToWidth(mark + line, width);
    return onBlock(hue, whole + " ".repeat(Math.max(0, width - visibleWidth(whole))));
  });
}
