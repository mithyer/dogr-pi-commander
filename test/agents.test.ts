// The cards of the agents and the floating window of one agent, drawn from made-up exchanges.

import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { AgentFacts } from "../src/crew.ts";
import { setTerminalColors } from "../src/ui/colors.ts";
import { AgentCards, AgentWindow, stateOf, titleLine } from "../src/ui/agents.ts";
import type { Exchange, Turn } from "../src/ui/exchange.ts";

const REPORT: Turn = { kind: "report", text: "Done. **14** tests pass.", facts: ["Commits: abc1"], verdict: "good", word: "done" };

/** Makes an agent with these turns. */
function exchange(task: string, state: AgentFacts["state"], turns: Turn[] = [], more: Partial<AgentFacts> = {}): Exchange {
  const agent = { task, role: "coder", title: `title of ${task}`, folder: "/made-up/shop", model: "a/b", failedModels: [], state, userTyped: false, ...more };
  return { agent: agent as AgentFacts, turns };
}

const plain = (lines: string[]) => lines.map(stripTerminalSequences);

test("state: a question comes before everything, and a closed agent keeps its result", () => {
  const asks = [{ id: 1, tool: "bash", what: "x", reason: "made-up" }];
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

test("cards: beside each other where there is room, and a click opens the one under it", () => {
  const opened: string[] = [];
  const cards = new AgentCards((task) => opened.push(task), () => 20);
  const order: Turn = { kind: "order", text: "word ".repeat(100) };
  cards.exchanges = [exchange("c1", "working", [order]), exchange("c2", "report", [order, REPORT]), exchange("c3", "gone", [REPORT])];
  const click = (x: number, y: number) => cards.handleMouse({ type: "click", button: "left", x, y } as any);

  const wide = plain(cards.render(100));
  assert.equal(wide.length, 20, "the empty part takes the wheel, too");
  assert.match(wide[0]!, /^╭─ c1 coder · b ─+╮ ╭─ c2 coder · b ─+╮/);
  assert.match(wide[1]!, /^│ title of c1 +│ │ title of c2 +│/);
  assert.match(wide[2]!, /^│ +│ │ +│/);
  // The newest comes last, without the marks of Markdown. A long instruction takes four lines, however long it is.
  assert.match(wide[3]!, /^│ → word .*│ │ → word /);
  assert.match(wide[6]!, /^│ [^│]*… +│ │ [^│]*… +│/);
  assert.match(wide[7]!, /^│ +│ │ ← Done\. 14 tests pass\. +│/);
  // All cards are of one height, whatever they hold.
  assert.match(wide[15]!, /^╰─+ working ─+╯ ╰─+ done ─+╯/);
  assert.deepEqual(wide.slice(17, 19).map((line) => line.trimEnd().replace(/ {2,}/g, "  ")), ["  Closed", "  c3 title of c3  done"]);
  for (const [x, y] of [[2, 1], [60, 0], [5, 18]] as const) click(x, y);
  assert.deepEqual(opened, ["c1", "c2", "c3"]);
  // The line at the bottom belongs to its card, also where the state stands.
  for (const word of ["working", "done"]) click(wide[15]!.indexOf(word), 15);
  assert.deepEqual(opened.splice(3), ["c1", "c2"]);
  // The gap between two cards belongs to neither.
  assert.equal(click(wide[0]!.indexOf("╮") + 1, 0), undefined);

  const narrow = plain(cards.render(50));
  assert.match(narrow[0]!, /c1/);
  assert.ok(!narrow[0]!.includes("c2"));
  for (const width of [10, 50, 100]) for (const line of cards.render(width)) assert.ok(visibleWidth(line) <= width, `${width}`);
});

test("card: the sentence for the user, the time, what came of it, and the rounds before", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 0, 5, 14, 35).getTime() });
  const ago = (minutes: number) => Date.now() - minutes * 60_000;
  let height = 40;
  const cards = new AgentCards(() => {}, () => height);
  /** Draws the card of one agent and gives what stands in it. */
  const inside = (shown: Exchange) => {
    cards.exchanges = [shown];
    const lines = plain(cards.render(61));
    return lines.slice(1, lines.findIndex((line) => line.startsWith("╰"))).map((line) => line.slice(2, -2).trimEnd());
  };
  const rounds: Turn[] = [
    { kind: "order", text: "Old ".repeat(90), at: ago(300) },
    { ...REPORT, gist: "登录页做好了。", at: ago(200) },
    { kind: "order", text: "A long text in English.", gist: "修好登录页的两个小毛病", at: ago(75) },
  ];
  const working = inside(exchange("c1", "working", rounds));
  assert.deepEqual(working.slice(0, 3), ["title of c1", "for 1 h 15 min", ""]);
  assert.match(working[3]!, /^→ Old /, "the oldest stands at the top");
  assert.match(working[4]!, /^ {2}Old .*…$/, "an older text gets two lines");
  assert.deepEqual(working.slice(5, 9), ["← 登录页做好了。", "", "→ 修好登录页的两个小毛病", ""]);
  assert.equal(working.length, 14);
  t.mock.timers.tick(60_000);
  assert.match(plain(cards.render(61))[2]!, /for 1 h 16 min/, "the time goes on although nothing was said");

  const changed: Turn = { kind: "event", text: "Changed 3 files", counts: ["3 files +40 -2"] };
  const done = inside(exchange("c1", "report", [...rounds, { ...REPORT, counts: ["2 commits", "5 checks passed"], at: ago(11) }, changed]));
  assert.deepEqual(done.slice(0, 5), ["title of c1", "14:25 · took 1 h 5 min · 3 files +40 -2 · 2 commits", "5 checks passed", "", `→${" Old".repeat(13)}`]);
  assert.deepEqual(done.slice(6, 10), ["← 登录页做好了。", "", "→ 修好登录页的两个小毛病", "← Done. 14 tests pass."]);
  const failed = inside(exchange("c1", "error", [rounds[2]!, { kind: "event", text: "Its model failed: away", verdict: "bad", at: ago(1500) }]));
  assert.deepEqual(failed.slice(1, 5), ["Jan 04 13:36 · took under 1 min", "", "→ 修好登录页的两个小毛病", "· Its model failed: away"]);
  // A low window keeps room for more than one card, and what is newest is the last to go.
  height = 12;
  const low = inside(exchange("c1", "working", rounds));
  assert.deepEqual([low.length, ...low.slice(5)], [8, "← 登录页做好了。", "", "→ 修好登录页的两个小毛病"]);
  const many = Array.from({ length: 12 }, (_none, at): Turn => ({ kind: at % 2 ? "report" : "order", text: `turn ${at + 1}` }));
  assert.deepEqual(inside(exchange("c1", "report", many)), ["title of c1", "", "← turn 8", "→ turn 9", "← turn 10", "", "→ turn 11", "← turn 12"]);
});

