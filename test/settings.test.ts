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

/** The way from the first place of the table to the first model below it: four further places, the buttons of the preset, "+ New". */
const DOWN_TO_MODEL = Array<string>(7).fill(DOWN);

/** A page over its own settings file, with what it told the window. */
function open(t: TestContext, content?: string, height = 200) {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-models-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "settings.json");
  if (content !== undefined) writeFileSync(file, content);
  const used: Choice[] = [];
  /** The names of the presets this space went to, and the id of the one it uses. */
  const switched: string[] = [];
  let chosen: string | undefined;
  const state = { closed: 0, restarted: 0, renewed: 0, renewal: undefined as Renewal | undefined, installed: false, outdated: false, plugins: [] as Plugin[] };
  const page = new SettingsWindow(
    {
      read: () => readSettings(file, chosen),
      write: (change) => writeSettings(file, change, chosen),
      choose: (id) => void (chosen = id),
      antigravity: () => state.installed,
      plugins: () => state.plugins,
      outdated: () => state.outdated,
      places: () => [{ name: "Settings", path: "/made-up/settings.json" }],
    },
    { use: (choice) => used.push(choice), switched: (name) => switched.push(name), restart: () => state.restarted++, renewal: () => state.renewal, renew: () => state.renewed++, close: () => state.closed++, height: () => height },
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
  /** Makes a model with its level by clicks. */
  const template = (model: string, level: string) => {
    click("+ New", "Models  ");
    click("choose", "Model");
    click(model);
    click("default", "Thinking");
    click(level);
    click("Save");
  };
  return { page, state, used, switched, lines, text, click, press, saved, template };
}

test("clicks: a model is made, given to the commander, and removed only when nothing uses it", (t) => {
  const { lines, text, click, press, used, saved, template } = open(t);
  /** Opens the form of the model from its line in the list. */
  const change = () => click("strong · high", "  strong · high  ");
  /** What stands behind the model in that list. */
  const users = () => /strong · high +(.*?) *│/.exec(lines().slice(lines().findIndex((line) => line.includes("With their thinking"))).join("\n"))![1];
  template("local/strong", "high");
  assert.deepEqual(saved().templates, [{ id: "m1", model: "local/strong", thinking: "high" }]);
  assert.match(text(), /strong · high/);

  click("–", "commander");
  click("strong · high");
  assert.deepEqual(used, [{ model: "local/strong", thinking: "high" }]);
  assert.equal(users(), "commander");

  // The keys are on the place of the commander, and the line of the model is the last one.
  press(...DOWN_TO_MODEL, ENTER);
  assert.match(text(), /Change a model/);
  click("Remove");
  assert.match(text(), /Press again to remove/);
  click("Press again to remove");
  assert.match(text(), /is used by commander/);
  assert.equal(saved().templates.length, 1);
  press("\x1b");

  click("strong · high", "commander");
  click("none");
  assert.equal(users(), "not used");
  change();
  click("Remove");
  click("Press again to remove");
  assert.deepEqual(saved().templates, []);
  assert.equal(used.length, 1, "an empty place moves the commander nowhere");
});

test("keys: the search takes the first find, a name is typed, and an edit keeps the id", (t) => {
  const { press, text, saved, state } = open(t);
  // "+ New" of the models is the last button; then "Model" of the form, then the search.
  press("\x1b[A", "\x1b[A", ENTER, ENTER, ..."str", ENTER);
  assert.match(text(), /local\/strong/);
  press(..."Quick", DOWN, DOWN, ENTER);
  assert.deepEqual(saved().templates, [{ id: "m1", model: "local/strong", name: "Quick" }]);
  // The new model stands right below. Edit it and take its name away again.
  press(DOWN, ENTER);
  press(..."\x7f".repeat(5), DOWN, DOWN, ENTER);
  assert.deepEqual(saved().templates, [{ id: "m1", model: "local/strong" }]);
  press("\x1b");
  assert.equal(state.closed, 1);
});

test("debugger: A without B is said, and two equal models are refused", (t) => {
  const { click, text, saved, template } = open(t);
  template("local/strong", "high");
  template("local/strong", "low");
  click("–", "debugger A");
  click("strong · high");
  assert.match(text(), /Set both debugger A and B/);
  click("–", "debugger B");
  click("strong · low");
  assert.match(text(), /two different models/);
  assert.deepEqual(saved().roles.debugger, { main: "m1" });
});

