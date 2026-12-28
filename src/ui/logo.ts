// The picture at the head of the conversation: the stick of an arcade machine, which marks the commander in Dogr Desktop, too.

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { bold, ink } from "./colors.ts";
import { linked } from "./links.ts";

/** The stick, one letter per pixel (see {@link COLORS}). Two pixels above each other share one cell. */
const STICK = [
  "..rrrr........",
  ".rrwrrr.......",
  ".rrrrrr.......",
  ".rrrrrr.......",
  "..rrrr........",
  "....gg........",
  "....gg...yy...",
  ".....gg..yy...",
  "cccccccccccccc",
  "cccccccccccccc",
  "cccccccccccccc",
  ".cccccccccccc.",
];

/** The name in large letters, as high as the stick. */
const NAME = [
  "██████╗  ██████╗ ██████╗ ███╗   ███╗",
  "██╔══██╗██╔════╝ ██╔══██╗████╗ ████║",
  "██║  ██║██║  ███╗██████╔╝██╔████╔██║",
  "██║  ██║██║   ██║██╔══██╗██║╚██╔╝██║",
  "██████╔╝╚██████╔╝██║  ██║██║ ╚═╝ ██║",
  "╚═════╝  ╚═════╝ ╚═╝  ╚═╝╚═╝     ╚═╝",
];

/**
 * The color of each letter, as it follows the 3 of a text color or the 4 of a background. Red, yellow and cyan come from the scheme of
 * the terminal. The grey and the white are fixed: the scheme's own can be the same as its background.
 */
const COLORS: Record<string, string> = { r: "1", y: "3", c: "6", g: "8;5;244", w: "8;5;231" };

/** The columns between the stick and what stands beside it. */
const GAP = 3;

/** The columns that a text beside the stick needs to say something. */
const LEAST_TEXT = 20;

/** Below this height of the window the picture would push the text of the first lines out of it. */
const LEAST_ROWS = 15;

const grey = ink("grey");
const cyan = (text: string) => `\x1b[3${COLORS.c}m${text}\x1b[0m`;

/** The stick as lines of cells: the upper pixel is the text color of a half block, the lower one its background. */
const PICTURE = Array.from({ length: STICK.length / 2 }, (_, row) =>
  [...STICK[row * 2]!]
    .map((upper, column) => {
      const lower = STICK[row * 2 + 1]![column]!;
      if (upper === "." && lower === ".") return " ";
      if (upper === ".") return `\x1b[3${COLORS[lower]}m▄\x1b[0m`;
      if (lower === ".") return `\x1b[3${COLORS[upper]}m▀\x1b[0m`;
      return upper === lower ? `\x1b[3${COLORS[upper]}m█\x1b[0m` : `\x1b[3${COLORS[upper]};4${COLORS[lower]}m▀\x1b[0m`;
    })
    .join(""),
);

/**
 * Draws the head of the conversation, as large as the window allows: the stick and the name, the stick alone, or one line.
 *
 * @param about - what is said about this commander: its version, model and folder
 * @param width - the width of the window
 * @param rows - its height
 * @param plain - whether the terminal cannot draw half blocks without gaps, as that of macOS
 * @returns the lines, none wider than the window
 */
// TEST:logo.test.ts
export function logo(about: string[], width: number, rows: number, plain = false): string[] {
  const line = truncateToWidth([bold(ink("violet")("Commander")), ...about.map((text) => linked(grey(text)))].join(grey(" · ")), width);
  const beside = STICK[0]!.length + GAP;
  if (plain || rows < LEAST_ROWS || width < beside + LEAST_TEXT) return [line];
  const gap = " ".repeat(GAP);
  if (width >= beside + visibleWidth(NAME[0]!)) return [...PICTURE.map((cells, at) => cells + gap + cyan(NAME[at]!)), "", line];
  // The texts stand at the foot of the stick.
  const texts = [bold(ink("violet")("Commander")), ...about.map((text) => linked(grey(text)))].slice(0, PICTURE.length);
  const first = PICTURE.length - texts.length;
  return PICTURE.map((cells, at) => (at < first ? cells : cells + gap + truncateToWidth(texts[at - first]!, width - beside)));
}
