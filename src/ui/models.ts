// The models page of the window: the templates of the user, the places of each role and the limits. Only keys and clicks of the user
// reach it; the model of the commander has no way to change any of this.

import {
  type Component,
  type Focusable,
  Input,
  Key,
  matchesKey,
  truncateToWidth,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { Plugin } from "../plugins.ts";
import { type Choice, LEVELS, type Limits, PLUGIN_USERS, SEATS, type Seat, type Settings, type Slot, type Template, debuggerIncomplete, labelOf } from "../roles.ts";
import { SEAT_HUES, bold, ink, inverse } from "./colors.ts";
import { buttonText } from "./frame.ts";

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
}

/** What the page needs from the window around it. */
export interface PageActions {
  /** The first model of the commander changed. */
  use(choice: Choice): void;
  /** The commander is to start again, with the plugins the user wants now. */
  restart(): void;
  /** The page is left. */
  close(): void;
  /** The height of the window in lines. */
  height(): number;
}

/** How a notice of the page is drawn. */
export type NoticeTone = "info" | "error";

/** Something of the page that can be pressed. */
interface Button {
  label: string;
  /** `armed` names what waited for a second press before this one. */
  press: (armed?: string) => void;
  /** Drawn without brackets: a row of a list. */
  plain?: boolean;
}

/** One line of the page: a plain text, or a text with buttons behind it and perhaps an explanation below, which moves into view with it. */
type Row = string | { lead?: string; buttons: Button[]; below?: string };

/** One step of the page: the overview, the form of a template or a list to choose from. */
interface View {
  /** Makes the lines from the present state. */
  rows: (width: number) => Row[];
  /** Takes what is typed. */
  field?: Input;
  /** Whether the field is a search: then a change puts the keys on the first find, which is row 1. */
  searches?: boolean;
  /** Which row with buttons, and which button of it, the keys are on. */
  row: number;
  button: number;
}

/** A button of a list to choose from. */
interface Option {
  label: string;
  value: string;
}

const grey = ink("grey");
const red = ink("red");
const yellow = ink("yellow");
/** The title of a part of the page. */
const heading = (text: string) => bold(ink("blue")(text));

/** What the places of a role are called; the debugger has two seats, A and B. */
const PLACE_NAMES: Record<Slot, string> = { main: "Main", backup: "Backup", main2: "B", backup2: "B backup" };
const DEBUGGER_NAMES: Partial<Record<Slot, string>> = { main: "A", backup: "A backup" };