test("presets: a new one is a copy, counts at once, and is named, used and deleted by clicks", (t) => {
  const { text, lines, click, press, used, switched, saved, template } = open(t);
  template("local/strong", "high");
  template("local/fast", "low");
  click("–", "coder");
  click("strong · high");
  assert.match(text(), /Preset +\[ ● Default \] \[ \+ New \]/);
  assert.ok(!text().includes("Delete"), "the only one stays");

  click("Duplicate");
  press(ENTER);
  assert.match(text(), /needs a name/);
  press(..."Cheap", ENTER);
  assert.match(text(), /\[ ○ Default \] \[ ● Cheap \]/);
  assert.deepEqual(switched, ["Cheap"]);
  assert.match(lines().find((line) => line.includes("coder"))!, /strong · high/);
  // Only the one that counts here is changed, and the commander goes along with it.
  click("strong · high", "coder");
  click("fast · low");
  click("–", "commander");
  click("fast · low");
  assert.deepEqual(used, [{ model: "local/fast", thinking: "low" }]);
  assert.deepEqual(saved().roles, { coder: { main: "m1" } });
  assert.deepEqual(saved().presets[1].roles, { coder: { main: "m2" }, commander: { main: "m2" } });
  // Behind each model stands who uses it, in the other presets too.
  assert.match(text(), /fast · low +commander, coder/);
  assert.match(text(), /strong · high +in Default/);

  click("○ Default");
  assert.deepEqual(switched, ["Cheap", "Default"]);
  assert.match(text(), /strong · high +coder/);
  click("● Default");
  assert.equal(switched.length, 2, "it is in use already");
  assert.equal(used.length, 1, "without a model for the commander it keeps the one it has");

  click("Rename");
  press(..."\x7f".repeat(7), ..."cheap", ENTER);
  assert.match(text(), /there is a preset "cheap" already/);
  press(..."\x7f".repeat(5), ..."Daily", ENTER);
  assert.match(text(), /● Daily/);
  assert.equal(switched.length, 2);

  click("Delete");
  assert.equal(saved().presets.length, 2);
  click("Press again to delete");
  assert.deepEqual(switched, ["Cheap", "Default", "Cheap"]);
  assert.deepEqual(saved().presets.map(({ name }: { name: string }) => name), ["Cheap"]);
  assert.deepEqual(used.at(-1), { model: "local/fast", thinking: "low" });
});

test("presets: /preset opens a list with what each has, and Enter takes the chosen one", (t) => {
  const single = open(t);
  assert.match(single.page.openPresets()!, /only one preset/);
  const templates = [{ id: "m1", model: "a/one" }, { id: "m2", model: "a/two" }];
  const presets = [{ id: "p1", name: "Daily" }, { id: "p2", name: "Cheap", roles: { coder: { main: "m2" }, planner: { main: "m2" } } }, { id: "p3", name: "None" }];
  const { page, text, press, switched, state } = open(t, JSON.stringify({ templates, roles: { coder: { main: "m1", backup: "m2" } }, presets }));
  assert.equal(page.openPresets(), undefined);
  assert.match(text(), /● Daily +one, two[^]*○ Cheap +two *│[^]*○ None +no models set/);
  press(ENTER);
  assert.deepEqual([switched, state.closed], [[], 1], "Enter alone keeps the one in use");
  page.openPresets();
  press(DOWN, ENTER);
  assert.deepEqual([switched, state.closed], [["Cheap"], 2]);
  page.openPresets();
  assert.match(text(), /○ Daily[^]*● Cheap/);
  press(ENTER);
  assert.equal(switched.length, 1);
  page.openPresets();
  press(..."dai", ENTER);
  assert.deepEqual(switched, ["Cheap", "Daily"]);
  const broken = open(t, "{");
  assert.match(broken.page.openPresets()!, /settings\.json/);
});

test("presets: what is wrong with one is said, and it can be put right", (t) => {
  const presets = [{ id: "p1", name: "Daily" }, { id: "p2", name: "Broken", roles: { coder: { main: "gone" } } }];
  const { text, click, saved } = open(t, JSON.stringify({ templates: [{ id: "m1", model: "a/right" }], roles: {}, presets }));
  click("○ Broken");
  assert.match(text(), /coder +missing[^]*"main" of "coder" names a template that is not there/);
  click("missing");
  click("right");
  assert.ok(!text().includes("not there"));
  assert.deepEqual(saved().presets[1].roles, { coder: { main: "m1" } });
});

