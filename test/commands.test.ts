// The slash commands of the box, without a window.

import assert from "node:assert/strict";
import { test } from "node:test";
import { COMMANDS, CommandList, typed } from "../src/ui/commands.ts";

test("typed: only a command alone is one; paths and sentences go to the commander", () => {
  for (const name of Object.keys(COMMANDS)) assert.deepEqual(typed(`/${name}`), { command: name });
  assert.deepEqual(typed("  /NEW \n"), { command: "new" });
  assert.deepEqual(typed("/settings"), { command: "setting" });
  for (const text of ["hello", "new", "/made-up/shop/a.ts", "/tmp is full", "/", "see /new", "/a.ts", "/dgrm-stop-all"]) assert.equal(typed(text), undefined, text);
  assert.match((typed("/setings") as any).problem, /no command \/setings/);
  // Names that every object has are no commands.
  assert.match((typed("/constructor") as any).problem, /no command/);
  // The text behind it would be lost without a word.
  assert.match((typed("/new add an export") as any).problem, /takes no text/);
});

test("list: the commands are offered while the first word is typed, and nowhere else", async () => {
  const list = new CommandList();
  const labels = async (...lines: string[]) => (await list.getSuggestions(lines, 0, lines[0]!.length))?.items.map(({ label }) => label);
  assert.deepEqual(await labels("/"), ["/new", "/resume", "/compact", "/preset", "/setting", "/stop"]);
  // Enter takes the first one, so the harmless one comes before the one that ends work.
  assert.deepEqual(await labels("/s"), ["/setting", "/stop"]);
  for (const lines of [[""], ["see /"], ["/tmp/"], ["/new "], ["/", "more"]]) assert.equal(await labels(...lines), undefined, lines.join("|"));
  const { items } = (await list.getSuggestions(["/re"], 0, 3))!;
  assert.deepEqual(list.applyCompletion(["/re"], 0, 3, items[0]!), { lines: ["/resume"], cursorLine: 0, cursorCol: 7 });
});