/** What the limits are called, and what the "?" beside each one shows. */
const LIMIT_TEXTS: Record<keyof Limits, { name: string; about: string }> = {
  agents: {
    name: "Agents at once",
    about:
      "How many agents the commander may have open in its space, those that rest included. Then it has to close one before it starts another. " +
      "More agents do more at the same time, and use up your models faster.",
  },
  rounds: {
    name: "Ask me after failed reports",
    about:
      "After this many failures in the space you are asked before an agent starts or gets a new instruction. An agent that stops without a " +
      "report counts as well. A check that passes clears the failures of its folder; a message from you, or your yes, clears all. " +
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

/** Which page is shown first: the one of the models and limits, or the one of the plugins. */
export type Part = "models" | "plugins";

/** The pages behind the buttons of the window. It keeps no copy of the settings: every drawing reads them, so a change from elsewhere shows. */
// TEST:models.test.ts, plugins.test.ts[page]
export class ModelsPage implements Component, Focusable {
  focused = false;
  readonly #store: Store;
  readonly #actions: PageActions;
  /** The steps that were entered; the last one is shown. */
  #views: View[] = [];
  /** The models pi offers; unknown until it answered. */
  #models?: string[];
  #notice?: { text: string; tone: NoticeTone };
  /** The template whose removal waits for the second press. */
  #removing?: string;
  /** The limit whose explanation is open. */
  #explained?: keyof Limits;
  /** The first line that is shown. */
  #top = 0;
  /** Whether the view moves with the keys. The wheel turns this off until the next key. */
  #follow = true;
  /** The width of the last drawing. */
  #width = 80;
  /** Where each button was drawn. */
  #places: { line: number; from: number; to: number; row: number; button: number }[] = [];

  /**
   * @param store - reads and writes the settings
   * @param actions - what the window does for the page
   */
  constructor(store: Store, actions: PageActions) {
    this.#store = store;
    this.#actions = actions;
  }

  /**
   * Starts at the first step of a page.
   *
   * @param part - which page
   */
  open(part: Part = "models"): void {
    this.#views = [{ row: 0, button: 0, rows: (width) => (part === "plugins" ? this.#plugins() : this.#overview(width)) }];
    this.#notice = undefined;
    this.#removing = undefined;
    this.#explained = undefined;
    this.#top = 0;
    this.#follow = true;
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
   * Shows a line about what just happened.
   *
   * @param text - the line
   * @param tone - whether it tells of a mistake
   */
  tell(text: string, tone: NoticeTone): void {
    this.#notice = { text, tone };
  }

  invalidate(): void {}

  render(width: number): string[] {
    this.#width = width;
    const view = this.#view;
    const rows = this.#rows(view, width);
    const count = rows.filter((row) => typeof row !== "string").length;
    view.row = Math.max(0, Math.min(view.row, count - 1));
    const lines: string[] = [];
    this.#places = [];
    let pressable = -1;
    /** The line of the button the keys are on. */
    let focus = 0;
    /** The last line that belongs to that button. */
    let end = 0;
    const write = (text: string) => {
      // What goes on in the next line stays under the first.
      const indent = visibleWidth(text) > width ? /^ */.exec(text)![0] : "";
      lines.push(...(visibleWidth(text) > width ? wrapTextWithAnsi(text.slice(indent.length), Math.max(1, width - indent.length)).map((line) => indent + line) : [text]));
    };
    for (const row of rows) {
      if (typeof row === "string") {
        write(row);
        continue;
      }
      pressable++;
      const selected = pressable === view.row;
      if (selected) view.button = Math.max(0, Math.min(view.button, row.buttons.length - 1));
      let line = row.lead ?? "";
      let column = visibleWidth(line);
      row.buttons.forEach((button, at) => {
        const on = selected && at === view.button;
        const whole = button.plain ? (on ? inverse(button.label) : button.label) : buttonText(button.label, "grey", on);
        // What does not fit goes on in the next line.
        if (column + (at ? 1 : 0) + visibleWidth(whole) > width && column > 4) {
          lines.push(truncateToWidth(line, width));
          line = "    ";
          column = 4;
        } else if (at) {
          line += " ";
          column++;
        }
        const text = truncateToWidth(whole, Math.max(1, width - column));
        const size = visibleWidth(text);
        this.#places.push({ line: lines.length, from: column, to: column + size, row: pressable, button: at });
        if (on) focus = lines.length;
        line += text;
        column += size;
      });
      lines.push(truncateToWidth(line, width));
      if (selected) end = focus;
      if (row.below) {
        write(row.below);
        if (selected) end = lines.length - 1;
      }
    }

    const height = Math.max(1, this.#actions.height());
    if (this.#follow) {
      // The first buttons come with the head of the page.
      if (focus < height && view.row === 0) this.#top = 0;
      else if (focus < this.#top) this.#top = focus;
      // In a window that is too low for the whole explanation the button stays in sight.
      else if (end >= this.#top + height) this.#top = Math.min(focus, end - height + 1);
    }
    this.#top = Math.max(0, Math.min(this.#top, lines.length - height));
    return lines.slice(this.#top, this.#top + height);
  }

  handleInput(data: string): void {
    const view = this.#view;
    const buttons = this.#rows(view, this.#width).filter((row) => typeof row !== "string");
    this.#follow = true;
    /** Goes some rows up or down, around the ends. */
    const move = (by: number) => {
      view.row = (view.row + by + buttons.length) % Math.max(1, buttons.length);
    };
    const across = buttons[view.row]?.buttons.length ?? 0;
    if (matchesKey(data, Key.escape)) this.#back();
    else if (matchesKey(data, Key.up) || matchesKey(data, Key.shift("tab"))) move(-1);
    else if (matchesKey(data, Key.down) || matchesKey(data, Key.tab)) move(1);
    else if (matchesKey(data, Key.enter)) this.#press();
    // In a row with several buttons the arrows choose one; else they move the cursor of the field.
    else if (across > 1 && matchesKey(data, Key.left)) view.button = (view.button + across - 1) % across;
    else if (across > 1 && matchesKey(data, Key.right)) view.button = (view.button + 1) % across;
    else if (view.field) {
      const before = view.field.getValue();
      view.field.handleInput(data);
      if (view.field.getValue() !== before) {
        this.#notice = undefined;
        if (view.searches) view.row = 1;
      }
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "wheel") {
      this.#follow = false;
      this.#top += event.wheelDelta ?? 0;
      return { handled: true, render: true };
    }
    if (event.type !== "click" || event.button !== "left") return undefined;
    const line = event.y + this.#top;
    const place = this.#places.find((each) => each.line === line && event.x >= each.from && event.x < each.to);
    if (!place) return undefined;
    this.#view.row = place.row;
    this.#view.button = place.button;
    this.#follow = true;
    this.#press();
    return { handled: true, render: true };
  }

  /** The step that is shown. */
  get #view(): View {
    if (!this.#views.length) this.open();
    return this.#views.at(-1)!;
  }

  /** The lines of a step. A settings file with a mistake is named instead of ending the window. */
  #rows(view: View, width: number): Row[] {
    if (view.field) view.field.focused = this.focused;
    try {
      return view.rows(width);
    } catch (error) {
      return [{ buttons: [{ label: "Done (Esc)", press: () => this.#actions.close() }] }, "", red((error as Error).message)];
    }
  }

  /** Presses the button the keys are on. */
  #press(): void {
    const view = this.#view;
    const button = this.#rows(view, this.#width).filter((row) => typeof row !== "string")[view.row]?.buttons[view.button];
    if (!button) return;
    // Every press ends the wait for a second one.
    const armed = this.#removing;
    this.#removing = undefined;
    this.#notice = undefined;
    button.press(armed);
  }

  /** Goes one step back, and from the overview out of the page. */
  #back(): void {
    this.#notice = undefined;
    this.#removing = undefined;
    if (this.#views.length > 1) this.#views.pop();
    else this.#actions.close();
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

  /** The templates, the places of each role and the limits. */
  #overview(width: number): Row[] {
    const settings = this.#store.read();
    const { templates, slots, limits } = settings;
    const named = (id: string | undefined) => {
      const template = templates.find((each) => each.id === id);
      return template ? labelOf(template, templates) : "none";
    };
    const rows: Row[] = [
      { lead: `${heading("Models")}  `, buttons: [{ label: "Done (Esc)", press: () => this.#actions.close() }] },
      grey("Set for this computer: every commander here uses them. Agents take them when they start."),
      ...(this.#notice ? [(this.#notice.tone === "error" ? red : yellow)(this.#notice.text)] : []),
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
            label: this.#removing === template.id ? "Press again to remove" : "Remove",
            press: (armed) => {
              if (armed === template.id) this.#write({ removeTemplate: template.id });
              else this.#removing = template.id;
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
    rows.push("", heading("Limits"), "");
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
    const head: Button[] = [{ label: "Done (Esc)", press: () => this.#actions.close() }];
    // It stands in a line that is there anyway: a new one would move the switches away from under the pointer and the keys.
    if (this.#store.outdated()) head.push({ label: "Restart the commander to apply this", press: () => this.#actions.restart() });
    const rows: Row[] = [
      { lead: `${heading("Plugins")}  `, buttons: head },
      grey("What you installed in pi. All are off until you switch them on, for every commander on this computer."),
      grey("Agents take a change when they start, the commander after a restart. When a call is asked about, the commander decides for its agents and you decide for the commander."),
      ...(this.#notice ? [(this.#notice.tone === "error" ? red : yellow)(this.#notice.text)] : []),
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

  /** Opens the form for a new template, or for one that is there. */
  #form(template?: Template): void {
    const draft = { id: template?.id, model: template?.model, thinking: template?.thinking };
    const name = new Input({ prompt: "  > ", placeholder: "empty: named after the model and level", placeholderStyle: grey });
    name.setValue(template?.name ?? "");
    const save = () => {
      if (!draft.model) return this.tell("Choose a model first.", "error");
      const made = { id: draft.id, model: draft.model, thinking: draft.thinking, name: name.getValue() };
      if (this.#write({ template: made })) this.#views.pop();
    };
    this.#views.push({
      row: 0,
      button: 0,
      field: name,
      rows: (width) => [
        heading(draft.id ? "Change a template" : "New template"),
        ...(this.#notice ? [(this.#notice.tone === "error" ? red : yellow)(this.#notice.text)] : []),
        "",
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
                this.#pick(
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
        { lead: "  ", buttons: [{ label: "Save", press: save }, { label: "Cancel", press: () => this.#back() }] },
      ],
    });
  }

  /** Lets the user choose one of the models of pi. */
  #pickModel(take: (model: string) => void): void {
    this.#pick(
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
    this.#pick(
      `${seat}: ${place}`,
      () => {
        const { templates } = this.#store.read();
        return [{ label: "none", value: "" }, ...templates.map((each) => ({ label: labelOf(each, templates), value: each.id }))];
      },
      (id) => this.#write({ roles: { [seat]: { [slot]: id || null } } }),
    );
  }

  /**
   * Shows a list to choose from, with a search.
   *
   * @param title - what is chosen
   * @param options - the list, or a line that says why there is none
   * @param take - gets the value of the chosen one
   */
  #pick(title: string, options: () => Option[] | string, take: (value: string) => void): void {
    const filter = new Input({ prompt: "  > ", placeholder: "type to search", placeholderStyle: grey });
    this.#views.push({
      // Row 0 is "Back"; Enter has to take the first find.
      row: 1,
      button: 0,
      field: filter,
      searches: true,
      rows: (width) => {
        const all = options();
        const words = filter.getValue().toLowerCase().split(/\s+/).filter(Boolean);
        const found = typeof all === "string" ? [] : all.filter(({ label }) => words.every((word) => label.toLowerCase().includes(word)));
        return [
          { lead: `${heading(title)}  `, buttons: [{ label: "Back (Esc)", press: () => this.#back() }] },
          ...filter.render(width),
          ...(typeof all === "string" ? [`  ${all}`] : []),
          ...found.map(({ label, value }) => ({
            lead: "  ",
            buttons: [{ label, plain: true, press: () => { this.#views.pop(); take(value); } }],
          })),
        ];
      },
    });
  }
}