test("cards: the arrows choose one and Enter opens it, also after the order changed", () => {
  const opened: string[] = [];
  const cards = new AgentCards((task) => opened.push(task), () => 20);
  cards.handleInput("\r");
  const [one, two] = [exchange("c1", "working"), exchange("c2", "working")];
  cards.exchanges = [one, two];
  cards.focused = true;
  assert.match(plain(cards.render(50))[0]!, /^┏━ c1/);
  cards.handleInput("\x1b[B");
  cards.exchanges = [two, one];
  cards.render(50);
  cards.handleInput("\r");
  cards.handleInput("\x1b[B");
  cards.handleInput("\r");
  assert.deepEqual(opened, ["c2", "c1"]);
});

/** Makes a floating window of at most 14 lines, and notes what it asks for. */
function floating(shown: Exchange) {
  const asked: (string | number)[] = [];
  const window = new AgentWindow(shown, () => 14, { close: () => asked.push("close"), step: (by) => asked.push(by), bringBack: () => asked.push("back") });
  /** What stands inside of the frame. */
  const inside = (width = 60) => plain(window.render(width)).slice(1, -1).map((line) => line.slice(2, -2).trimEnd());
  const mouse = (type: string, x: number, y: number, more = {}) => window.handleMouse({ type, button: "left", x, y, width: 60, ...more } as any);
  return { window, asked, inside, mouse };
}

