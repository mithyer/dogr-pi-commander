// The settings, driven by keys and clicks over a settings file in a temporary folder.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { stripTerminalSequences, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import type { Plugin } from "../src/plugins.ts";
import { type Choice, readSettings, writeSettings } from "../src/roles.ts";
import { type Renewal, SettingsWindow } from "../src/ui/settings.ts";

const DOWN = "\x1b[B";
const RIGHT = "\x1b[C";
const ENTER = "\r";

/** A page over its own settings file, with what it told the window. */
function open(t: TestContext, content?: string, height = 200) {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-models-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "settings.json");
  if (content !== undefined) writeFileSync(file, content);
  const used: Choice[] = [];
  const state = { closed: 0, restarted: 0, renewed: 0, renewal: undefined as Renewal | undefined, installed: false, outdated: false, plugins: [] as Plugin[] };
  const page = new SettingsWindow(
    {
      read: () => readSettings(file),
      write: (change) => writeSettings(file, change),
      antigravity: () => state.installed,
      plugins: () => state.plugins,
      outdated: () => state.outdated,
      places: () => [{ name: "Settings", path: "/made-up/settings.json" }],
    },
    { use: (choice) => used.push(choice), restart: () => state.restarted++, renewal: () => state.renewal, renew: () => state.renewed++, close: () => state.closed++, height: () => height },
  );
  page.setModels(["local/fast", "local/strong"]);
  page.open();
  const lines = () => page.render(100).map(stripTerminalSequences);
  const text = () => lines().join("\n");
  /** Clicks on a text, in the first line that also holds `row`. */
  const click = (label: string, row = label) => {
    const all = lines();
    const y = all.findIndex((line) => line.includes(row) && line.includes(label));
    assert.ok(y >= 0, `"${label}" is not in a line with "${row}":\n${all.join("\n")}`);
    const x = all[y]!.indexOf(label);
    page.handleMouse({ type: "click", button: "left", x, y } as TuiMouseEvent);
  };
  const press = (...keys: string[]) => keys.forEach((key) => page.handleInput(key));
  const saved = () => JSON.parse(readFileSync(file, "utf8"));
  /** Makes a template by clicks. */
  const template = (model: string, level: string) => {
    click("+ New template");
    click("choose", "Model");
    click(model);
    click("default", "Thinking");
    click(level);
    click("Save");
  };
  return { page, state, used, lines, text, click, press, saved, template };
}

test("clicks: a template is made, given to the commander, and removed only when nothing uses it", (t) => {
  const { text, click, used, saved, template } = open(t);
  template("local/strong", "high");
  assert.deepEqual(saved().templates, [{ id: "m1", model: "local/strong", thinking: "high" }]);
  assert.match(text(), /strong · high/);

  click("Main: none", "commander");
  click("strong · high");
  assert.deepEqual(used, [{ model: "local/strong", thinking: "high" }]);
  assert.match(text(), /used by commander/);

  click("Remove");
  assert.match(text(), /Press again to remove/);
  click("Press again to remove");
  assert.match(text(), /is used by commander/);
  assert.equal(saved().templates.length, 1);

  click("Main: strong · high", "commander");
  click("none");
  click("Remove");
  click("Press again to remove");
  assert.deepEqual(saved().templates, []);
  assert.equal(used.length, 1, "an empty place moves the commander nowhere");
});

test("keys: the search takes the first find, a name is typed, and an edit keeps the id", (t) => {
  const { press, text, saved, state } = open(t);
  // "New template", then "Model" of the form, then the search.
  press(ENTER, ENTER, ..."str", ENTER);
  assert.match(text(), /local\/strong/);
  press(..."Quick", DOWN, DOWN, ENTER);
  assert.deepEqual(saved().templates, [{ id: "m1", model: "local/strong", name: "Quick" }]);
  // The keys are on the new template now. Edit it and take its name away again.
  press(ENTER);
  press(..."\x7f".repeat(5), DOWN, DOWN, ENTER);
  assert.deepEqual(saved().templates, [{ id: "m1", model: "local/strong" }]);
  press("\x1b");
  assert.equal(state.closed, 1);
});

