// The settings of the window: the presets of models with the places of each role, the models they are made of, the limits, the plugins, and what runs here. Only
// keys and clicks of the user reach them; the model of the commander has no way to change any of this.

import { Input, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { ANY, type Grant, shortFolder } from "../grants.ts";
import type { Plugin } from "../plugins.ts";
import { type Choice, LEVELS, type Limits, type Preset, type Seat, type Settings, type Slot, type Template, WAITING, type Waiting, debuggerIncomplete, labelOf } from "../roles.ts";
import { duration } from "../unattended.ts";
import { VERSION } from "../version.ts";
import { SEAT_HUES, bold, ink } from "./colors.ts";
import { type Button, type Row, Steps, grey, heading, yellow } from "./steps.ts";

/** A version that is to take over, and how far the change to it is. */
export interface Renewal {
  /** A newer one, or the one that runs when it only starts again for its plugins. */
  version: string;
  /** Offered to the user, being installed, tried out, or waiting for the commander to finish what it is doing. */
  step: "offered" | "installing" | "trying" | "waiting";
  /** Set while it is published but not installed on this computer. */
  away?: true;
}

/** What stands on the button that changes to another version. */
export const renewLabel = ({ version, step, away }: Renewal): string =>
  ({ offered: `${away ? "Update and restart" : "Restart dgrm"} (Ctrl+R)`, installing: `Installing dgrm ${version}...`, trying: `Trying dgrm ${version}...`, waiting: "Restarting when done (Ctrl+R to cancel)" })[step];

/** Says why there is such a button. */
export const renewText = ({ version, away }: Renewal): string =>
  version === VERSION
    ? "The commander starts again to change its plugins."
    : `dgrm ${version} is ${away ? "out" : "installed"}. This window still runs ${VERSION}.`;

/** How the page reads and changes the settings. */
export interface Store {
  /** Reads the settings as they are now. */
  read(): Settings;
  /** Applies one change (see `writeSettings`) and returns what counts then. */
  write(change: object): Settings;
  /** Uses the preset with this id for this space from now on. */
  choose(id: string): void;
  /** Tells whether the pi extension with the models of Antigravity is installed. */
  antigravity(): boolean;
  /** Lists the plugins that are installed in the user's pi. */
  plugins(): Plugin[];
  /** Tells whether the commander runs with other plugins than the user wants by now. pi loads them only when it starts. */
  outdated(): boolean;
  /** Names the places where dgrm keeps things on this computer. */
  places(): { name: string; path: string }[];
}

/** What the settings need from the window around them. */
export interface PageActions {
  /** The first model of the commander changed. */
  use(choice: Choice): void;
  /** This space uses the preset with this name from now on. */
  switched(name: string): void;
  /** The commander is to start again, with the plugins the user wants now. */
  restart(): void;
  /** The version that is to take over, if any. */
  renewal(): Renewal | undefined;
  /** Changes to that version, or gives that up while it waits. */
  renew(): void;
  /** The settings are left. */
  close(): void;
  /** The height of the settings in lines, their frame included. */
  height(): number;
}

/** The lines of the table with the places: who it is for, whose color it has, and the main place with its backup. */
const PLACES: { name: string; seat: Seat; slots: [Slot, Slot] }[] = [
  { name: "commander", seat: "commander", slots: ["main", "backup"] },
  { name: "planner", seat: "planner", slots: ["main", "backup"] },
  { name: "coder", seat: "coder", slots: ["main", "backup"] },
  { name: "debugger A", seat: "debugger", slots: ["main", "backup"] },
  { name: "debugger B", seat: "debugger", slots: ["main2", "backup2"] },
];

/** The room for the names in that table, with the space before and behind them. */
const PLACE_WIDTH = 14;

/** Below this room for each of its two columns, the backup gets a line of its own. */
const LEAST_CELL = 20;

/** Stands in a place without a model. */
const EMPTY = "–";

/** Marks what is chosen or switched on, and what is not. */
const mark = (on: boolean): string => (on ? "●" : "○");

/** Makes a small button without a block, so that rows of them can stand right below each other. */
const small = (label: string, press: Button["press"], hue: Button["hue"] = "blue"): Button => ({ label: ` ${label} `, plain: true, hue, press });

/** What the limits are called, and what the "?" beside each one shows. */
const LIMIT_TEXTS: Record<keyof Limits, { name: string; about: string }> = {
  agents: {
    name: "Agents at once",
    about:
      "How many agents the commander may have open in its space, those that rest included. Then one that is done is closed before another starts. " +
      "More agents do more at the same time, and use up your models faster.",
  },
  rounds: {
    name: "Ask me after failed reports",
    about:
      "After this many failures about the same work you are asked before it goes on, and after twice as many in the whole space. A failure " +
      "is an agent that could not finish or stopped without a report, or a debugger that found problems. When a debugger passes the work, " +
      "the failures of its folder are cleared; a message from you, or your yes, clears all. " +
      "So the commander cannot use up your models on the same problem over and over.",
  },
  minutes: {
    name: "Tell me when one instruction takes longer than (min)",
    about: "The agent is not stopped: it goes on, and you are told once for each instruction. Whether to wait or to interrupt it is up to you.",
  },
};

/** The room for the name of a limit: the longest one and a gap. */
const LIMIT_WIDTH = Math.max(...Object.values(LIMIT_TEXTS).map(({ name }) => name.length)) + 1;

/** What stands behind the name of a limit: the number, a gap and the three buttons. */
const LIMIT_REST = 4 + 2 + 11;

/** What the questions are called that can be answered without the user, and what the "?" beside each one shows. */
const WAITING_TEXTS: Record<Waiting, { name: string; about: string }> = {
  confirmations: {
    name: "Confirmations: agree",
    about:
      'The answer is the one that lets the work go on: "Yes", but never "Always allow" or "Allow this session". It counts for every question of the program: a push, which ' +
      "nobody can take back, a commit, a call of a plugin, or going on with an agent after you typed into its pane, and also " +
      "a landing that no debugger passed exactly as it is, and taking over a lock. Whether the work goes on after failed reports is agreed to only once: the next time " +
      "it waits for you, until you have answered, written or stopped something yourself. What you begin yourself, such as /new, always waits for you. Changes that are not " +
      "committed are left as they are. When you are asked which conversation may be read, it is the newest. A question " +
      "that you put aside waits for you, and what is refused without asking you stays refused. " +
      'With "at once" a question is not shown at all, so nobody can stop a push any more; the conversation still says what was agreed to. Only ' +
      "failed reports, a landing that no debugger passed and taking over a lock are shown then, for a minute.",
  },
  form: {
    name: "Questions in the form: take the advice",
    about:
      "The form is sent with what you filled in and, where you chose nothing, with what the commander recommends. Without a recommendation the " +
      "commander decides, but may not take that for a permission. A form that you put aside waits for you.",
  },
};

/** What the switch for the calls of agents is called, and what the "?" beside it shows. */
const CALLS_TEXT = {
  name: "Calls of agents: do not ask",
  about:
    "What an agent would ask the commander about runs at once, and nobody looks at it before. That lets through: the network, also sending " +
    "something out; reading and writing outside its folder; throwing away changes that are not committed, branches, tags and stashes, which are kept before as " +
    "always; amend, rebase, merge and switching the branch; installing programs and changing services or the keychain; and every tool of a plugin or an MCP server, also on a real phone. " +
    "Refused as before: a push, publishing, the known places of keys, logins and browser data, rewriting the whole history, steering terminals, and changing the settings or files of dgrm. " +
    "A planner still asks before it changes files, and so does a call that may change a folder with files of dgrm in it, the folder of pi, or a file that decides what runs later, such as ~/.zshrc. A device in use stays taken. " +
    "A key that lies anywhere else can be read. These rules catch mistakes and are no sandbox: a script can get around them. What ran is listed with the agent. The switch counts from the next call; a call that waits already is " +
    "still answered by the commander. Agents that an older dgrm started go on asking until they are opened again.",
};

/** The room for the name of such a question: the longest one and a gap. */
const WAITING_WIDTH = Math.max(...Object.values(WAITING_TEXTS).map(({ name }) => name.length)) + 2;

/** What stands behind the name: the switch, the time and its buttons, with the gaps. */
const WAITING_REST = 32;

/** The times between which the buttons go, in seconds. The file can hold any other. Only a confirmation can do without any time. */
const TIMES = [0, 10, 30, 60, 120, 180, 300, 600, 900, 1800, 3600];

/** The room for what is allowed for good, when its button stands on the same line. */
const ALLOWED_WIDTH = 34;

/** The room for the name of a plugin and for its first switch, when they stand on one line. */
const [PLUGIN_WIDTH, SWITCH_WIDTH] = [38, 10];

/** The pages of the settings, in the order of their tabs. */
const PARTS = { models: "Models", limits: "Limits", plugins: "Plugins", allowed: "Permissions", about: "About" };

/** One of the pages. */
export type Part = keyof typeof PARTS;

/** Names the models of a preset in one line, each once, in the order of the table. */
function summary({ slots }: Preset, templates: Template[]): string {
  const ids = PLACES.flatMap(({ seat, slots: places }) => places.map((slot) => slots[seat][slot]));
  const names = [...new Set(ids)].flatMap((id) => templates.filter((each) => each.id === id).map((each) => labelOf(each, templates)));
  return names.join(", ") || "no models set";
}

/** The settings. They keep no copy: every drawing reads the file, so a change from elsewhere shows. */
// TEST:settings.test.ts, plugins.test.ts[page]
export class SettingsWindow extends Steps {
  readonly #store: Store;
  readonly #actions: PageActions;
  /** The models pi offers; unknown until it answered. */
  #models?: string[];
  /** The limit, the kind of question or the switch whose explanation is open. */
  #explained?: keyof Limits | Waiting | "calls";

  /**
   * @param store - reads and writes the settings
   * @param actions - what the window does for them
   */
  constructor(store: Store, actions: PageActions) {
    super("Settings", () => actions.height(), () => actions.close());
    this.#store = store;
    this.#actions = actions;
    this.open();
  }

  /**
   * Starts at the first step of a page.
   *
   * @param part - which page
   * @param row - the row the keys are on; 0 is the one with the tabs
   */
  open(part: Part = "models", row = 1): void {
    this.#explained = undefined;
    const parts = Object.keys(PARTS) as Part[];
    const at = parts.indexOf(part);
    const pages: Record<Part, (width: number) => Row[]> = {
      models: (width) => this.#overview(width),
      limits: (width) => this.#limits(width),
      plugins: (width) => this.#plugins(width),
      allowed: (width) => [...this.#unattended(width), "", ...this.#calls(width), "", ...this.#allowed()],
      about: () => this.#about(),
    };
    this.begin({
      row,
      // Among the presets the keys begin with the one that counts, so that Enter does not switch by mistake.
      button: row ? (part === "models" ? this.#chosenAt() : 0) : at,
      tabs: { at, turn: (by, from) => this.open(parts[(at + by + parts.length) % parts.length], from ? 1 : 0) },
      head: () => ({
        buttons: [
          ...parts.map((each): Button => ({ label: PARTS[each], hue: each === part ? "blue" : undefined, press: () => this.open(each, 0) })),
          ...this.leave,
        ],
      }),
      rows: pages[part],
    });
  }

  /**
   * Takes the list of models of pi.
   *
   * @param models - as `provider/id`
   */
  setModels(models: string[]): void {
    this.#models = models;
  }

  /**
   * Opens the list of the presets to choose from, without the rest of the settings.
   *
   * @returns why there is nothing to choose; nothing when the list is open
   */
  // TEST:settings.test.ts[presets], ui.test.ts[preset]
  openPresets(): string | undefined {
    let { presets, preset }: Partial<Settings> = {};
    try {
      ({ presets, preset } = this.#store.read());
    } catch (error) {
      return (error as Error).message;
    }
    if (presets.length < 2) return "There is only one preset. Make another one with /setting.";
    const all = presets;
    this.begin({
      ...this.list(
        "Preset of this space",
        () => {
          const { templates } = this.#store.read();
          return all.map((each) => ({ label: `${mark(each.id === preset)} ${each.name}`, value: each.id, tail: summary(each, templates) }));
        },
        (id) => this.#switch(id),
      ),
      row: this.#chosenAt() + 1,
    });
    return undefined;
  }

  /** The number of the preset that counts here; 0 when the settings cannot be read. */
  #chosenAt(): number {
    try {
      const { presets, preset } = this.#store.read();
      return presets.findIndex(({ id }) => id === preset);
    } catch {
      return 0;
    }
  }

  /**
   * Does something with the settings. When it moves the commander to another model the window is told.
   *
   * @param act - what is done
   * @returns the settings that count then; nothing when it failed, which is shown
   */
  #apply(act: () => void): Settings | undefined {
    try {
      const before = this.#store.read().roles.commander[0];
      act();
      const settings = this.#store.read();
      const after = settings.roles.commander[0];
      if (after && (after.model !== before?.model || after.thinking !== before?.thinking)) this.#actions.use(after);
      return settings;
    } catch (error) {
      this.tell((error as Error).message.replace(/^the change: /, ""), "error");
      return undefined;
    }
  }

  /**
   * Applies a change.
   *
   * @param change - see `writeSettings`
   * @returns whether it was saved
   */
  #write(change: object): boolean {
    return this.#apply(() => this.#store.write(change)) !== undefined;
  }

  /** Uses another preset for this space. */
  #switch(id: string): void {
    if (this.#store.read().preset === id) return;
    const now = this.#apply(() => this.#store.choose(id));
    if (now) this.#actions.switched(now.presets.find((each) => each.id === id)!.name);
  }

  /** The presets and the places of the one that counts here. */
  // TEST:settings.test.ts[presets, places, clicks]
  #overview(width: number): Row[] {
    const settings = this.#store.read();
    const { templates, presets, preset, slots, lost } = settings;
    const here = presets.find(({ id }) => id === preset)!;
    const named = (id: string | undefined) => {
      const template = templates.find((each) => each.id === id);
      return template ? labelOf(template, templates) : id === undefined ? EMPTY : "missing";
    };
    const rows: Row[] = [
      {
        lead: `${heading("Preset")}  `,
        buttons: [
          ...presets.map(({ id, name }): Button => ({ label: `${mark(id === preset)} ${name}`, hue: id === preset ? "blue" : undefined, press: () => this.#switch(id) })),
          { label: "+ New", press: () => this.#name("New preset", "", (name) => ({ name })) },
        ],
      },
      lost ? yellow("The preset that this space used is gone, so this one counts.") : grey("Counts for this space. Agents that are open change with their next instruction."),
      "",
    ];

    // Two columns beside the names. What is longer is cut, so that they stay columns.
    const labels = PLACES.flatMap(({ seat, slots: places }) => places.map((slot) => named(slots[seat][slot])));
    const room = Math.floor((width - PLACE_WIDTH - 2) / 2);
    const stacked = room < LEAST_CELL;
    const cell = Math.min(Math.max(8, ...labels.map(visibleWidth)), stacked ? Math.max(1, width - PLACE_WIDTH) : room);
    let unavailable = false;
    const button = (seat: Seat, slot: Slot, title: string): Button => {
      const id = slots[seat][slot];
      const template = templates.find((each) => each.id === id);
      const gone = Boolean(template && this.#models && !this.#models.includes(template.model));
      if (gone) unavailable = true;
      const label = truncateToWidth(named(id), cell, "…");
      const hue = id === undefined ? "grey" : !template || gone ? "yellow" : undefined;
      return { label: label + " ".repeat(cell - visibleWidth(label)), plain: true, hue, press: () => this.#place(seat, slot, title) };
    };
    if (!stacked) rows.push(grey(`${" ".repeat(PLACE_WIDTH)}${"Main".padEnd(cell)}  Backup, when Main fails`));
    for (const { name, seat, slots: [main, backup] } of PLACES) {
      const lead = `  ${bold(ink(SEAT_HUES[seat])(name.padEnd(PLACE_WIDTH - 2)))}`;
      const [first, second] = [button(seat, main, name), button(seat, backup, `${name}, backup`)];
      // The buttons of a row have one space between them.
      if (stacked) rows.push({ lead, buttons: [first] }, { lead: grey("    backup".padEnd(PLACE_WIDTH)), buttons: [second] });
      else rows.push({ lead, buttons: [first, { ...second, label: ` ${second.label}` }] });
    }
    const trouble = Object.values(here.trouble);
    if (trouble.length) rows.push(...trouble.map((what) => yellow(`  ${what[0]!.toUpperCase()}${what.slice(1)}`)));
    else if (debuggerIncomplete(settings)) rows.push(yellow("  Set both debugger A and B, or neither: until then no debugger can be started."));
    if (unavailable) rows.push(yellow("  Models in yellow are not offered by pi now."));
    rows.push("", {
      lead: "  ",
      buttons: [
        { label: "Rename", press: () => this.#name("Rename the preset", here.name, (name) => ({ id: preset, name })) },
        { label: "Duplicate", press: () => this.#name(`A copy of ${here.name}`, "", (name) => ({ name, from: preset })) },
        ...(presets.length > 1 ? [{ label: this.armed === preset ? "Press again to delete" : "Delete", press: (armed?: string) => this.#delete(preset, armed) }] : []),
      ],
    });
    return rows;
  }

  /** Deletes a preset at the second press. The first one of those that are left counts here then. */
  #delete(preset: string, armed?: string): void {
    if (armed !== preset) return void (this.armed = preset);
    const now = this.#apply(() => this.#store.choose(this.#store.write({ removePreset: preset, prune: true }).presets[0]!.id));
    if (now) this.#actions.switched(now.presets[0]!.name);
  }

  /**
   * Asks for the name of a preset.
   *
   * @param title - what the step is for
   * @param old - the name it has
   * @param change - makes the change from the name, see `writeSettings`. A new preset counts here at once.
   */
  // TEST:settings.test.ts[presets]
  #name(title: string, old: string, change: (name: string) => { id?: string; name: string; from?: string }): void {
    const field = new Input({ prompt: "  > ", placeholder: "for example: Cheap", placeholderStyle: grey });
    field.setValue(old);
    const save = () => {
      const preset = change(field.getValue());
      let made: Preset | undefined;
      const saved = this.#apply(() => {
        made = this.#store.write({ preset }).presets.at(-1)!;
        if (preset.id === undefined) this.#store.choose(made.id);
      });
      if (!saved) return;
      this.back();
      // Row 1 has the presets; the keys go to the one that counts now.
      this.open();
      if (preset.id === undefined) this.#actions.switched(made!.name);
    };
    this.enter({
      row: 1,
      button: 0,
      field,
      head: () => ({ lead: `${heading(title)}  `, buttons: this.leave }),
      unsaved: () => field.getValue() !== old,
      rows: (width) => ["  Name (just type it)", ...field.render(width), "", { lead: "  ", buttons: [{ label: "Save", press: save }, { label: "Cancel", press: () => this.back() }] }],
    });
  }

  /** The limits, each with its explanation behind a button. */
  #limits(width: number): Row[] {
    const { limits } = this.#store.read();
    const rows: Row[] = [heading("Limits"), grey("For every commander on this computer."), ""];
    // In a narrow window the name gets a line of its own, or it would push the number out of sight.
    const narrow = width < 2 + LIMIT_WIDTH + LIMIT_REST;
    for (const limit of Object.keys(LIMIT_TEXTS) as (keyof Limits)[]) {
      const { name, about } = LIMIT_TEXTS[limit];
      const value = limits[limit];
      if (narrow) rows.push(`  ${name}`);
      rows.push({
        lead: `  ${narrow ? "" : name.padEnd(LIMIT_WIDTH)}${String(value).padStart(4)}  `,
        buttons: [
          small("-", () => this.#write({ limits: { [limit]: Math.max(1, value - 1) } })),
          small("+", () => this.#write({ limits: { [limit]: value + 1 } })),
          small("?", () => (this.#explained = this.#explained === limit ? undefined : limit), "grey"),
        ],
        below: this.#explained === limit ? `    ${grey(about)}` : undefined,
      });
    }
    return rows;
  }

  /** The plugins of the user's pi, each with a switch for the agents and one for the commander. */
  #plugins(width: number): Row[] {
    const settings = this.#store.read();
    /** A switch as a cell of the table. */
    const toggle = (on: boolean, press: () => void): Button => ({ label: `${mark(on)} ${on ? "On" : "Off"}`.padEnd(SWITCH_WIDTH), plain: true, hue: on ? "green" : undefined, press });
    /** A plugin with its switches and what it does. In a narrow window the switches get a line of their own. */
    const entry = (name: string, used: boolean, buttons: Button[], note: string): Row[] => {
      const text = (used ? bold : (each: string) => each)(name.padEnd(PLUGIN_WIDTH));
      const narrow = width < 2 + PLUGIN_WIDTH + 2 * SWITCH_WIDTH + 1 || name.length >= PLUGIN_WIDTH;
      return [...(narrow ? [`  ${text.trimEnd()}`, { lead: "    ", buttons }] : [{ lead: `  ${text}`, buttons }]), `    ${note}`];
    };
    const installed = this.#store.plugins();
    // The line is there in any case: a new one would move the switches away from under the pointer and the keys.
    const restart: Button = { label: "Restart the commander to apply this", hue: "red", press: () => this.#actions.restart() };
    const rows: Row[] = [
      { lead: `${heading("Plugins of your pi")}  `, buttons: this.#store.outdated() ? [restart] : [] },
      grey("For every commander on this computer. Agents take a change when they start, the commander after a restart."),
      grey("When a call is asked about, the commander decides for its agents and you decide for the commander."),
      "",
      grey(`  ${"".padEnd(PLUGIN_WIDTH)}${"Agents".padEnd(SWITCH_WIDTH)} Commander`),
    ];
    // One that was removed from pi while it was on stays in the list, or nobody could see that it is missing.
    const gone = Object.keys(settings.plugins).filter((id) => !installed.some((plugin) => plugin.id === id));
    for (const { id, name, note, missing } of [
      ...installed.map((plugin) => ({ ...plugin, missing: false })),
      ...gone.map((id) => ({ id, name: id, note: "Not installed in pi any more.", missing: true })),
    ]) {
      const buttons = (["agents", "commander"] as const).map((who) => {
        const on = settings.plugins[id]?.[who] === true;
        return toggle(on, () => void this.#write({ plugins: { [id]: { [who]: !on } } }));
      });
      // What nobody has switched on is written quietly, so that the others can be found.
      const used = Object.values(settings.plugins[id] ?? {}).includes(true);
      rows.push(...entry(name, used, buttons, (missing ? yellow : grey)(note)));
    }
    const more = this.#antigravity(settings, toggle, entry);
    if (!installed.length && !gone.length && !more.length) rows.push("", grey("  Nothing is installed. Install a plugin with pi, for example: pi install npm:pi-web-access"));
    return [...rows, ...more];
  }

  /** What is answered when the user does not do it, each with a switch and the time it waits before. It stands on top and keeps its height. */
  // TEST:settings.test.ts[unattended]
  #unattended(width: number): Row[] {
    const { unattended } = this.#store.read();
    const rows: Row[] = [
      heading("When you do not answer"),
      grey("On: a question is answered without you after this time. For every commander on this computer."),
      "",
    ];
    const narrow = width < 2 + WAITING_WIDTH + WAITING_REST;
    for (const kind of WAITING) {
      const { on, seconds } = unattended[kind];
      const { name, about } = WAITING_TEXTS[kind];
      const write = (change: object) => void this.#write({ unattended: { [kind]: change } });
      const less = TIMES.findLast((time) => time < seconds && (time > 0 || kind === "confirmations"));
      const more = TIMES.find((time) => time > seconds);
      rows.push(...(narrow ? [`  ${name}`] : []), {
        lead: `  ${narrow ? "" : name.padEnd(WAITING_WIDTH)}`,
        buttons: [
          { label: `${mark(on)} ${!on ? "Off" : seconds ? `On, after ${duration(seconds)}` : "On, at once"}`, plain: true, hue: on ? "yellow" : undefined, press: () => write({ on: !on }) },
          // Without the switch a time would mean nothing.
          ...(on ? [small("-", () => write({ seconds: less ?? seconds })), small("+", () => write({ seconds: more ?? seconds }))] : []),
          small("?", () => (this.#explained = this.#explained === kind ? undefined : kind), "grey"),
        ],
        below: this.#explained === kind ? `    ${grey(about)}` : undefined,
      });
    }
    return rows;
  }

  /** The switch that lets the calls of agents run without the commander. */
  // TEST:settings.test.ts[agent calls]
  #calls(width: number): Row[] {
    const { allowAgentCalls: on } = this.#store.read();
    const { name, about } = CALLS_TEXT;
    const narrow = width < 2 + WAITING_WIDTH + WAITING_REST;
    return [
      heading("When an agent would ask the commander"),
      grey("On: the call runs at once, and nobody looks at it before. For every commander on this computer."),
      "",
      ...(narrow ? [`  ${name}`] : []),
      {
        lead: `  ${narrow ? "" : name.padEnd(WAITING_WIDTH)}`,
        buttons: [
          { label: `${mark(on)} ${on ? "On" : "Off"}`, plain: true, hue: on ? "yellow" : undefined, press: () => void this.#write({ allowAgentCalls: !on }) },
          small("?", () => (this.#explained = this.#explained === "calls" ? undefined : "calls"), "grey"),
        ],
        below: this.#explained === "calls" ? `    ${grey(about)}` : undefined,
      },
    ];
  }

  /** What the user allowed for good, each with a button that takes it back. */
  #allowed(): Row[] {
    const { tools, commands, folders } = this.#store.read().allowed;
    const installed = this.#store.plugins();
    const rows: Row[] = [
      heading("Always allowed"),
      grey("What every commander on this computer does without asking you. It does not count for its agents."),
      grey("What you allowed for one session is not listed."),
    ];
    /** Lists some of it in a fixed order: what is allowed next must not move the others. */
    const list = (title: string, grants: Grant[], text: (grant: Grant) => string) => {
      if (!grants.length) return;
      rows.push("", `  ${title}`);
      const named = grants.map((grant) => ({ grant, name: text(grant) })).sort((one, other) => (one.name < other.name ? -1 : 1));
      for (const { grant, name } of named) {
        const buttons = [small("Ask me again", () => void this.#write({ allow: { grants: [grant], on: false } }))];
        // A long one gets lines of its own, or it would push its button out of sight.
        if (name.length > ALLOWED_WIDTH) rows.push(`    ${name}`, { lead: "    ", buttons });
        else rows.push({ lead: `    ${name.padEnd(ALLOWED_WIDTH)} `, buttons });
      }
    };
    for (const id of Object.keys(tools).sort()) {
      const plugin = installed.find((each) => each.id === id);
      const title = `${bold(plugin?.name ?? id)}${plugin ? "" : yellow("  not installed in pi any more")}`;
      list(title, tools[id]!.map((tool) => ({ plugin: id, tool })), (grant) => ("tool" in grant ? grant.tool : ""));
    }
    list(
      bold("Commands") + grey(commands.some((command) => command.includes(ANY)) ? `  ${ANY} is any path, number or variable` : ""),
      commands.map((command) => ({ command })),
      (grant) => ("command" in grant ? grant.command : ""),
    );
    list(
      bold("Folders to read") + grey("  with everything in them"),
      folders.map((folder) => ({ folder })),
      (grant) => ("folder" in grant ? shortFolder(grant.folder) : ""),
    );
    if (rows.length === 3) rows.push("", grey('  Nothing yet. When the commander asks you about a call, the button "Always allow" puts it here.'));
    return rows;
  }

  /** The switch for the models of Antigravity. Who neither has them nor uses them sees nothing of it. */
  #antigravity({ antigravity: on }: Settings, toggle: (on: boolean, press: () => void) => Button, entry: (name: string, used: boolean, buttons: Button[], note: string) => Row[]): Row[] {
    const installed = this.#store.antigravity();
    if (!installed && !on) return [];
    const note = installed ? grey("More models, for agents and commander. Its own tools stay switched off.") : yellow("The extension is not installed in pi.");
    return [
      ...entry("Antigravity (pi-antigravity-bridge)", on, [toggle(on, () => void this.#write({ antigravity: !on }))], note),
      // The user has to know it before the switch is pressed: their account is at stake.
      ...(on ? [] : [`    ${yellow("The terms of Antigravity may not allow this use: see the README of dogr-pi-commander.")}`]),
    ];
  }

  /** What runs here, whether a newer version waits, and where things are kept. */
  #about(): Row[] {
    const renewal = this.#actions.renewal();
    const places = this.#store.places();
    const widest = Math.max(...places.map(({ name }) => name.length));
    return [
      heading("Version"),
      "",
      {
        lead: `  dgrm ${VERSION}  `,
        buttons: renewal ? [{ label: renewLabel(renewal), hue: "red", press: () => this.#actions.renew() }] : [],
      },
      grey(`  ${renewal ? renewText(renewal) : "No newer version is known. This is looked up at the start and when you come back to this window."}`),
      "",
      heading("Where things are kept"),
      "",
      ...places.map(({ name, path }) => `  ${name.padEnd(widest)}  ${grey(path)}`),
    ];
  }

  /**
   * Lets the user choose the model and thinking level of one place directly from all models pi offers.
   *
   * @param seat - whose place it is
   * @param slot - which one
   * @param title - what it is called
   */
  // TEST:settings.test.ts[clicks, keys, debugger]
  #place(seat: Seat, slot: Slot, title: string): void {
    const settings = this.#store.read();
    const currentId = settings.slots[seat][slot];
    const current = settings.templates.find((each) => each.id === currentId);
    // For debugger A/B main slots, mark the model used by the other side so the user can tell them apart before clicking.
    const opposite = seat === "debugger" && (slot === "main" || slot === "main2") ? (slot === "main" ? "main2" : "main") : undefined;
    const otherModel = opposite ? settings.templates.find((each) => each.id === settings.slots.debugger[opposite])?.model : undefined;
    const otherLabel = opposite === "main" ? "debugger A" : "debugger B";

    this.enter(
      this.list(
        title,
        () => {
          if (!this.#models) return "Asking pi for its models...";
          if (!this.#models.length && currentId === undefined) return "pi offers no model. Log in to one with pi first.";
          const hasCurrent = Boolean(current && this.#models.includes(current.model));
          const list = [
            ...(hasCurrent ? [{ label: `${mark(true)} ${current!.model}`, value: current!.model, tail: current!.thinking ?? "default" }] : []),
            ...(currentId !== undefined ? [{ label: "none", value: "", tail: "clear this place" }] : []),
            ...this.#models
              .filter((model) => !hasCurrent || model !== current!.model)
              .map((model) => ({ label: model, value: model, ...(model === otherModel ? { tail: `used by ${otherLabel}` } : {}) })),
          ];
          return list;
        },
        (value) => {
          if (!value) {
            this.back();
            this.#write({ roles: { [seat]: { [slot]: null } }, prune: true });
            return;
          }
          this.#pickLevel(seat, slot, value, current);
        },
        true,
      ),
    );
  }

  /**
   * Lets the user choose the thinking level for a model just selected for a place. Escape returns to the model list; picking a level
   * closes both lists and saves immediately.
   *
   * @param seat - whose place it is
   * @param slot - which one
   * @param model - the chosen model (`provider/id`)
   * @param current - the template previously in this place, if any
   */
  // TEST:settings.test.ts[clicks, keys]
  #pickLevel(seat: Seat, slot: Slot, model: string, current?: Template): void {
    const levels = ["default", ...LEVELS];
    const active = current?.model === model ? (current.thinking ?? "default") : undefined;
    const activeIndex = active ? levels.indexOf(active) : -1;
    const short = model.slice(model.indexOf("/") + 1);
    this.enter({
      ...this.list(
        `Thinking · ${short}`,
        () => levels.map((level) => ({ label: active ? `${mark(level === active)} ${level}` : level, value: level })),
        (level) => {
          // Leave the model list below this step as well so the overview is shown with the saved choice.
          this.back();
          this.#write({ roles: { [seat]: { [slot]: { model, ...(level === "default" ? {} : { thinking: level }) } } } });
        },
      ),
      row: activeIndex >= 0 ? activeIndex + 1 : 1,
    });
  }
}
