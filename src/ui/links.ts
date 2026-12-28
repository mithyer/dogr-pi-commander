// Marks the files and folders that a text of the window names as links, so that the terminal can open them.
//
// A terminal can look for paths by itself, but it sees only the screen: a path that goes on in the next line, stands right beside Chinese
// or is a file name alone is not found there. Here the whole text is known, and whether the file exists.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getCapabilities, hyperlink } from "@earendil-works/pi-tui";

/** The styles in a text that is drawn. */
const STYLES = /\x1b\[[0-9;:]*m/g;

/** The beginning of a mark for a link (OSC 8). */
const LINK = "\x1b]8;";

/**
 * How a text is taken apart to find a path in it, from large pieces to small ones. What is no path as a whole is taken apart further:
 * what stands in quotes, since only there a path can hold spaces; words; what of a word is ASCII, for a path with Chinese right beside
 * it; and the parts of `--out=a/b` or `main:a/b`.
 */
const PIECES = [/(?<=")[^"\n]+(?=")|(?<=')[^'\n]+(?=')/g, /[^\s"'`<>()[\]{}|*，。；：、！？（）《》「」『』【】“”‘’…]+/gu, /[!-~]+/g, /[^=:,;]+/g];

/** The step of {@link PIECES} that looks at words. */
const WORDS = 1;

/** Places where a look alone would ask another computer. */
const REMOTE = /^\/(?:\/|net\/|Network\/)/;

/** How long it is remembered whether a file exists, in milliseconds. What moves is drawn many times a second. */
const REMEMBER = 3000;

/** The most files that are remembered. */
const REMEMBERED = 1000;

/** Which files were looked for, when, and whether they were there. */
const looked = new Map<string, { at: number; there: boolean }>();

/** The folder that the paths of the conversation start from. */
let home = process.cwd();

/** One path in a text: where it stands and what it opens. */
interface Found {
  from: number;
  to: number;
  url: string;
}

/**
 * Sets the folder in which the commander works.
 *
 * @param folder - the folder; a path in the conversation that is not absolute starts there
 */
// TEST:links.test.ts[folder]
export function worksIn(folder: string): void {
  home = folder;
}

/** Tells whether a file or folder is there. */
function isThere(path: string): boolean {
  const known = looked.get(path);
  if (known && Date.now() - known.at < REMEMBER) return known.there;
  if (looked.size >= REMEMBERED) looked.clear();
  const there = existsSync(path);
  looked.set(path, { at: Date.now(), there });
  return there;
}

/**
 * Finds what a piece of a text opens.
 *
 * @param piece - the piece
 * @param folder - where a path that is not absolute starts
 * @returns the address and how much of the piece belongs to it; nothing when it names no file or folder that exists
 */
function opens(piece: string, folder: string): { url: string; length: number } | undefined {
  const named = piece.replace(/[.,:;!?]+$/, "");
  // The place in a file stays part of the link, but the system can open only the file.
  for (const path of new Set([named, named.replace(/(?::\d+){1,2}$|#L\d+(?:-L?\d+)?$/, "")])) {
    // A word alone, such as "test", is mostly no folder, although there may be one.
    if (!/[/.]/.test(path) || !/[\p{L}\p{N}]/u.test(path) || REMOTE.test(path)) continue;
    const full = path.startsWith("~/") ? join(homedir(), path.slice(2)) : isAbsolute(path) ? path : join(folder, path);
    if (isThere(full)) return { url: pathToFileURL(full).href, length: named.length };
  }
  return undefined;
}

/** Collects the paths in a part of a text. `at` is where the part begins and `step` the first of {@link PIECES} to use. */
function find(text: string, folder: string, found: Found[], at = 0, step = 0): void {
  const pieces = PIECES[step];
  if (!pieces || !/[/.]/.test(text)) return;
  let from = 0;
  for (const { 0: piece, index } of text.matchAll(pieces)) {
    find(text.slice(from, index), folder, found, at + from, step + 1);
    from = index + piece.length;
    // The end of a web address can look like a path of this computer.
    if (step >= WORDS && piece.includes("://")) continue;
    const hit = opens(piece, folder);
    if (hit) found.push({ from: at + index, to: at + index + hit.length, url: hit.url });
    else find(piece, folder, found, at + index, step + 1);
  }
  find(text.slice(from), folder, found, at + from, step + 1);
}

/**
 * Names the files and folders in a text of the conversation.
 *
 * @param text - the text, without styles
 * @returns their absolute paths, each once and in the order of the text
 */
// TEST:pictures.test.ts
export function filesIn(text: string): string[] {
  const found: Found[] = [];
  const all = opens(text.trim(), home);
  if (!all) find(text, home, found);
  return [...new Set((all ? [all] : found).map(({ url }) => fileURLToPath(url)))];
}

/**
 * Marks the files and folders in a text as links, before it is wrapped: only then a path that takes several lines is one link.
 *
 * @param text - the text; it may hold styles
 * @param folder - where paths that are not absolute start; the folder of the commander when left out
 * @param whole - whether all of the text may be one path, so that it can hold spaces
 * @returns the text, looking as before. It is unchanged where the terminal knows no links or the text has some already.
 */
// TEST:links.test.ts
export function linked(text: string, folder: string = home, whole = false): string {
  if (!/[/.]/.test(text) || text.includes(LINK) || !getCapabilities().hyperlinks) return text;
  const plain = text.replace(STYLES, "");
  const found: Found[] = [];
  const all = whole ? opens(plain, folder) : undefined;
  if (all) found.push({ from: 0, to: all.length, url: all.url });
  else find(plain, folder, found);
  if (!found.length) return text;
  /** Where each character of the plain text stands in the one with styles. */
  const places: number[] = [];
  let from = 0;
  for (const { 0: style, index } of [...text.matchAll(STYLES), { 0: "", index: text.length }]) {
    for (; from < index; from++) places.push(from);
    from += style.length;
  }
  let out = text;
  // From the end, so that the places before stay right.
  for (const { from, to, url } of found.reverse()) {
    const [start, end] = [places[from]!, places[to - 1]! + 1];
    out = out.slice(0, start) + hyperlink(out.slice(start, end), url) + out.slice(end);
  }
  return out;
}