test("debugger: A without B is said, and two equal models are refused", (t) => {
  const { click, text, saved, template } = open(t);
  template("local/strong", "high");
  template("local/strong", "low");
  click("A: none", "debugger");
  click("strong · high");
  assert.match(text(), /Set both debugger A and B/);
  click("B: none", "debugger");
  click("strong · low");
  assert.match(text(), /two different models/);
  assert.deepEqual(saved().roles.debugger, { main: "m1" });
});

test("limits: they go up and down, and not below one", (t) => {
  const { page, click, press, saved } = open(t);
  page.open("limits");
  click("+", "Agents at once");
  assert.equal(saved().limits.agents, 4);
  for (let i = 0; i < 5; i++) click("-", "Agents at once");
  assert.equal(saved().limits.agents, 1);
  // Right moves from "-" to "+".
  press(RIGHT, ENTER);
  assert.equal(saved().limits.agents, 2);
});

test("limits: the question mark shows what one means, one at a time", (t) => {
  const { page, lines, text, click, press } = open(t);
  page.open("limits");
  assert.ok(!text().includes("The agent is not stopped"));
  click("?", "Tell me when one instruction takes longer than (min)");
  assert.match(text(), /The agent is not stopped/);
  click("?", "Ask me after failed reports");
  assert.match(text(), /After this many failures/);
  assert.ok(!text().includes("The agent is not stopped"));
  // The keys are still on it, and a second press closes it.
  press(ENTER);
  assert.ok(!text().includes("After this many failures"));
  click("?", "Agents at once");
  // Every line of the explanation stays in its column.
  const at = lines().findIndex((line) => line.includes("How many agents"));
  for (const line of lines().slice(at, at + 2)) assert.match(line, /^│ {5}\S/);
  page.open("limits");
  assert.ok(!text().includes("How many agents"));
});

test("limits: in a low window the explanation moves into view, and in a narrow one the numbers stay", (t) => {
  const { page, lines, press } = open(t, undefined, 8);
  page.open("limits");
  // Up from the first row are the tabs, and from there the last one. Then twice to the right.
  press("\x1b[A", "\x1b[A", RIGHT, RIGHT, ENTER);
  const all = lines();
  assert.equal(all.length, 8);
  assert.match(all.join("\n"), /longer than \(min\)[^]*The agent is not stopped[^]*up to you\./);
  for (const width of [34, 54, 79, 80, 81]) {
    const drawn = page.render(width).map(stripTerminalSequences);
    for (const line of drawn) assert.ok(visibleWidth(line) <= width, `${width}: ${line}`);
    assert.match(drawn.join("\n"), / 30  \[ - \] \[ \+ \] \[ \? \]/, String(width));
  }
});

test("plugins: each has a switch for the agents and one for the commander", (t) => {
  const { page, text, click, saved, state } = open(t);
  page.open("plugins");
  assert.match(text(), /Nothing is installed/);
  const plugin = (name: string): Plugin => ({ id: `npm:${name}`, name, folder: `/made-up/${name}`, note: `About ${name}.`, free: {} });
  state.plugins = [plugin("one"), plugin("two")];
  assert.match(text(), /About one\./);
  click("Agents: Off", "two");
  assert.deepEqual(saved().plugins, { "npm:two": { agents: true } });
  assert.ok(!text().includes("Restart the commander"));
  const place = () => text().split("\n").findIndex((line) => line.includes("Commander:") && line.includes("two"));
  const before = place();

  click("Commander: Off", "two");
  assert.deepEqual(saved().plugins, { "npm:two": { agents: true, commander: true } });
  // pi loads plugins only when it starts, so the page offers that.
  state.outdated = true;
  assert.equal(place(), before, "the switches stay under the pointer");
  click("Restart the commander");
  assert.equal(state.restarted, 1);

  // Removed from pi while it is switched on: that has to be seen, and it can still be switched off.
  state.plugins = [plugin("one")];
  assert.match(text(), /Not installed in pi any more/);
  click("Agents: On", "npm:two");
  click("Commander: On", "npm:two");
  assert.deepEqual(saved().plugins, {});
  assert.ok(!text().includes("two"));
});

