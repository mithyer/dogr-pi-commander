// Reads the picture that `dgrs shell world` prints. Only the fields the commander needs are named here.

/** A terminal as dgrs shows it. */
export interface WorldPane {
  /** The id; `native` is the short one (`t1`). */
  id: { native: string };
  /** The folder the terminal was started in or moved to. */
  cwd?: string;
  /** The title the program set, if any. */
  title?: string;
  /** The program in front. */
  foreground?: { name?: string; cwd?: string; argv?: string[] };
  /** What the backend knows about an agent in the terminal. */
  activity?: { state?: string; failed?: boolean; since?: number };
  /** The labels on the terminal. */
  labels?: Record<string, string>;
}

/** A space with its tabs. */
export interface WorldSpace {
  /** The id; `native` is the value of the label `herdr.space`. */
  id: { native: string };
  /** The name a person sees. */
  label?: string;
  /** True for the place where terminals without a space are collected. */
  implicit?: boolean;
  /** The tabs with their panes. */
  tabs: { label?: string; panes: WorldPane[] }[];
}

/** Everything a backend shows. */
export interface World {
  /** The computers; `origin` is `host` for the one the backend runs on. */
  machines: { id: { machine: string }; origin?: string; workspaces: WorldSpace[] }[];
}

/** The space a commander belongs to. */
export interface Home {
  /** The id of the computer. */
  machine: string;
  /** The id of the space. */
  space: string;
}

/** What the commander says about one pane. */
export interface PaneFacts {
  /** The id of the terminal. */
  terminal: string;
  /** The id of its space, when that is not the home space but one of a worktree. */
  space?: string;
  /** The name of the tab. */
  tab: string;
  /** The name of the program in front. Its arguments are left out: they can hold a password or a token. */
  program: string;
  /** The folder the program works in. */
  folder: string;
  /** The title the program set, or an empty text. */
  title: string;
  /** `idle`, `working`, `blocked`, `done` or `unknown`. */
  state: string;
  /** Whether the last turn of the agent failed. */
  failed: boolean;
  /** Whose pane it is: the commander's own, an agent it directs, or one of the user. */
  owner: "commander" | "directed" | "user";
  /** The id of the task, when the commander started the agent in it. */
  task?: string;
}

/** The label on every terminal the commander starts; its value is the id of the home space. */
export const DIRECTED_LABEL = "dogr.commander";

/** The label with the role of an agent the commander started. */
export const ROLE_LABEL = "dogr.role";

/** The label with the id of the task of an agent the commander started. */
export const TASK_LABEL = "dogr.task";

/**
 * Makes the id of the space of a worktree. It is made of the id of the home space, so that everybody can tell from the id alone whose
 * it is, also after a restart.
 *
 * @param home - the id of the home space
 * @param number - the number of the worktree
 * @returns the id
 */
// TEST:world.test.ts[worktree spaces]
export function worktreeSpace(home: string, number: number): string {
  return `${home}.w${number}`;
}

/**
 * Tells to which home space the space of a worktree belongs.
 *
 * @param space - the id of a space
 * @returns the id of the home space, or undefined when it is not the space of a worktree
 */
// TEST:world.test.ts[worktree spaces]
export function homeOf(space: string): string | undefined {
  return /^(.+)\.w\d+$/.exec(space)?.[1];
}

/**
 * Tells the number of the space of a worktree.
 *
 * @param space - the id of a space
 * @returns the number, or undefined when it is not the space of a worktree or the number is too large to count on
 */
// TEST:world.test.ts[worktree spaces]
export function numberOf(space: string): number | undefined {
  const number = homeOf(space) === undefined ? NaN : Number(/\d+$/.exec(space)![0]);
  return number < Number.MAX_SAFE_INTEGER ? number : undefined;
}

/** The longest text that is taken over from a pane. */
const MAX_TEXT = 160;

/**
 * Makes one harmless line of a text that a program chose: no control characters, no line breaks, limited length.
 *
 * @param text - the text, if there is any
 * @returns the line, or an empty text
 */