test("window: every turn is there, with what a report lists", () => {
  const turns: Turn[] = [
    { kind: "order", text: "First line.\n\n- a point", gist: "In one sentence." },
    { kind: "ask", text: "bash: curl example.com", verdict: "bad", word: "refused by the commander" },
    REPORT,
    { kind: "order", text: "Go on.", word: "not taken yet" },
  ];
  const { window, inside } = floating(exchange("c1", "report", turns));
  const end = inside();
  window.handleInput("\x1b[H");
  const text = [...inside(), "=", ...end].join("\n");
  assert.match(text, /^coder · a\/b · \/made-up\/shop\n\nCommander to c1\n {2}In one sentence\.\n\n {2}First line\.\n\n {2}- a point\n\n\? bash: curl example\.com refused by/);
  assert.match(text, /c1 to the commander done\n {2}Done\. 14 tests pass\.\n {2}Commits: abc1\n\nCommander to c1 not taken yet\n {2}Go on\.$/);
  for (const width of [10, 60]) for (const line of window.render(width)) assert.equal(visibleWidth(line), width);
});

test("window: starts at the end and follows it, until the user scrolls up", () => {
  const event = (n: number): Turn => ({ kind: "event", text: `event ${n}.` });
  const upTo = (n: number) => exchange("c1", "working", Array.from({ length: n }, (_none, at) => event(at + 1)));
  const { window, inside, mouse } = floating(upTo(30));
  assert.equal(inside().length, 12);
  assert.equal(inside().at(-1), "· event 30.");
  window.exchange = upTo(31);
  assert.equal(inside().at(-1), "· event 31.");
  mouse("wheel", 5, 5, { wheelDelta: -3 });
  assert.equal(inside().at(-1), "· event 28.");
  window.exchange = upTo(32);
  assert.equal(inside().at(-1), "· event 28.", "what is read stays where it is");
  // The right side is a scroll bar; elsewhere the mouse selects text.
  assert.equal(mouse("press", 20, 5), undefined);
  assert.equal(mouse("press", 59, 1)?.capture, true);
  assert.match(inside()[0]!, /^coder/);
  mouse("drag", 40, 12);
  assert.equal(inside().at(-1), "· event 32.");
  // Another agent is read from its end.
  window.handleInput("\x1b[H");
  window.exchange = { ...upTo(20), agent: exchange("c2", "working").agent };
  assert.equal(inside().at(-1), "· event 20.");
});

test("window: a closed agent can be brought back with its button or Enter, and no other one", () => {
  const long = Array.from({ length: 30 }, (_none, at): Turn => ({ kind: "event", text: `event ${at + 1}.` }));
  const { window, asked, inside, mouse } = floating(exchange("c1", "gone", long));
  const shown = inside();
  const at = shown.findIndex((line) => line.includes("Bring back"));
  assert.ok(at > 0 && shown[at - 2]!.includes("event 30."), "it stands below the text");
  assert.equal(window.render(60).length, 14, "the window is no higher for it");
  for (const line of window.render(60)) assert.equal(visibleWidth(line), 60);
  mouse("click", 5, at + 1);
  window.handleInput("\r");
  assert.deepEqual(asked, ["back", "back"]);
  // The keys still scroll, and the button stays.
  window.handleInput("\x1b[H");
  assert.match(inside().join("\n"), /event 1\.[^]*Bring back/);
  for (const state of ["report", "working"] as const) {
    window.exchange = exchange("c1", state, long);
    assert.doesNotMatch(inside().join("\n"), /Bring back/);
    window.handleInput("\r");
    mouse("click", 5, at + 1);
  }
  assert.equal(asked.length, 2);
});

test("window: the cross closes it, and the arrows lead to the other agents", () => {
  const { window, asked, inside, mouse } = floating(exchange("c1", "working"));
  assert.equal(inside().length, 12, "a short text does not make it tiny");
  const [top] = plain(window.render(60));
  mouse("click", top!.indexOf("✕"), 0);
  mouse("click", 10, 0);
  window.handleInput("\x1b[C");
  window.handleInput("\x1b[D");
  assert.deepEqual(asked, ["close", 1, -1]);
});

