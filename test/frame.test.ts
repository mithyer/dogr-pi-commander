// Frames and buttons, with and without the colors of a terminal.

import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { setTerminalColors } from "../src/ui/colors.ts";
import { Inset, buttonText, frame, pill } from "../src/ui/frame.ts";

const plain = (lines: string[]) => lines.map(stripTerminalSequences);

test("frame: every line has the same width, and the texts of the edges give way", () => {
  const parts = { title: "a long title of an agent", end: "working", foot: "a hint that is long, too", footEnd: "2 of 5" };
  for (const width of [5, 9, 14, 24, 60]) {
    for (const line of frame("blue", ["short", "目录".repeat(30)], width, parts)) assert.equal(visibleWidth(line), width, `${width}`);
  }
  assert.deepEqual(plain(frame("blue", ["text"], 24, { title: "c1", end: "done" })), [
    "╭─ c1 ────────── done ─╮",
    "│ text                 │",
    "╰──────────────────────╯",
  ]);
  // The end goes first, then the title is cut.
  assert.equal(plain(frame("blue", [], 12, { title: "a long title", end: "working" }))[0], "╭─ a lon… ─╮");
});

test("middle: a text stands in the middle of the lower edge, or is left out", () => {
  const last = (width: number, more = {}) => plain(frame("blue", ["text"], width, { footMiddle: "done", ...more })).at(-1);
  assert.equal(last(20), "╰────── done ──────╯");
  assert.equal(last(21), "╰────── done ───────╯");
  assert.equal(last(20, { heavy: true }), "┗━━━━━━ done ━━━━━━┛");
  assert.equal(last(10), "╰─ done ─╯");
  assert.equal(last(9), "╰───────╯");
  for (let width = 5; width < 30; width++) assert.equal(visibleWidth(last(width)!), width, `${width}`);
});

test("frame: heavy lines and a scroll bar", () => {
  const lines = plain(frame("blue", ["a", "b"], 7, { heavy: true }));
  assert.deepEqual(lines, ["┏━━━━━┓", "┃ a   ┃", "┃ b   ┃", "┗━━━━━┛"]);
  assert.deepEqual(plain(frame("blue", ["a", "b"], 7, { thumb: (line) => line === 1 })).slice(1, 3), ["│ a   │", "│ b   █"]);
});

test("frame: without room for a letter there is only the text", () => {
  for (const line of frame("blue", ["text"], 3)) assert.ok(visibleWidth(line) <= 3);
});

test("buttonText: brackets show a button where there are no blocks", (t) => {
  setTerminalColors({} as any);
  assert.equal(stripTerminalSequences(buttonText("Models (Ctrl+O)")), "[ Models (Ctrl+O) ]");
  assert.equal(stripTerminalSequences(pill("green", "done")), "done");
  setTerminalColors({ background: { r: 0, g: 0, b: 0 } } as any);
  t.after(() => setTerminalColors({} as any));
  assert.equal(stripTerminalSequences(buttonText("Models (Ctrl+O)")), " Models (Ctrl+O) ");
  assert.equal(stripTerminalSequences(pill("green", "done")), " done ");
});

test("Inset: the child is moved away from the sides, and so is the mouse", () => {
  const clicks: [number, number][] = [];
  const child = {
    render: (width: number) => ["x".repeat(width)],
    handleMouse: ({ x, width }: any) => (clicks.push([x, width]), { handled: true }),
    invalidate: () => {},
  };
  const inset = new Inset(child, 2);
  assert.deepEqual(inset.render(30), [`  ${"x".repeat(26)}`]);
  // Where there is hardly any room the text needs all of it.
  assert.deepEqual(inset.render(10), ["x".repeat(10)]);
  inset.handleMouse({ x: 5, width: 30 } as any);
  inset.handleMouse({ x: 5, width: 10 } as any);
  assert.deepEqual(clicks, [[3, 26], [5, 10]]);
});
