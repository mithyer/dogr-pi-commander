// The blocks of the agents and everything of one agent, drawn from made-up exchanges.

import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { AgentFacts } from "../src/crew.ts";
import { AgentBlocks, AgentTurns, stateOf, titleLine } from "../src/ui/agents.ts";
import type { Exchange, Turn } from "../src/ui/exchange.ts";

const REPORT: Turn = { kind: "report", text: "Done. **14** tests pass.", facts: ["Commits: abc1"], verdict: "good", word: "done" };

/** Makes an agent with these turns. */
function exchange(task: string, state: AgentFacts["state"], turns: Turn[] = [], more: Partial<AgentFacts> = {}): Exchange {
  const agent = { task, role: "coder", title: `title of ${task}`, folder: "/made-up/shop", model: "a/b", failedModels: [], state, userTyped: false, ...more };
  return { agent: agent as AgentFacts, turns };
}

const plain = (lines: string[]) => lines.map(stripTerminalSequences);

test("state: a question comes before everything, and a closed agent keeps its result", () => {
  const asks = { id: 1, tool: "bash", what: "x", reason: "made-up" };
  assert.equal(stateOf(exchange("c1", "working", [], { asks })).word, "asks");
  assert.equal(stateOf(exchange("c1", "working", [REPORT])).word, "working");
  assert.deepEqual(stateOf(exchange("c1", "report", [REPORT])), { word: "done", hue: "green" });
  assert.deepEqual(stateOf(exchange("c1", "gone", [REPORT])), { word: "done", hue: "grey" });
  assert.equal(stateOf(exchange("c1", "gone")).word, "closed");
  assert.equal(stateOf(exchange("c1", "silent")).word, "no report");
});

test("titleLine: fills its width exactly, whatever the title holds", () => {
  const long = exchange("c1", "working", [], { title: `a\nb\x1b[2J ${"目录".repeat(40)}` });
  for (const width of [12, 30, 80]) {
    const line = titleLine(long, width);
    assert.ok(!line.includes("\n"));
    assert.equal(visibleWidth(line), width);
    assert.match(stripTerminalSequences(line), /working$/);
  }
});

test("blocks: beside each other where there is room, and a click opens the one under it", () => {
  const opened: string[] = [];
  const blocks = new AgentBlocks((task) => opened.push(task), () => 20);
  const order: Turn = { kind: "order", text: "word ".repeat(100) };
  blocks.exchanges = [exchange("c1", "working", [order]), exchange("c2", "report", [order, REPORT]), exchange("c3", "gone", [REPORT])];
  const click = (x: number, y: number) => blocks.handleMouse({ type: "click", button: "left", x, y } as any);

  const wide = plain(blocks.render(100));
  assert.equal(wide.length, 20, "the empty part takes the wheel, too");
  assert.match(wide[0]!, /c1 title of c1 +working +.*c2 title of c2 +done/);
  // A long instruction takes two lines, however long it is.
  assert.match(wide[2]!, /…/);
  assert.match(wide[3]!, /← Done\./);
  assert.deepEqual(wide.slice(5, 7).map((line) => line.trimEnd().replace(/ {2,}/g, "  ")), ["Closed", "c3 title of c3  done"]);
  for (const [x, y] of [[2, 1], [60, 0], [5, 6]] as const) click(x, y);
  assert.deepEqual(opened, ["c1", "c2", "c3"]);
  // The gap between two blocks belongs to neither.
  assert.equal(click(49, 0), undefined);

  const narrow = plain(blocks.render(50));
  assert.match(narrow[0]!, /c1/);
  assert.ok(!narrow[0]!.includes("c2"));
  for (const width of [10, 50, 100]) for (const line of blocks.render(width)) assert.ok(visibleWidth(line) <= width, `${width}`);
});

test("blocks: the arrows choose one and Enter opens it, also after the order changed", () => {
  const opened: string[] = [];
  const blocks = new AgentBlocks((task) => opened.push(task), () => 20);
  blocks.handleInput("\r");
  const [one, two] = [exchange("c1", "working"), exchange("c2", "working")];
  blocks.exchanges = [one, two];
  blocks.focused = true;
  blocks.render(50);
  blocks.handleInput("\x1b[B");
  blocks.exchanges = [two, one];
  blocks.render(50);
  blocks.handleInput("\r");
  blocks.handleInput("\x1b[B");
  blocks.handleInput("\r");
  assert.deepEqual(opened, ["c2", "c1"]);
});

test("whole: every turn is there, with what a report lists", () => {
  const turns: Turn[] = [
    { kind: "order", text: "First line.\n\n- a point" },
    { kind: "ask", text: "bash: curl example.com", verdict: "bad", word: "refused by the commander" },
    REPORT,
    { kind: "order", text: "Go on.", word: "not taken yet" },
  ];
  const whole = new AgentTurns(exchange("c1", "report", turns), () => 5);
  const text = plain(whole.render(60)).map((line) => line.trimEnd()).join("\n");
  assert.match(text, /^coder · a\/b · \/made-up\/shop\n\nCommander to c1\n {2}First line\.\n\n {2}- a point\n\n\? bash: curl example\.com refused by/);
  assert.match(text, /c1 to the commander done\n {2}Done\. 14 tests pass\.\n {2}Commits: abc1\n\nCommander to c1 not taken yet\n {2}Go on\./);
  for (const width of [10, 60]) for (const line of whole.render(width)) assert.ok(visibleWidth(line) <= width, `${width}`);
});