test("permissions: what is allowed for good is listed, and one click takes it back", (t) => {
  const empty = open(t);
  empty.page.open("allowed");
  assert.match(empty.text(), /Nothing yet/);

  const { page, lines, text, click, saved, state } = open(t, JSON.stringify({ allowed: { "npm:two": ["send"], "npm:one": ["note", "find"] } }));
  state.plugins = [{ id: "npm:one", name: "one", folder: "/made-up/one", note: "", free: {} }];
  page.open("allowed");
  // In a fixed order, and what is gone from pi can still be taken back.
  const order = ["one", "find", "note", "npm:two"].map((name) => lines().findIndex((line) => line.includes(` ${name} `)));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(order[0]! > 0);
  assert.match(text(), /npm:two +not installed in pi any more/);
  click("Ask me again", "note");
  assert.deepEqual(saved().allowed, { "npm:two": ["send"], "npm:one": ["find"] });
  click("Ask me again", "send");
  click("Ask me again", "find");
  assert.deepEqual(saved().allowed, {});
  assert.match(text(), /Nothing yet/);

  const deep = `/made-up/${"deep/".repeat(8)}end`;
  const more = open(t, JSON.stringify({ allowedCommands: ["simctl list", "otool -L <any>"], allowedFolders: [deep, "/made-up/b"] }));
  more.page.open("allowed");
  assert.match(more.text(), /Commands +<any> is any path[^]*otool -L <any>[^]*simctl list[^]*Folders to read[^]*\/made-up\/b[^]*deep\/end/);
  more.click("Ask me again", "simctl");
  more.click("Ask me again", "/made-up/b ");
  assert.deepEqual([more.saved().allowedCommands, more.saved().allowedFolders], [["otool -L <any>"], [deep]]);
});

test("unattended: both switches are off at first, and the time is set beside the one that is on", (t) => {
  const { page, lines, text, click, press, saved } = open(t);
  page.open("allowed");
  const [first, second] = ["Confirmations: agree", "Questions in the form: take the advice"];
  const row = (name: string) => lines().find((line) => line.includes(name))!;
  assert.match(row(first), /\[ Off \] \[ \? \]/);
  assert.match(row(second), /\[ Off \] \[ \? \]/);
  click("Off", second);
  assert.deepEqual(saved().unattended, { form: { on: true } });
  assert.match(row(second), /\[ On, after 5 min \] \[ - \] \[ \+ \] \[ \? \]/);
  assert.match(row(first), /Off/);
  click("+", second);
  assert.equal(saved().unattended.form.seconds, 600);
  for (let i = 0; i < 12; i++) click("-", second);
  assert.equal(saved().unattended.form.seconds, 10);
  assert.match(row(second), /after 10 s/);
  click("?", first);
  assert.match(text(), /a push, which nobody can take back/);
  assert.match(text().replace(/[│\s]+/g, " "), /after failed reports always waits for you/);
  // The keys are on the question mark still; the switch is the first button of the row.
  press("\x1b[D", ENTER);
  assert.equal(saved().unattended.confirmations.on, true);
  click("On, after 10 s", second);
  assert.deepEqual(saved().unattended.form, { on: false, seconds: 10 });
  for (const width of [34, 54, 74, 80, 81]) {
    const drawn = page.render(width).map(stripTerminalSequences);
    for (const line of drawn) assert.ok(visibleWidth(line) <= width, `${width}: ${line}`);
    // The narrowest one has them in two lines.
    assert.match(drawn.join("\n"), /On, after 1 min \] \[ - \][ │\n]+\[ \+ \] \[ \? \]/, String(width));
  }
});

test("antigravity: the switch is there for who has the extension, and says what it takes", (t) => {
  const { page, text, click, saved, state } = open(t);
  page.open("plugins");
  assert.ok(!text().includes("Antigravity"));
  state.installed = true;
  // What the user risks stands there before the switch is pressed.
  assert.match(text(), /terms of Antigravity may not allow/);
  click("Off", "Antigravity");
  assert.equal(saved().antigravity, true);
  // Removed from pi while it is switched on: that has to be seen, and it can still be switched off.
  state.installed = false;
  assert.match(text(), /not installed/);
  click("On", "Antigravity");
  assert.equal(saved().antigravity, false);
});

