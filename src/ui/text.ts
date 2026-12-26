// How texts are written everywhere in the window of the commander.

import { type MarkdownTheme, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { type Hue, SEAT_HUES, bold, ink, italic, strikethrough, underline } from "./colors.ts";

const grey = ink("grey");

/** How the texts of the commander and of its agents are drawn. */
export const MARKDOWN: MarkdownTheme = {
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

/** The color of what an agent is doing, by the word in the state of the space. */
export const STATES: Record<string, Hue> = {
  working: "blue",
  asks: "yellow",
  silent: "yellow",
  unreported: "yellow",
  report: "green",
  error: "red",
  gone: "red",
};

/** A role or the number of a task, such as "coder" or "c1". */
const NAMES = /\b(?:(planner|coder|debugger)|([pcd])\d+)\b/g;
const OWNERS: Record<string, keyof typeof SEAT_HUES> = { p: "planner", c: "coder", d: "debugger" };

/**
 * Wraps a text behind a mark, so that further lines stand under the first.
 *
 * @param mark - what stands before the first line
 * @param text - the text
 * @param width - the width of the terminal
 * @returns the lines
 */
export function marked(mark: string, text: string, width: number): string[] {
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
