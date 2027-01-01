// The last line of the window, from records of a made-up pi.

import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { OURS, TAKEN_BACK } from "../src/ask.ts";
import { Buttons } from "../src/ui/buttons.ts";
import { Footer, LastLine, tokens } from "../src/ui/footer.ts";

/** An answer of pi. */
const answer = (command: string, data: unknown) => ({ type: "response", command, success: true, data });
/** What a plugin says about itself. */
const status = (statusKey: string, statusText?: string) => ({ type: "extension_ui_request", method: "setStatus", statusKey, statusText });
/** A message of the model with this usage. */
const message = (input: number, cacheRead: number, cacheWrite = 0) => ({ role: "assistant", usage: { input, output: 1, cacheRead, cacheWrite } });
/** The numbers of a long session. */
const STATS = {
  tokens: { input: 28_100, output: 128_000, cacheRead: 9_800_000, cacheWrite: 370_000 },
  cost: 6.4831,
  contextUsage: { tokens: 371_000, contextWindow: 1_000_000, percent: 37.1 },
};
/** What the line says. */
const text = (footer: Footer, width = 200) => stripTerminalSequences(footer.render(width).join("\n"));

/** A footer after a session with these numbers was opened. */
function opened(stats: object = STATS): Footer {
  const footer = new Footer();
  footer.take(answer("get_messages", { messages: [message(5, 0), message(7, 993), { role: "user" }] }));
  footer.take(answer("get_state", { model: { contextWindow: 200_000 }, autoCompactionEnabled: true }));
  footer.take(answer("get_session_stats", stats));
  return footer;
}

test("tokens: as pi writes them", () => {
  assert.deepEqual([0, 999, 1_000, 9_949, 28_100, 999_400, 1_000_000, 9_800_000, 12_300_000].map(tokens), ["0", "999", "1.0k", "9.9k", "28k", "999k", "1.0M", "9.8M", "12M"]);
});

test("line: the numbers first, then what plugins tell, in the order of their keys", () => {
  const footer = opened();
  assert.equal(text(footer), "↑28k ↓128k R9.8M W370k CH99.3% $6.483 37.1%/1.0M (auto)");
  footer.take(status("mcp", "\x1b[35mMCP: 3 servers\nenabled\x1b[0m"));
  footer.take(status("cache", "warm"));
  // These are ours and stand elsewhere, or nowhere.
  footer.take(status("commander", "commander of app"));
  footer.take(status(OURS));
  footer.take(status(TAKEN_BACK, "1"));
  assert.equal(text(footer), "↑28k ↓128k R9.8M W370k CH99.3% $6.483 37.1%/1.0M (auto) · warm MCP: 3 servers enabled");
  footer.take(status("mcp"));
  assert.match(text(footer), /\(auto\) · warm$/);
});

test("line: what is not known or nothing is left out", () => {
  const nothing = { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, cost: 0 };
  assert.equal(text(new Footer()), "");
  assert.equal(text(opened(nothing)), "0.0%/200k (auto)");
  // After a compaction pi does not know the size until the model answers.
  assert.equal(text(opened({ ...nothing, contextUsage: { tokens: null, contextWindow: 272_000, percent: null } })), "?/272k (auto)");
  const footer = opened(nothing);
  footer.take(answer("get_state", { model: { contextWindow: 200_000 }, autoCompactionEnabled: false }));
  assert.equal(text(footer), "0.0%/200k");
});

test("width: one line at every width, and the numbers stay longest", () => {
  const footer = opened();
  footer.take(status("mcp", "🔌 MCP: 3 servers enabled"));
  for (let width = 1; width <= 120; width++) {
    const lines = footer.render(width);
    assert.equal(lines.length, 1);
    assert.ok(visibleWidth(lines[0]!) <= width, `${width}`);
  }
  assert.match(text(footer, 70), /^↑28k .*\(auto\) · .*\.\.\.$/);
  assert.match(text(footer, 30), /^↑28k ↓128k R9\.8M W370k .*\.\.\.$/);
});

test("follows: a message, a compaction and another model make the numbers stale", () => {
  const footer = opened();
  const stale = (record: object) => {
    footer.stale = false;
    footer.take(record);
    return footer.stale;
  };
  assert.ok(stale({ type: "message_end", message: message(500, 500) }));
  assert.match(text(footer), /CH50\.0%/);
  assert.ok(stale({ type: "compaction_end" }));
  assert.ok(stale(answer("get_state", { model: { contextWindow: 1_000 } })));
  assert.ok(!stale(answer("get_session_stats", STATS)));
  assert.ok(!stale({ type: "message_update" }));
});

test("LastLine: the buttons and the numbers share a line, and without buttons nothing is empty", () => {
  const pressed: number[] = [];
  const buttons = new Buttons([], (at) => pressed.push(at), false);
  let hint: string | undefined;
  const line = new LastLine(buttons, opened(), () => hint);
  const lines = (width: number) => line.render(width).map((text) => stripTerminalSequences(text));
  const click = (x: number, y: number) => line.handleMouse({ type: "click", button: "left", x, y } as any);
  assert.equal(lines(100).length, 1);
  assert.match(lines(100)[0]!, /^↑28k .*\(auto\)$/);
  buttons.labels = ["Stop (Esc)", "Agents (Ctrl+T)"];
  assert.equal(lines(120).length, 1);
  assert.match(lines(120)[0]!, /Stop \(Esc\).*Agents \(Ctrl\+T\)\W*  ↑28k .*\(auto\)$/);
  click(2, 0);
  assert.deepEqual(pressed, [0]);
  assert.equal(click(100, 0), undefined, "the numbers are no button");
  // Too narrow for the buttons beside each other: the numbers stand behind the last one, or nowhere.
  assert.match(lines(33)[1]!, /Agents.*  ↑28k.*\.\.\.$/);
  assert.ok(!lines(22).join("").includes("↑"));
  for (let width = 1; width <= 120; width++) for (const text of line.render(width)) assert.ok(visibleWidth(text) <= width, `${width}`);
  hint = "Nothing to stop.";
  assert.deepEqual(lines(100), ["Nothing to stop."]);
  assert.equal(click(2, 0), undefined, "a button behind the hint is not pressed");
});

test("follows: another conversation takes neither the numbers nor the old words of plugins along", () => {
  for (const command of ["new_session", "switch_session"]) {
    const footer = opened();
    footer.take(status("old", "of before"));
    footer.take(status("mcp", "MCP: 1"));
    footer.leaving();
    // Something stopped it.
    footer.take(answer(command, { cancelled: true }));
    assert.match(text(footer), /^↑28k .* · MCP: 1 of before$/);
    footer.leaving();
    footer.take(status("mcp", "MCP: 2"));
    footer.take(answer(command, { cancelled: false }));
    assert.equal(text(footer), "MCP: 2");
  }
});
