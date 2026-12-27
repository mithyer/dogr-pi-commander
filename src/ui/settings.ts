// The settings of the window: the templates of the user with the places of each role, the limits, the plugins, and what runs here. Only
// keys and clicks of the user reach them; the model of the commander has no way to change any of this.

import { Input } from "@earendil-works/pi-tui";
import { ANY, type Grant, shortFolder } from "../grants.ts";
import type { Plugin } from "../plugins.ts";
import { type Choice, LEVELS, type Limits, PLUGIN_USERS, SEATS, type Seat, type Settings, type Slot, type Template, WAITING, type Waiting, debuggerIncomplete, labelOf } from "../roles.ts";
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

/** What the places of a role are called; the debugger has two seats, A and B. */
const PLACE_NAMES: Record<Slot, string> = { main: "Main", backup: "Backup", main2: "B", backup2: "B backup" };
const DEBUGGER_NAMES: Partial<Record<Slot, string>> = { main: "A", backup: "A backup" };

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
      "After this many failures in the space you are asked before an agent starts or gets a new instruction. A failure is an agent that " +
      "could not finish or stopped without a report, or a debugger that found problems. When a debugger passes the work, the failures of " +
      "its folder are cleared; a message from you, or your yes, clears all. " +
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
const LIMIT_REST = 4 + 2 + 17;

/** What the questions are called that can be answered without the user, and what the "?" beside each one shows. */
const WAITING_TEXTS: Record<Waiting, { name: string; about: string }> = {
  confirmations: {
    name: "Confirmations: agree",
    about:
      'The answer is the one that lets the work go on: "Yes", but never "Always allow". It counts for the questions of the program: a push, which ' +
      "nobody can take back, a commit, a call of a plugin, or going on with an agent after you typed into its pane. Changes that are not " +
      "committed are left as they are. When you are asked which conversation may be read, it is the newest. Whether the work goes on after " +
      "failed reports always waits for you, and so does what you begin yourself, such as /new. What is refused without asking you stays refused.",
  },
  form: {
    name: "Questions in the form: take the advice",
    about:
      "The form is sent with what you filled in and, where you chose nothing, with what the commander recommends. Without a recommendation the " +
      "commander decides, but may not take that for a permission. A form that you put aside waits for you.",
  },
};

/** The room for the name of such a question: the longest one and a gap. */
const WAITING_WIDTH = Math.max(...Object.values(WAITING_TEXTS).map(({ name }) => name.length)) + 2;

/** What stands behind the name: the switch, the time and its buttons, with the gaps. */
const WAITING_REST = 38;

/** The times between which the buttons go, in seconds. The file can hold any other. */
const TIMES = [10, 30, 60, 120, 180, 300, 600, 900, 1800, 3600];

/** The room for what is allowed for good, when its button stands on the same line. */
const ALLOWED_WIDTH = 34;

/** The pages of the settings, in the order of their tabs. */
const PARTS = { models: "Models", limits: "Limits", plugins: "Plugins", allowed: "Permissions", about: "About" };

/** One of the pages. */
export type Part = keyof typeof PARTS;