test("places: the table keeps its columns, cuts long names, and gives the backup its own line in a narrow window", (t) => {
  const name = "A long name for a model ".repeat(2).trim();
  const templates = [{ id: "m1", model: "a/one", name }, { id: "m2", model: "a/two" }];
  const { page, lines } = open(t, JSON.stringify({ templates, roles: { coder: { main: "m1", backup: "m2" }, planner: { main: "m2", backup: "m1" } } }));
  const all = lines();
  const at = (seat: string) => all.find((line) => line.includes(`  ${seat}`))!;
  assert.equal(at("coder").indexOf("two"), at("planner").indexOf("A long"));
  assert.equal(at("coder").indexOf("two"), all.find((line) => line.includes("Main"))!.indexOf("Backup"));
  for (const width of [34, 50, 59, 60, 61, 76]) {
    const drawn = page.render(width).map(stripTerminalSequences);
    for (const line of drawn) assert.ok(visibleWidth(line) <= width, `${width}: ${line}`);
    assert.match(drawn.join("\n"), width < 60 ? /coder +A long[^]*backup +two/ : /coder +A long.*two/, String(width));
  }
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
    assert.match(drawn.join("\n"), / 30   -   \+   \? /, String(width));
  }
});

test("plugins: each has a switch for the agents and one for the commander", (t) => {
  const { page, text, click, saved, state } = open(t);
  page.open("plugins");
  assert.match(text(), /Nothing is installed/);
  const plugin = (name: string): Plugin => ({ id: `npm:${name}`, name, folder: `/made-up/${name}`, note: `About ${name}.`, free: {} });
  state.plugins = [plugin("one"), plugin("two")];
  assert.match(text(), /About one\./);
  // The switches stand on the line with the name, that of the agents first.
  click("○ Off", "two ");
  assert.deepEqual(saved().plugins, { "npm:two": { agents: true } });
  assert.ok(!text().includes("Restart the commander"));
  const place = () => text().split("\n").findIndex((line) => line.includes("two "));
  const before = place();

  click("○ Off", "two ");
  assert.deepEqual(saved().plugins, { "npm:two": { agents: true, commander: true } });
  // pi loads plugins only when it starts, so the page offers that.
  state.outdated = true;
  assert.equal(place(), before, "the switches stay under the pointer");
  click("Restart the commander");
  assert.equal(state.restarted, 1);

  // Removed from pi while it is switched on: that has to be seen, and it can still be switched off.
  state.plugins = [plugin("one")];
  assert.match(text(), /Not installed in pi any more/);
  click("● On", "npm:two");
  click("● On", "npm:two");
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
  assert.match(row(first), /○ Off +\? /);
  assert.match(row(second), /○ Off +\? /);
  click("Off", second);
  assert.deepEqual(saved().unattended, { form: { on: true } });
  assert.match(row(second), /● On, after 5 min +- +\+ +\? /);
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
  // A confirmation can go without any time, the form cannot.
  for (let i = 0; i < 5; i++) click("-", first);
  assert.match(row(first), /● On, at once +- +\+ +\? /);
  for (const _ of [10, 30, 60]) click("+", first);
  assert.match(row(first), /● On, after 1 min/);
  click("On, after 10 s", second);
  assert.deepEqual(saved().unattended.form, { on: false, seconds: 10 });
  for (const width of [34, 54, 74, 80, 81]) {
    const drawn = page.render(width).map(stripTerminalSequences);
    for (const line of drawn) assert.ok(visibleWidth(line) <= width, `${width}: ${line}`);
    // The narrowest one has them in two lines.
    assert.match(drawn.join("\n"), /● On, after 1 min +-[ │\n]+\+[ │\n]+\? /, String(width));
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
  assert.match(low.text(), /│ Limits /);
});

test("tabs: Tab and the arrows go around, a click opens one, and the window keeps its size", (t) => {
  const { lines, text, press, click, state } = open(t, undefined, 30);
  const TITLES = [/Counts for this space/, /Agents at once/, /Plugins of your pi/, /Always allowed/, /Where things are kept/];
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
  click("+ New", "Models  ");
  assert.match(text(), /New model[^]*Back \(Esc\)/);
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
  click("+ New", "Models  ");
  cross();
  assert.equal(state.closed, 2);
});

test("beside: a click there closes the window, but warns first when a form is not saved", (t) => {
  const { page, text, click, press, state } = open(t);
  page.clickBeside();
  assert.equal(state.closed, 1);
  // A form in which nothing was entered loses nothing.
  click("+ New", "Models  ");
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
