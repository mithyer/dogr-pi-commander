// The list of earlier conversations, driven like the window does it, without a terminal.

import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { SessionsWindow } from "../src/ui/sessions.ts";

test("sessions: they are listed with their time, found by a word of the title, and Enter takes one", () => {
  const taken: string[] = [];
  let closed = 0;
  const year = new Date().getFullYear();
  const conversations = [
    { path: "/a", title: "Add an export\x1b[31m", changed: new Date(year, 0, 2, 9, 5).getTime(), messages: 12 },
    { path: "/b", title: "Fix the import", changed: new Date(year - 1, 11, 24, 18, 30).getTime(), messages: 3 },
  ];
  const list = new SessionsWindow(conversations, { take: (path) => taken.push(path), close: () => closed++, height: () => 14 });
  const text = () => stripTerminalSequences(list.render(76).join("\n"));
  assert.match(text(), /Jan 02 09:05 +12 from you +Add an export/);
  assert.match(text(), new RegExp(`Dec 24, ${year - 1} 18:30 +3 from you +Fix the import`));
  assert.equal(list.render(76).length, 14);
  for (const key of "import") list.handleInput(key);
  assert.doesNotMatch(text(), /Add an export/);
  list.handleInput("\r");
  // It is closed first: what follows may ask a question.
  assert.deepEqual([taken, closed], [["/b"], 1]);
});