// TEST:world.test.ts[oneLine]
export function oneLine(text: string | undefined): string {
  const line = harmless(text ?? "").replace(/ +/g, " ").trim();
  return line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT - 3)}...` : line;
}

/**
 * Names the program in front. pi runs in node, which the backend names; pi puts its own name over the first word of its command
 * line, so that one word is looked at. No part of a command line is passed on: it can hold a password.
 */
// TEST:world.test.ts[pi]
function programOf(foreground: WorldPane["foreground"]): string {
  const name = oneLine(foreground?.name);
  if (name === "node" && foreground?.argv?.[0]?.split(/[/\\]/).pop() === "pi") return "pi";
  return name || "unknown";
}

/** Replaces control characters and line breaks by a space. */
function harmless(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ");
}

/**
 * Finds the space a terminal is in. Only the backend's own computer is searched, because terminals of connected computers use the
 * same short ids.
 *
 * @param world - the picture
 * @param terminal - the id of the terminal
 * @returns the space
 * @throws Error when the terminal is not there, or belongs to no space
 */
// TEST:world.test.ts[findHome]
export function findHome(world: World, terminal: string): Home {
  for (const machine of world.machines.filter((m) => m.origin === "host")) {
    for (const space of machine.workspaces) {
      if (!space.tabs.some((tab) => tab.panes.some((pane) => pane.id.native === terminal))) continue;
      if (space.implicit) throw new Error("This terminal belongs to no space. Start the commander in a pane of a space.");
      if (homeOf(space.id.native)) throw new Error("This space is a worktree of another commander. Start the commander in a space of its own.");
      return { machine: machine.id.machine, space: space.id.native };
    }
  }
  throw new Error(`The backend does not show this terminal (${terminal}).`);
}

/**
 * Tells whether a terminal still exists on the backend's own computer, in whatever space.
 *
 * @param world - the picture
 * @param terminal - the id of the terminal
 * @returns true when it is there
 */
// TEST:world.test.ts[hasTerminal]
export function hasTerminal(world: World, terminal: string): boolean {
  return world.machines.some(
    (m) =>
      m.origin === "host" &&
      m.workspaces.some((s) => s.tabs.some((t) => t.panes.some((pane) => pane.id.native === terminal))),
  );
}

/**
 * Lists the folders in which agents of the user work outside of this space and its worktrees. Only the folders leave: nothing else of
 * another space is told.
 *
 * @param world - the picture
 * @param home - the space
 * @returns one folder for each such pane on the backend's own computer
 */
// TEST:world.test.ts[busyElsewhere]
export function busyElsewhere(world: World, home: Home): string[] {
  const machine = world.machines.find((m) => m.id.machine === home.machine);
  const others = (machine?.workspaces ?? []).filter((s) => s.id.native !== home.space && homeOf(s.id.native) !== home.space);
  return others.flatMap((space) =>
    space.tabs.flatMap((tab) =>
      tab.panes.flatMap((pane) =>
        // An agent of another commander has the label; `neighbors` tells of those.
        !pane.labels?.[DIRECTED_LABEL] && pane.activity?.state === "working" ? [harmless(pane.foreground?.cwd ?? pane.cwd ?? "").trim()] : [],
      ),
    ),
  );
}

/**
 * Lists the panes of one space and of its worktrees, and nothing else.
 *
 * @param world - the picture
 * @param home - the space
 * @param self - the id of the commander's own terminal
 * @returns the name of the space and its panes
 * @throws Error when the space is gone
 */
// TEST:world.test.ts[factsOf]
export function factsOf(world: World, home: Home, self: string): { name: string; panes: PaneFacts[] } {
  const machine = world.machines.find((m) => m.id.machine === home.machine);
  const space = machine?.workspaces.find((s) => s.id.native === home.space);
  if (!space) throw new Error("The space of this commander is gone.");
  const all = [space, ...machine!.workspaces.filter((s) => homeOf(s.id.native) === home.space)];
  const tabs = all.flatMap((s) => s.tabs.map((tab) => ({ ...tab, space: s.id.native })));
  const panes = tabs.flatMap((tab) =>
    tab.panes.map((pane): PaneFacts => {
      const directed = pane.labels?.[DIRECTED_LABEL] === home.space;
      return {
        terminal: pane.id.native,
        ...(tab.space === home.space ? {} : { space: tab.space }),
        tab: oneLine(tab.label),
        program: programOf(pane.foreground),
        // Never cut short: folders are compared with each other.
        folder: harmless(pane.foreground?.cwd ?? pane.cwd ?? "").trim(),
        title: oneLine(pane.title),
        state: oneLine(pane.activity?.state) || "unknown",
        failed: pane.activity?.failed === true,
        owner: pane.id.native === self ? "commander" : directed ? "directed" : "user",
        ...(directed ? { task: oneLine(pane.labels?.[TASK_LABEL]) } : {}),
      };
    }),
  );
  return { name: oneLine(space.label) || home.space, panes };
}