test("blink: the state of an agent at work is pale every other second, no other one does", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const asks = [{ id: 1, tool: "bash", what: "x", reason: "made-up" }];
  const cards = new AgentCards(() => {}, () => 20);
  const drawn = () => cards.render(60).join("\n");
  const look = () => {
    t.mock.timers.setTime(0);
    const first = drawn();
    t.mock.timers.setTime(1000);
    return [first, drawn()] as const;
  };
  cards.exchanges = [exchange("c1", "working")];
  const [on, off] = look();
  assert.ok(!on.includes("\x1b[2m") && off.includes("\x1b[2m"));
  assert.equal(stripTerminalSequences(on), stripTerminalSequences(off));
  for (const still of [exchange("c1", "report", [REPORT]), exchange("c1", "working", [], { asks })]) {
    cards.exchanges = [still];
    const [one, other] = look();
    assert.equal(one, other);
    assert.ok(!one.includes("\x1b[2m"));
  }
});

/** Makes an agent of a thread. */
const of = (thread: string | undefined, goal: string | undefined, ...rest: Parameters<typeof exchange>): Exchange => {
  const [task, state, turns, more] = rest;
  return { ...exchange(task, state, turns, { ...more, ...(thread ? { thread } : {}) }), ...(goal ? { goal } : {}) };
};

test("threads: each has an area with a line above it, and one area alone has none", () => {
  const opened: string[] = [];
  const cards = new AgentCards((task) => opened.push(task), () => 11);
  const lines = (width = 100) => plain(cards.render(width));
  /** What the lines between the areas say. */
  const heads = (width?: number) => lines(width).filter((line) => line.startsWith("──"));
  for (const thread of ["t1", undefined]) {
    cards.exchanges = [of(thread, undefined, "c1", "working"), of(thread, undefined, "c2", "gone")];
    assert.deepEqual(heads(), []);
    assert.match(lines()[0]!, /^╭/);
  }
  cards.exchanges = [
    of("t2", "Second goal", "c3", "working"),
    of(undefined, undefined, "p1", "report", [REPORT]),
    of("t1", `First\n${"目标 ".repeat(60)}`, "c2", "report", [REPORT]),
    of("t2", "Second goal", "d1", "report", [REPORT]),
    of("t2", "Second goal", "c1", "gone"),
    // Its thread ended so long ago that its goal is forgotten.
    of("t0", undefined, "c0", "gone"),
  ];
  // The most urgent agent brings its thread to the top, and threads with closed agents only come last.
  assert.deepEqual(heads().map((line) => line.replace(/─+$/, "").trimEnd()).map((line) => line.slice(0, 20)), [
    "── t2 · Second goal", "── No thread", "── t1 · First 目标 目标 ", "── ▸ t0 · 1 closed",
  ]);
  assert.deepEqual(cards.order, ["c3", "d1", "c1", "p1", "c2", "c0"]);
  const drawn = lines();
  assert.equal(drawn[1]!.trim(), "", "a gap below the line");
  assert.match(drawn[2]!, /^╭─ c3 .*╮ ╭─ d1 .*╮$/);
  assert.doesNotMatch(drawn.join("\n"), /t2 · title/, "the line says it once for all");
  assert.deepEqual(drawn.slice(11, 15).map((line) => line.trim().replace(/ {2,}/g, " ")), ["", "Closed", "c1 title of c1 closed", ""]);
  assert.match(drawn[15]!, /^── No thread ─+$/);
  for (const width of [10, 30, 50, 100]) for (const line of cards.render(width)) assert.ok(visibleWidth(line) <= width, `${width}`);
  assert.match(heads(30)[2]!, /^── t1 · First .*… ─+$/, "a long goal is cut");

  // A click opens the card under it, and the line between the areas is no card.
  lines();
  const click = (x: number, y: number) => cards.handleMouse({ type: "click", button: "left", x, y } as any);
  assert.equal(click(5, 0), undefined);
  assert.equal(click(5, 1), undefined);
  assert.equal(click(5, 15), undefined);
  for (const [x, y] of [[60, 4], [5, 13], [5, 17]] as const) click(x, y);
  assert.deepEqual(opened, ["d1", "c1", "p1"]);
});

