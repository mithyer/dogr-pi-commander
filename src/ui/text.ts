// How texts are written everywhere in the window of the commander.

import { Markdown, type MarkdownTheme, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { type Hue, SEAT_HUES, bold, ink, italic, strikethrough, underline } from "./colors.ts";
import { linked } from "./links.ts";

const grey = ink("grey");

/** How the texts of the commander and of its agents are drawn. */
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
 * Draws a text in Markdown, with the files and folders it names as links.
 *
 * @param text - the text
 * @param padding - the empty columns at both sides
 * @param width - the width of the terminal
 * @param folder - where paths that are not absolute start; the folder of the commander when left out
 * @returns the lines
 */
// TEST:links.test.ts[markdown]
export function markdown(text: string, padding: number, width: number, folder?: string): readonly string[] {
  /** Marks the paths in what a style draws. */
  const links = (style: (text: string) => string, whole = false) => (part: string) => linked(style(part), folder, whole);
  const { code, codeBlock, heading, linkUrl } = MARKDOWN;
  const theme = { ...MARKDOWN, code: links(code, true), codeBlock: links(codeBlock), heading: links(heading), linkUrl: links(linkUrl) };
  return new Markdown(text, padding, 0, theme, { color: links((same) => same) }).render(width);
}

/**
 * Wraps a text, with the files and folders it names as links.
 *
 * @param text - the text; it may hold styles
 * @param width - the columns there are
 * @param folder - where paths that are not absolute start; the folder of the commander when left out
 * @returns the lines
 */
// TEST:links.test.ts[wrapped]
export function wrapped(text: string, width: number, folder?: string): string[] {
  return wrapTextWithAnsi(linked(text, folder), width);
}

/**
 * Wraps a text behind a mark, so that further lines stand under the first.
 *
 * @param mark - what stands before the first line
 * @param text - the text
 * @param width - the width of the terminal
 * @param folder - where paths that are not absolute start; the folder of the commander when left out
 * @returns the lines
 */
export function marked(mark: string, text: string, width: number, folder?: string): string[] {
  const indent = " ".repeat(visibleWidth(mark));
  return wrapped(text, Math.max(1, width - indent.length), folder).map((line, at) => truncateToWidth((at ? indent : mark) + line, width));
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
