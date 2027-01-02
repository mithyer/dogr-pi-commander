// What the parts of the commander share: the space, the questions, the settings, the reminders and the few values that more than one of
// them changes. Whatever only one part needs stays in that part.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Named, OpenQuestions } from "../ask.ts";
import { Delivery, type Undelivered } from "../delivery.ts";
import type { Crew } from "../crew.ts";
import type { FollowUp } from "../followup.ts";
import { Reminders } from "../reminders.ts";
import type { ReleaseNames } from "../locks.ts";
import { PRESET_VAR, chosenPreset } from "../preset.ts";
import { type Settings, readSettings, settingsFile } from "../roles.ts";
import type { SpaceScope } from "../scope.ts";
import type { Threads } from "../threads.ts";
import type { Worktrees } from "../worktrees.ts";

/** Asks the user a yes-or-no question that begins with what it is for. */
export type Ask = (kind: Named, question: string) => Promise<boolean>;

/** What every tool works with. */
export interface Parts {
  /** The space. */
  scope: SpaceScope;
  /** Its agents. */
  crew: Crew;
  /** The worktrees the commander made for it. */
  trees: Worktrees;
  /** The persisted one-shot wake-ups of this space. */
  followup: FollowUp;
  /** Its threads: the goals that stand side by side. */
  threads: Threads;
  /** The notes that did not reach the conversation yet. */
  undelivered: Undelivered;
}

/** An answer that came after its call had ended and that the model was not told of yet. */
export interface Untold {
  /** The call that asked, as in `Matter`. */
  call: string;
  /** Whether it is a yes. */
  yes: boolean;
  /** What the model is to be told. */
  said: string;
  /** Tells whether its thread ended or was parked since the question came up, so that nobody needs it. */
  over: () => boolean;
  /** Takes away the note that it could be lost. */
  drop: () => void;
}

/** How the calls begin that stand for the question after too many failures. All tools that set an agent to work share it. */
export const FAILURES = "failures ";

/** What the parts of the commander share. The fields that are not `readonly` are changed by more than one of them. */
export interface Context {
  /** The interface of pi for extensions. */
  readonly pi: ExtensionAPI;
  /** The space and its agents, once the claim was checked; every tool waits for it. */
  opened: Promise<Parts> | undefined;
  /** What the releases are called in the calls of this commander; nothing before they were looked up. Never saved, see {@link ReleaseNames}. */
  releases: ReleaseNames | undefined;
  /** How many calls wait until a taking over is decided. They say themselves what came of it, so the watch must not say it before them. */
  deciding: number;
  /** When the user last decided something, in milliseconds. Failures before that do not count towards the limit any more. */
  userSpoke: number;
  /** The questions of agents that the model was shown, as `task:number`. It can allow no other one. */
  readonly read: Set<string>;
  /** The panes the user said no to. They are not asked about again until the user writes to the commander. */
  readonly hidden: Set<string>;
  /** How many messages about agents started a turn or were to go along with one. */
  woke: number;
  /** The messages about agents that pi was given and did not write into the conversation yet. */
  readonly delivery: Delivery;
  /** What the model was told and did not deal with yet. */
  readonly reminders: Reminders;
  /** The questions that do not hold up the work, and what the user agreed to there. */
  readonly questions: OpenQuestions;
  /** The answers that wait until the model is at rest, the oldest first. */
  untold: Untold[];
  /** How often the user stopped the work or left the conversation. An answer from before that is told to nobody. */
  stops: number;
  /** The file with the settings of the user. */
  readonly file: string;
  /** Reads the settings with the preset that the user chose for this space. */
  readonly settingsNow: () => Settings;
  /** What the user allowed for this session only. It is kept nowhere else, so it ends with this pi. */
  passing: { commands: string[]; folders: string[]; programs: string[] };
}

/**
 * Makes what the parts share, for a commander that has not opened its space yet.
 *
 * @param pi - the interface of pi for extensions
 * @param askWait - how long a call waits for an answer that may come later, in milliseconds
 * @returns the shared values
 */
export function makeContext(pi: ExtensionAPI, askWait: number): Context {
  const file = settingsFile(process.env);
  return {
    pi,
    opened: undefined,
    releases: undefined,
    deciding: 0,
    userSpoke: Date.now(),
    read: new Set(),
    hidden: new Set(),
    woke: 0,
    delivery: new Delivery(),
    reminders: new Reminders(),
    questions: new OpenQuestions(askWait),
    untold: [],
    stops: 0,
    file,
    settingsNow: () => readSettings(file, chosenPreset(process.env[PRESET_VAR])),
    passing: { commands: [], folders: [], programs: [] },
  };
}