/** Makes cards in a window of so many lines. */
function folding(height = 11) {
  const opened: string[] = [];
  const cards = new AgentCards((task) => opened.push(task), () => height);
  /** The lines without the empty ones, each without its rule and with single spaces. */
  const says = (width = 60) => plain(cards.render(width)).map((line) => line.replace(/─+$/, "").trim().replace(/ {2,}/g, " ")).filter(Boolean);
  /** Clicks the first line that holds this text. */
  const click = (text: string) => {
    const y = plain(cards.render(60)).findIndex((line) => line.includes(text));
    assert.ok(y >= 0, text);
    return cards.handleMouse({ type: "click", button: "left", x: 8, y } as any);
  };
  return { cards, opened, says, click };
}

test("fold: a thread whose agents are all closed is one line, and a click shows them and hides them again", () => {
  const { cards, opened, says, click } = folding();
  const over = () => [of("t1", "One", "c1", "gone", [REPORT]), of("t1", "One", "d1", "gone"), of("t2", undefined, "c2", "gone")];
  cards.exchanges = over();
  const folded = ["── ▸ t1 · One · 2 closed", "── ▸ t2 · 1 closed"];
  assert.deepEqual(says(), folded);
  assert.deepEqual(plain(cards.render(60)).slice(0, 3).map((line) => line.trim() !== ""), [true, true, false], "they stand together");
  assert.deepEqual(cards.order, ["c1", "d1", "c2"], "the floating window still leads to them");
  click("t1");
  const open = ["── ▾ t1 · One · 2 closed", "Closed", "c1 title of c1 done", "d1 title of d1 closed", "── ▸ t2 · 1 closed"];
  assert.deepEqual(says(), open);
  // The same agents again, as with every look at the files.
  cards.exchanges = over();
  assert.deepEqual(says(), open);
  click("title of d1");
  assert.deepEqual(opened, ["d1"]);
  click("t1");
  cards.exchanges = over();
  assert.deepEqual(says(), folded);
  assert.deepEqual(opened, ["d1"], "the line opens no agent");
});

test("fold: also a thread that is alone, and the agents without a thread", () => {
  const { cards, opened, says, click } = folding();
  cards.exchanges = [of("t1", "One", "c1", "gone")];
  assert.deepEqual(says(), ["── ▸ t1 · One · 1 closed"]);
  const closed = [of(undefined, undefined, "c1", "gone"), of(undefined, undefined, "p1", "gone")];
  cards.exchanges = closed;
  const folded = ["── ▸ No thread · 2 closed"];
  assert.deepEqual(says(), folded);
  click("No thread");
  cards.exchanges = closed;
  assert.deepEqual(says(), ["── ▾ No thread · 2 closed", "Closed", "c1 title of c1 closed", "p1 title of p1 closed"]);
  click("title of p1");
  assert.deepEqual(opened, ["p1"]);
  click("No thread");
  assert.deepEqual(says(), folded);

  // One that is there shows the closed ones, too, and when it closes they are folded again although they were unfolded before.
  click("No thread");
  cards.exchanges = [of(undefined, undefined, "c2", "working"), ...closed];
  assert.match(says()[0]!, /^╭─ c2 coder/);
  assert.ok(says().includes("c1 title of c1 closed"));
  cards.exchanges = closed;
  assert.deepEqual(says(), folded);

  // Beside a thread each one folds for itself.
  cards.exchanges = [...closed, of("t1", "One", "c3", "gone")];
  assert.deepEqual(says(), [...folded, "── ▸ t1 · One · 1 closed"]);
  click("t1");
  assert.deepEqual(says(), [...folded, "── ▾ t1 · One · 1 closed", "Closed", "c3 title of c3 closed"]);
});

