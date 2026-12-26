// What moves in the window while somebody works.

import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { TICK, bright, spinner } from "../src/ui/beat.ts";

test("spinner: another picture with every tick, each one column wide, and round again", () => {
  const pictures = Array.from({ length: 10 }, (_none, at) => spinner(at * TICK));
  assert.equal(new Set(pictures).size, 10);
  assert.ok(pictures.every((picture) => visibleWidth(picture) === 1));
  assert.equal(spinner(10 * TICK), pictures[0]);
});

test("blink: half a second bright, half a second not", () => {
  assert.deepEqual([0, 499, 500, 999, 1000].map(bright), [true, true, false, false, true]);
});