test("window: a settings file with a mistake is named, and a low window follows the keys", (t) => {
  const broken = open(t, "{ not json");
  assert.match(broken.text(), /settings\.json/);
  broken.press("\x1b");
  assert.equal(broken.state.closed, 1);

  const low = open(t, undefined, 5);
  assert.equal(low.lines().length, 5);
  low.page.open("limits");
  // Up from the first button are the tabs, and from there the last one, the limit of the minutes.
  low.press("\x1b[A", "\x1b[A");
  assert.match(low.text(), /longer than \(min\)/);
  // The tabs stay where they are.
  assert.match(low.text(), /Models[^]*Limits/);
  low.page.handleMouse({ type: "wheel", button: "wheelUp", wheelDelta: -100 } as unknown as TuiMouseEvent);
  assert.match(low.text(), /every commander here keeps to them/);
});

test("tabs: Tab and the arrows go around, a click opens one, and the window keeps its size", (t) => {
  const { lines, text, press, click, state } = open(t, undefined, 30);
  const TITLES = [/Templates/, /Agents at once/, /Plugins of your pi/, /Always allowed/, /Where things are kept/];
  for (const title of [...TITLES, TITLES[0]!]) {
    assert.match(text(), title);
    assert.equal(lines().length, 30);
    press("\t");
  }
  press("\x1b[Z", "\x1b[Z");
  assert.match(text(), TITLES[4]!);
  // About has no button below the tabs, so the keys are on these.
  press(RIGHT, RIGHT);
  assert.match(text(), TITLES[1]!);
  click("Models");
  assert.match(text(), TITLES[0]!);
  // A further step stays in the window, and Escape leads back before it closes.
  click("+ New template");
  assert.match(text(), /New template[^]*Back \(Esc\)/);
  assert.equal(lines().length, 30);
  press("\x1b");
  assert.equal(state.closed, 0);
  press("\x1b");
  assert.equal(state.closed, 1);
});

test("about: it names the version, the places, and a newer version with the way to it", (t) => {
  const { page, text, click, state } = open(t);
  page.open("about");
  assert.match(text(), /dgrm \d+\.\d+\.\d+[^]*No newer version is known[^]*\/made-up\/settings\.json/);
  state.renewal = { version: "99.0.0", step: "offered" };
  assert.match(text(), /dgrm 99\.0\.0 is installed/);
  click("Restart dgrm");
  assert.equal(state.renewed, 1);
  state.renewal = { version: "99.0.0", step: "offered", away: true };
  assert.match(text(), /dgrm 99\.0\.0 is out/);
  click("Update and restart");
  assert.equal(state.renewed, 2);
});

test("cross: it closes the window from every step", (t) => {
  const { page, lines, text, click, state } = open(t);
  assert.doesNotMatch(text(), /Close \(Esc\)/);
  const cross = () => page.handleMouse({ type: "click", button: "left", x: lines()[0]!.indexOf("✕"), y: 0, width: 100 } as TuiMouseEvent);
  cross();
  assert.equal(state.closed, 1);
  click("+ New template");
  cross();
  assert.equal(state.closed, 2);
});

test("beside: a click there closes the window, but warns first when a form is not saved", (t) => {
  const { page, text, click, press, state } = open(t);
  page.clickBeside();
  assert.equal(state.closed, 1);
  // A form in which nothing was entered loses nothing.
  click("+ New template");
  page.clickBeside();
  assert.equal(state.closed, 2);
  press(..."Quick");
  page.clickBeside();
  assert.equal(state.closed, 2);
  assert.match(text(), /not saved yet/);
  // What is typed takes the warning back, so the next click warns again.
  press("x");
  assert.doesNotMatch(text(), /not saved yet/);
  page.clickBeside();
  assert.equal(state.closed, 2);
  page.clickBeside();
  assert.equal(state.closed, 3);
});
