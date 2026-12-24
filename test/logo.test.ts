// The picture at the head of the conversation, in windows of every size.

import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { logo } from "../src/ui/logo.ts";

const ABOUT = ["dgrm 1.2.3", "strong (high)", "~/projects/shop"];
const drawn = (width: number, rows = 40, plain = false) => logo(ABOUT, width, rows, plain).map(stripTerminalSequences);

test("logo: the stick and the name where there is room, else the stick, else one line", () => {
  const large = drawn(80);
  assert.equal(large.length, 8);
  assert.match(large[0]!, /▄█▀██▄ .*██████╗/);
  assert.equal(large.at(-1), "Commander · dgrm 1.2.3 · strong (high) · ~/projects/shop");
  // One column less than both need.
  const small = drawn(52);
  assert.equal(small.length, 6);
  assert.ok(!small.join("").includes("╗"));
  assert.deepEqual(small.slice(2).map((line) => line.slice(17)), ["Commander", ...ABOUT]);
  assert.equal(drawn(30).length, 1);
  // A low window, and a terminal that draws half blocks with gaps.
  assert.equal(drawn(80, 14).length, 1);
  assert.deepEqual(drawn(80, 40, true), [large.at(-1)]);
});

test("logo: no line is wider than the window, whatever is said beside it", () => {
  const long = ["dgrm 1.2.3", "m".repeat(90), `~/${"目录/".repeat(30)}`];
  for (let width = 1; width <= 120; width++) {
    for (const line of logo(long, width, 40)) assert.ok(visibleWidth(line) <= width, `${width}: ${stripTerminalSequences(line)}`);
  }
});