test("fold: the keys unfold the agents without a thread and reach them", () => {
  const { cards, opened, says } = folding();
  cards.exchanges = [of(undefined, undefined, "c1", "gone")];
  for (const key of ["\r", "\x1b[B", "\r", "\x1b[A", "\r"]) {
    says();
    cards.handleInput(key);
  }
  assert.deepEqual(opened, ["c1"]);
  assert.deepEqual(says(), ["── ▸ No thread · 1 closed"]);
});

test("none: without agents the cards say so, and neither keys nor a click do anything", () => {
  const { cards, opened, says, click } = folding();
  assert.deepEqual(says(100), ["There are no agents. Each one that the commander starts gets a card here."]);
  for (const width of [36, 50, 100]) for (const line of cards.render(width)) assert.ok(visibleWidth(line) <= width, `${width}`);
  assert.equal(click("There are"), undefined);
  for (const key of ["\r", "\x1b[B"]) cards.handleInput(key);
  assert.deepEqual([opened, cards.order], [[], []]);
  // The wheel stays at this side, too.
  assert.ok(cards.handleMouse({ type: "wheel", wheelDelta: 1, x: 1, y: 9 } as any)?.handled);
  cards.exchanges = [of("t1", "One", "c1", "gone")];
  assert.deepEqual(says(), ["── ▸ t1 · One · 1 closed"]);
});

test("fold: a thread unfolds by itself when an agent is there again, and folds when the last one closes", () => {
  const { cards, says, click } = folding();
  const closed = [of("t1", "One", "c1", "gone"), of("t1", "One", "c2", "gone")];
  for (const back of [[of("t1", "One", "c1", "report"), closed[1]!], [of("t1", "One", "c3", "working"), ...closed]]) {
    cards.exchanges = closed;
    assert.deepEqual(says(), ["── ▸ t1 · One · 2 closed"], "what was unfolded before counts no more");
    click("t1");
    assert.equal(says().length, 4);
    cards.exchanges = back;
    assert.match(says()[0]!, /^╭─ c[13] coder/, "as before, one thread alone has no line");
    assert.ok(says().includes("c2 title of c2 closed"));
  }
  cards.exchanges = closed;
  assert.deepEqual(says(), ["── ▸ t1 · One · 2 closed"]);
});

test("fold: the keys choose the line, Enter unfolds and folds it, and the choice stays on what is shown", () => {
  const { cards, opened } = folding();
  const t1 = of("t1", "One", "c1", "working");
  const t2 = (state: AgentFacts["state"]) => of("t2", "Two", "c2", state);
  cards.focused = true;
  /** The line that stands out. */
  const chosen = () => stripTerminalSequences(cards.render(60).find((line) => line.includes("\x1b[7m")) ?? "");
  /** Presses keys, and draws after each as the window does. */
  const press = (...keys: string[]) => {
    for (const key of keys) {
      cards.render(60);
      cards.handleInput(key);
    }
  };
  const [down, up, enter] = ["\x1b[B", "\x1b[A", "\r"];
  cards.exchanges = [t1, t2("gone")];
  press(down);
  assert.match(chosen(), /▸ t2 · Two · 1 closed/);
  press(enter);
  assert.match(chosen(), /▾ t2/, "the choice stays on the line");
  press(down, enter);
  assert.deepEqual(opened, ["c2"]);
  press(up, enter);
  assert.match(chosen(), /▸ t2/);
  // The floating window also leads to agents that are folded away.
  cards.choose("c2");
  assert.match(chosen(), /▸ t2/, "their thread is chosen then");
  cards.exchanges = [t1, t2("report")];
  press(enter);
  assert.deepEqual(opened, ["c2", "c2"], "the agent that is back is chosen in place of the line");
  cards.exchanges = [t1, t2("gone")];
  assert.match(chosen(), /▸ t2/, "and the line when it is closed again");
});

