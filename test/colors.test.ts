// The colors of the window, made from those of light, dark and pale themes.

import assert from "node:assert/strict";
import { test } from "node:test";
import { type RgbColor, type TerminalColors, rgbColor, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { block, contrast, ink, onBlock, pale, setTerminalColors, shades } from "../src/ui/colors.ts";

/** Reads a color such as "#0a141e". */
const hex = (text: string): RgbColor => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(text.slice(at, at + 2), 16)) as [number, number, number];
  return { r, g, b };
};
const color = ({ r, g, b }: RgbColor) => rgbColor(r, g, b);
const PALETTE = ["#262427", "#ff666d", "#b3e03a", "#ffc739", "#00cde8", "#a392e8", "#9deaf6", "#fcfcfa"].map(hex);
const theme = (background: string, foreground: string): TerminalColors => ({
  background: hex(background),
  foreground: hex(foreground),
  palette: [...PALETTE, ...PALETTE],
});

test("shades: everything can be read on every block, in a dark and in a light theme", () => {
  for (const told of [theme("#262427", "#fcfcfa"), theme("#faf6e8", "#283234"), { background: hex("#ffffff") }]) {
    const found = Object.entries(shades(told));
    for (const [hue, { ink, block }] of found) {
      assert.ok(block, hue);
      for (const [other, { block: below }] of found) assert.ok(contrast(ink, below!) >= 4.5, `${hue} on ${other}`);
      if (told.foreground) assert.ok(contrast(color(told.foreground), block) >= 4.5, `text on ${hue}`);
    }
  }
});

test("shades: a block gets paler in a theme whose text is hard to read anyway", () => {
  const told = theme("#262427", "#8a8a8a");
  const [text, below] = [color(told.foreground!), color(told.background!)];
  const plain = contrast(text, below);
  assert.ok(plain < 5);
  for (const { block } of Object.values(shades(told))) assert.ok(contrast(text, block!) >= Math.min(4.5, plain * 0.9));
});

test("block: a terminal that does not tell its background shows only the bar", (t) => {
  t.after(() => setTerminalColors({}));
  assert.equal(onBlock("red", "text"), "text");
  assert.deepEqual(block("red", ["text"], 10).map(stripTerminalSequences), ["┃ text    "]);
  assert.equal(setTerminalColors(theme("#262427", "#fcfcfa")), true);
  assert.equal(setTerminalColors(theme("#262427", "#fcfcfa")), false, "the same colors are no change");
  const [line] = block("red", ["a longer text"], 8);
  assert.equal(visibleWidth(line!), 8);
  // Behind a block inside of it, and behind a cut text, the outer one goes on.
  const begin = onBlock("red", "").replace("\x1b[49m", "");
  assert.ok(begin.length > 0);
  assert.equal(onBlock("red", `a${onBlock("blue", "b")}c\x1b[0md`).split(begin).length - 1, 3);
});

test("pale: the same word in a weaker color, or dim where the background is not known", (t) => {
  t.after(() => setTerminalColors({}));
  setTerminalColors({});
  assert.equal(pale("blue")("x"), `\x1b[2m${ink("blue")("x")}\x1b[22m`);
  setTerminalColors(theme("#262427", "#fcfcfa"));
  assert.notEqual(pale("blue")("x"), ink("blue")("x"));
  assert.ok(!pale("blue")("x").includes("\x1b[2m"));
  assert.equal(stripTerminalSequences(pale("blue")("x")), "x");
});