/** The settings. They keep no copy: every drawing reads the file, so a change from elsewhere shows. */
// TEST:settings.test.ts, plugins.test.ts[page]
export class SettingsWindow extends Steps {
  readonly #store: Store;
  readonly #actions: PageActions;
  /** The models pi offers; unknown until it answered. */
  #models?: string[];
  /** The limit or the kind of question whose explanation is open. */
  #explained?: keyof Limits | Waiting;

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
      models: () => this.#overview(),
      limits: (width) => this.#limits(width),
      plugins: () => this.#plugins(),
      allowed: (width) => [...this.#unattended(width), "", ...this.#allowed()],
      about: () => this.#about(),
    };
    this.begin({
      row,
      button: row ? 0 : at,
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
   * Applies a change. When it moves the commander to another model the window is told.
   *
   * @param change - see `writeSettings`
   * @returns whether it was saved
   */
  #write(change: object): boolean {
    try {
      const before = this.#store.read().roles.commander[0];
      const after = this.#store.write(change).roles.commander[0];
      if (after && (after.model !== before?.model || after.thinking !== before?.thinking)) this.#actions.use(after);
      return true;
    } catch (error) {
      this.tell((error as Error).message.replace(/^the change: /, ""), "error");
      return false;
    }
  }

  /** The templates and the places of each role. */
  #overview(): Row[] {
    const settings = this.#store.read();
    const { templates, slots } = settings;
    const named = (id: string | undefined) => {
      const template = templates.find((each) => each.id === id);
      return template ? labelOf(template, templates) : "none";
    };
    const rows: Row[] = [
      grey("Set for this computer: every commander here uses them. Agents take them when they start."),
      "",
      heading("Templates") + grey("  a model and a thinking level under a name"),
      "",
    ];
    // Buttons that stand right below each other look like one, so there is an empty line between them.
    for (const template of templates) {
      const users = SEATS.filter((seat) => Object.values(slots[seat]).includes(template.id));
      const notes = [
        users.length ? `used by ${users.join(", ")}` : "",
        this.#models && !this.#models.includes(template.model) ? "pi does not offer this model now" : "",
      ].filter(Boolean);
      rows.push({
        lead: `  ${labelOf(template, templates)}${notes.length ? grey(`  ${notes.join("; ")}`) : ""}  `,
        buttons: [
          { label: "Edit", press: () => this.#form(template) },
          {
            label: this.armed === template.id ? "Press again to remove" : "Remove",
            press: (armed) => {
              if (armed === template.id) this.#write({ removeTemplate: template.id });
              else this.armed = template.id;
            },
          },
        ],
      }, "");
    }
    rows.push({ lead: "  ", buttons: [{ label: "+ New template", press: () => this.#form() }] });
    rows.push("", heading("Roles") + grey("  the backup takes over when the main model fails"), "");
    for (const [index, seat] of SEATS.entries()) {
      const button = (slot: Slot): Button => ({
        label: `${(seat === "debugger" && DEBUGGER_NAMES[slot]) || PLACE_NAMES[slot]}: ${named(slots[seat][slot])}`,
        press: () => this.#place(seat, slot),
      });
      const pairs: Slot[][] = seat === "debugger" ? [["main", "main2"], ["backup", "backup2"]] : [["main", "backup"]];
      const name = (text: string) => bold(ink(SEAT_HUES[seat])(text.padEnd(10)));
      pairs.forEach((pair, at) => {
        if (index + at) rows.push("");
        rows.push({ lead: `  ${name(at ? "" : seat)} `, buttons: pair.map(button) });
      });
    }
    if (debuggerIncomplete(settings)) rows.push(yellow("  Set both debugger A and B, or neither: until then no debugger can be started."));
    return rows;
  }

  /** The limits, each with its explanation behind a button. */
  #limits(width: number): Row[] {
    const { limits } = this.#store.read();
    const rows: Row[] = [grey("Set for this computer: every commander here keeps to them."), ""];
    // In a narrow window the name gets a line of its own, or it would push the number out of sight.
    const narrow = width < 2 + LIMIT_WIDTH + LIMIT_REST;
    for (const [index, limit] of (Object.keys(LIMIT_TEXTS) as (keyof Limits)[]).entries()) {
      if (index) rows.push("");
      const { name, about } = LIMIT_TEXTS[limit];
      const value = limits[limit];
      if (narrow) rows.push(`  ${name}`);
      rows.push({
        lead: `  ${narrow ? "" : name.padEnd(LIMIT_WIDTH)}${String(value).padStart(4)}  `,
        buttons: [
          { label: "-", press: () => this.#write({ limits: { [limit]: Math.max(1, value - 1) } }) },
          { label: "+", press: () => this.#write({ limits: { [limit]: value + 1 } }) },
          { label: "?", press: () => (this.#explained = this.#explained === limit ? undefined : limit) },
        ],
        below: this.#explained === limit ? `    ${grey(about)}` : undefined,
      });
    }
    return rows;
  }

  /** The plugins of the user's pi, each with a switch for the agents and one for the commander. */
  #plugins(): Row[] {
    const settings = this.#store.read();
    const installed = this.#store.plugins();
    // The line is there in any case: a new one would move the switches away from under the pointer and the keys.
    const restart: Button = { label: "Restart the commander to apply this", hue: "red", press: () => this.#actions.restart() };
    const rows: Row[] = [
      { lead: `${heading("Plugins of your pi")}  `, buttons: this.#store.outdated() ? [restart] : [] },
      grey("What you installed in pi. All are off until you switch them on, for every commander on this computer."),
      grey("Agents take a change when they start, the commander after a restart. When a call is asked about, the commander decides for its agents and you decide for the commander."),
    ];
    // One that was removed from pi while it was on stays in the list, or nobody could see that it is missing.
    const gone = Object.keys(settings.plugins).filter((id) => !installed.some((plugin) => plugin.id === id));
    for (const { id, name, note, missing } of [
      ...installed.map((plugin) => ({ ...plugin, missing: false })),
      ...gone.map((id) => ({ id, name: id, note: "Not installed in pi any more.", missing: true })),
    ]) {
      const buttons = PLUGIN_USERS.map((who) => {
        const on = settings.plugins[id]?.[who] === true;
        const press = () => void this.#write({ plugins: { [id]: { [who]: !on } } });
        return { label: `${who === "agents" ? "Agents" : "Commander"}: ${on ? "On" : "Off"}`, press };
      });
      // What nobody has switched on is written quietly, so that the others can be found.
      const used = Object.values(settings.plugins[id] ?? {}).includes(true);
      rows.push("", { lead: `  ${(used ? bold : (text: string) => text)(name.padEnd(36))} `, buttons }, `  ${(missing ? yellow : grey)(note)}`);
    }
    const more = this.#antigravity(settings);
    if (!installed.length && !gone.length && !more.length) rows.push("", grey("  Nothing is installed. Install a plugin with pi, for example: pi install npm:pi-web-access"));
    return [...rows, ...more];
  }

  /** What is answered when the user does not do it, each with a switch and the time it waits before. It stands on top and keeps its height. */
  // TEST:settings.test.ts[unattended]
  #unattended(width: number): Row[] {
    const { unattended } = this.#store.read();
    const rows: Row[] = [
      heading("When you do not answer"),
      grey("Off: a question waits until you answer. On: it is answered without you after this time, for every commander on this computer."),
    ];
    const narrow = width < 2 + WAITING_WIDTH + WAITING_REST;
    for (const kind of WAITING) {
      const { on, seconds } = unattended[kind];
      const { name, about } = WAITING_TEXTS[kind];
      const write = (change: object) => void this.#write({ unattended: { [kind]: change } });
      const less = TIMES.findLast((time) => time < seconds);
      const more = TIMES.find((time) => time > seconds);
      rows.push("", ...(narrow ? [`  ${name}`] : []), {
        lead: `  ${narrow ? "" : name.padEnd(WAITING_WIDTH)}`,
        buttons: [
          { label: on ? `On, after ${duration(seconds)}` : "Off", hue: on ? "yellow" : undefined, press: () => write({ on: !on }) },
          // Without the switch a time would mean nothing.
          ...(on ? [{ label: "-", press: () => write({ seconds: less ?? seconds }) }, { label: "+", press: () => write({ seconds: more ?? seconds }) }] : []),
          { label: "?", press: () => (this.#explained = this.#explained === kind ? undefined : kind) },
        ],
        below: this.#explained === kind ? `    ${grey(about)}` : undefined,
      });
    }
    return rows;
  }

  /** What the user allowed for good, each with a button that takes it back. */
  #allowed(): Row[] {
    const { tools, commands, folders } = this.#store.read().allowed;
    const installed = this.#store.plugins();
    const rows: Row[] = [
      heading("Always allowed"),
      grey("What every commander on this computer does without asking you. Your agents are not affected: the commander decides for them."),
      grey("What you allowed for one session is not listed. It ends when that commander restarts or opens another conversation."),
    ];
    /** Lists some of it in a fixed order: what is allowed next must not move the others. */
    const list = (title: string, grants: Grant[], text: (grant: Grant) => string) => {
      if (!grants.length) return;
      rows.push("", `  ${title}`);
      const named = grants.map((grant) => ({ grant, name: text(grant) })).sort((one, other) => (one.name < other.name ? -1 : 1));
      for (const [at, { grant, name }] of named.entries()) {
        // As with the templates: buttons right below each other look like one.
        if (at) rows.push("");
        const buttons: Button[] = [{ label: "Ask me again", press: () => void this.#write({ allow: { grants: [grant], on: false } }) }];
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
  #antigravity({ antigravity: on }: Settings): Row[] {
    const installed = this.#store.antigravity();
    if (!installed && !on) return [];
    const press = () => void this.#write({ antigravity: !on });
    return [
      "",
      { lead: `  ${(on ? bold : (text: string) => text)("Antigravity (pi-antigravity-bridge)".padEnd(36))} `, buttons: [{ label: `Agents and commander: ${on ? "On" : "Off"}`, press }] },
      `  ${installed ? grey("More models. Its own tools stay switched off; it works with those of pi.") : yellow("The extension is not installed in pi.")}`,
      // The user has to know it before the switch is pressed: their account is at stake.
      ...(on ? [] : [`  ${yellow("The terms of Antigravity may not allow this use: see the README of dogr-pi-commander.")}`]),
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

  /** Opens the form for a new template, or for one that is there. */
  #form(template?: Template): void {
    const draft = { id: template?.id, model: template?.model, thinking: template?.thinking };
    const name = new Input({ prompt: "  > ", placeholder: "empty: named after the model and level", placeholderStyle: grey });
    name.setValue(template?.name ?? "");
    const save = () => {
      if (!draft.model) return this.tell("Choose a model first.", "error");
      const made = { id: draft.id, model: draft.model, thinking: draft.thinking, name: name.getValue() };
      if (this.#write({ template: made })) this.back();
    };
    this.enter({
      row: 1,
      button: 0,
      field: name,
      head: () => ({ lead: `${heading(draft.id ? "Change a template" : "New template")}  `, buttons: this.leave }),
      unsaved: () => draft.model !== template?.model || draft.thinking !== template?.thinking || name.getValue() !== (template?.name ?? ""),
      rows: (width) => [
        {
          lead: "  Model     ",
          buttons: [{ label: draft.model ?? "choose", press: () => this.#pickModel((model) => (draft.model = model)) }],
        },
        {
          lead: "  Thinking  ",
          buttons: [
            {
              label: draft.thinking ?? "default",
              press: () =>
                this.#choose(
                  "Thinking level",
                  () => ["default", ...LEVELS].map((level) => ({ label: level, value: level })),
                  (level) => (draft.thinking = level === "default" ? undefined : level),
                ),
            },
          ],
        },
        "",
        "  Name (just type it)",
        ...name.render(width),
        "",
        { lead: "  ", buttons: [{ label: "Save", press: save }, { label: "Cancel", press: () => this.back() }] },
      ],
    });
  }

  /** Lets the user choose one of the models of pi. */
  #pickModel(take: (model: string) => void): void {
    this.#choose(
      "Model",
      () => {
        if (!this.#models) return "Asking pi for its models...";
        if (!this.#models.length) return "pi offers no model. Log in to one with pi first.";
        return this.#models.map((model) => ({ label: model, value: model }));
      },
      take,
    );
  }

  /** Lets the user choose the template of one place. */
  #place(seat: Seat, slot: Slot): void {
    if (!this.#store.read().templates.length) return this.tell("Make a template first.", "error");
    const place = (seat === "debugger" && DEBUGGER_NAMES[slot]) || PLACE_NAMES[slot];
    this.#choose(
      `${seat}: ${place}`,
      () => {
        const { templates } = this.#store.read();
        return [{ label: "none", value: "" }, ...templates.map((each) => ({ label: labelOf(each, templates), value: each.id }))];
      },
      (id) => this.#write({ roles: { [seat]: { [slot]: id || null } } }),
    );
  }

  /** Opens a list to choose from. */
  #choose(...list: Parameters<Steps["list"]>): void {
    this.enter(this.list(...list));
  }
}