test("fold: what is unfolded at the lower edge comes into view, with its line", () => {
  const closed = Array.from({ length: 20 }, (_none, at) => of("t3", "Three", `d${at + 1}`, "gone"));
  for (const [count, first, last] of [[2, /./, /title of d2 /], [20, /▾ t3/, /title of d10 /]] as const) {
    const { cards, click } = folding(13);
    /** Tells the view its height, as the window does with every drawing. */
    const layout = () => cards.view.updateLayout(cards.render(60).length, 13, () => {});
    cards.exchanges = [of("t1", "One", "c1", "working"), of("t2", "Two", "c2", "working"), ...closed.slice(0, count)];
    layout();
    cards.view.scrollToEnd();
    click("▸ t3");
    layout();
    const seen = plain(cards.render(60)).slice(cards.view.scrollTop, cards.view.scrollTop + 13);
    assert.ok(seen.some((line) => line.includes("▾ t3")), "its line is seen");
    assert.match(seen[0]!, first);
    assert.match(seen.at(-1)!, last);
  }
});

test("fold: the line fits every width and keeps the number when the goal is cut", () => {
  const { cards, says } = folding();
  cards.exchanges = [of("t12", "目标 ".repeat(60), "c1", "gone")];
  for (const width of [1, 10, 20, 36, 60, 100]) for (const line of cards.render(width)) assert.ok(visibleWidth(line) <= width, `${width}`);
  assert.match(says(36)[0]!, /^── ▸ t12 · 目标 .*… · 1 closed$/);
});

test("threads: the keys go from area to area and show the line above the first card", () => {
  const cards = new AgentCards(() => {}, () => 11);
  cards.exchanges = [of("t1", "One", "c1", "working"), of("t2", "Two", "c2", "report"), of("t2", "Two", "c3", "report")];
  cards.focused = true;
  cards.view.updateLayout(cards.render(50).length, 11, () => {});
  const look = (key: string) => {
    cards.handleInput(key);
    return cards.view.scrollTop;
  };
  // An area begins at line 0, the next one at 12; each card is nine lines high and stands two below the line of its area.
  assert.equal(look("\x1b[B"), 12);
  assert.equal(look("\x1b[B"), 22);
  assert.equal(look("\x1b[A"), 12, "the line of t2 is seen again");
  assert.equal(look("\x1b[A"), 0);
});

test("threads: in a low window the keys show the lower edge of the card rather than the line above it", () => {
  const cards = new AgentCards(() => {}, () => 9);
  cards.exchanges = [of("t1", "One", "c1", "working"), of("t2", "Two", "c2", "report")];
  cards.focused = true;
  const lines = plain(cards.render(50));
  for (const room of [9, 10]) {
    cards.view.updateLayout(lines.length, room, () => {});
    for (const [key, task] of [["\x1b[B", "c2"], ["\x1b[A", "c1"]] as const) {
      cards.handleInput(key);
      const seen = lines.slice(cards.view.scrollTop, cards.view.scrollTop + room);
      const top = seen.findIndex((line) => line.includes(` ${task} coder`));
      assert.ok(top >= 0 && /^[╰┗]/.test(seen[top + 8] ?? ""), `${task} in ${room} lines`);
    }
  }
});

test("state: a finding that was repaired does not look as if it were still there", () => {
  const found: Turn = { kind: "report", text: "Two defects.", verdict: "attention", word: "found problems" };
  const debuggerOf = (state: AgentFacts["state"], repair?: Exchange["repair"]): Exchange => ({ ...exchange("d1", state, [found], { role: "debugger", checks: "c1" }), ...(repair ? { repair } : {}) });
  assert.deepEqual(stateOf(debuggerOf("report")), { word: "found problems", hue: "yellow" });
  assert.deepEqual(stateOf(debuggerOf("report", "waiting")), { word: "repaired, not re-checked", hue: "yellow" });
  assert.deepEqual(stateOf(debuggerOf("gone", "waiting")), { word: "repaired, not re-checked", hue: "grey" });
  assert.deepEqual(stateOf(debuggerOf("report", "passed")), { word: "repaired", hue: "green" });
  assert.equal(stateOf(debuggerOf("working", "waiting")).word, "working", "it looks again");
  // The tag fits the narrowest card.
  const cards = new AgentCards(() => {}, () => 20);
  cards.exchanges = [debuggerOf("report", "waiting")];
  assert.match(plain(cards.render(42)).join("\n"), /╰─+ repaired, not re-checked ─+╯/);
  // The floating window keeps its cross.
  for (const width of [36, 38, 40, 60]) {
    const top = plain(new AgentWindow(debuggerOf("report", "waiting"), () => 20, {} as any).render(width))[0]!;
    assert.match(top, /not re-checked.*✕/, String(width));
  }
});

test("level: it stands behind the model, which is cut before the level is lost, and is missing when nobody knows it", () => {
  const cards = new AgentCards(() => {}, () => 20);
  const head = (width: number, more: Partial<AgentFacts>) => {
    cards.exchanges = [exchange("c7", "working", [], more)];
    return plain(cards.render(width))[0]!.trimEnd();
  };
  const agent = { model: "my-cc/claude-opus-5-6", level: "medium" };
  assert.match(head(60, agent), /^╭─ c7 coder · claude-opus-5-6 · medium ─+╮$/);
  assert.match(head(34, agent), /^╭─ c7 coder · claude… · medium ─+╮$/);
  assert.match(head(60, { ...agent, level: undefined }), /^╭─ c7 coder · claude-opus-5-6 ─+╮$/);
  for (let width = 28; width < 60; width++) {
    assert.match(head(width, agent), / · medium ─+╮$/, `${width}`);
    assert.equal(visibleWidth(head(width, agent)), width - 1);
  }
  const inside = (more: Partial<AgentFacts>) => plain(new AgentWindow(exchange("c7", "working", [], more), () => 20, {} as any).render(90)).join("\n");
  assert.match(inside(agent), /coder · my-cc\/claude-opus-5-6 · medium · \/made-up\/shop/);
  assert.match(inside({ model: agent.model }), /coder · my-cc\/claude-opus-5-6 · \/made-up\/shop/);
});

test("badge: the state stands in the middle of the lower line of a card, at every width", (t) => {
  t.after(() => setTerminalColors({} as any));
  const [found, asks] = [{ ...REPORT, verdict: "attention", word: "found problems" } as Turn, [{ id: 1, tool: "bash", what: "x", reason: "made-up" }]];
  const model = "a/a-model-with-a-long-name";
  const all: Exchange[] = [
    exchange("c1", "working", [], { model }),
    exchange("c2", "working", [], { asks, model }),
    exchange("c3", "report", [REPORT], { model }),
    exchange("c4", "report", [found], { model }),
    { ...exchange("c5", "report", [found], { model }), repair: "waiting" },
    { ...exchange("c6", "report", [found], { model }), repair: "passed" },
    ...(["silent", "stopped", "error", "user", "unreported"] as const).map((state, at) => exchange(`c${at + 7}`, state, [], { model })),
  ];
  for (const colors of [{}, { background: { r: 0, g: 0, b: 0 } }]) {
    setTerminalColors(colors as any);
    const pad = "background" in colors ? 2 : 0;
    // From 86 columns on there are two beside each other; the scroll bar takes one column.
    for (const width of [24, 31, 32, 33, 34, 35, 36, 42, 43, 60, 85, 86, 87, 110]) {
      const cards = new AgentCards(() => {}, () => 20);
      const size = width < 86 ? width - 1 : Math.floor((width - 2) / 2);
      for (const shown of all) {
        cards.exchanges = [shown, shown];
        const lines = plain(cards.render(width));
        const { word } = stateOf(shown);
        const label = word === "repaired, not re-checked" && word.length + pad + 6 > size ? "not re-checked" : word;
        const foot = lines.find((line) => line.startsWith("╰"))!.slice(0, size);
        const [, left, said, right] = /^╰(─+) +(.*?) +(─+)╯$/.exec(foot) ?? [];
        assert.equal(said, label, `${width}`);
        assert.ok([0, 1].includes(right!.length - left!.length), `${width}: ${foot}`);
        assert.equal(visibleWidth(foot), size);
        // The upper line has the name and the model only, and cuts them no earlier than its end.
        const head = lines[0]!.slice(0, size);
        assert.ok(!head.includes(label));
        if (size >= 47) assert.match(head, / coder · a-model-with-a-long-name ─+╮$/);
      }
    }
  }
});
