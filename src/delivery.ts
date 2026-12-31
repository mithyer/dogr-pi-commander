// Whether what the commander is told really stands in its conversation. While its model works a message waits in the memory of pi, and is gone
// when pi ends. So whatever is told counts as told only once pi has written it, and until then a file says that it is still to come.

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import { replaceFile, tasksPlace } from "./tasks.ts";

/** Marks what the commander is told in its conversation. */
export const NEWS_TYPE = "agent-news";

/** A message that wakes the model and that pi still has in its memory. */
export interface Sent {
  /** Its text, by which it is known again. */
  content: string;
  /** Called once pi has written it. */
  done: () => void;
  /** The facts that go along with it. */
  details?: object;
}

/** Follows messages from this process until pi has written them. */
export class Delivery {
  /** The messages that wake the model and are not in the conversation yet, the oldest first. */
  #sent: Sent[] = [];
  /** Those that wake nobody and were not seen in the conversation yet, the oldest first. pi tells of none of them when it writes it. */
  #shown: { content: string; done: () => void }[] = [];
  /** The entries of the conversation that cannot be one of these: they were there before it, or stand for another one. */
  readonly #others = new Set<unknown>();
  /** What to do for those that are in it and that pi writes before the next event. */
  #arrived: (() => void)[] = [];

  /**
   * A message that wakes the model goes to pi.
   *
   * @param content - its text, by which it is known again
   * @param done - called once pi has written it
   * @param details - the facts that go along with it
   */
  // TEST:delivery.test.ts[delivery]
  sent(content: string, done: () => void, details?: object): void {
    this.#sent.push({ content, done, ...(details ? { details } : {}) });
  }

  /**
   * A message that wakes nobody goes to pi while pi is busy. pi writes it now or at the end of the turn, and tells no extension of it.
   *
   * @param content - its text
   * @param branch - the entries of the conversation before pi gets it. An older one with the same text does not count
   * @param done - called once it stands in the conversation
   */
  // TEST:delivery.test.ts[shown]
  shown(content: string, branch: readonly unknown[], done: () => void): void {
    this.appeared(branch);
    for (const entry of branch) if (isShown(entry, content)) this.#others.add(entry.id);
    this.#shown.push({ content, done });
  }

  /** @returns whether a message that wakes nobody was not seen in the conversation yet */
  get waiting(): boolean {
    return this.#shown.length > 0;
  }

  /**
   * Looks which of the messages that wake nobody stand in the conversation now.
   *
   * @param branch - the entries of the conversation
   */
  // TEST:delivery.test.ts[shown]
  appeared(branch: readonly unknown[]): void {
    const found = this.#shown.filter(({ content }) => {
      const entry = branch.find((each): each is Entry => isShown(each, content) && !this.#others.has(each.id));
      if (entry) this.#others.add(entry.id);
      return entry !== undefined;
    });
    this.#shown = this.#shown.filter((each) => !found.includes(each));
    if (!this.#shown.length) this.#others.clear();
    for (const { done } of found) done();
  }

  /**
   * pi threw its queue away.
   *
   * @returns the messages that were in it, the oldest first; they are not followed any more
   */
  // TEST:delivery.test.ts[dropped]
  dropped(): Sent[] {
    return this.#sent.splice(0);
  }

  /**
   * A message that woke the model came into the conversation. pi writes it only after everybody was told, so it does not count yet.
   *
   * @param content - its text
   */
  // TEST:delivery.test.ts[delivery]
  arrived(content: unknown): void {
    const at = this.#sent.findIndex((each) => each.content === content);
    if (at >= 0) this.#arrived.push(this.#sent.splice(at, 1)[0]!.done);
  }

  /** @returns whether a message came into the conversation and is not confirmed yet */
  get pending(): boolean {
    return this.#arrived.length > 0;
  }

  /** Something else happened in pi, so what arrived before is written. */
  // TEST:delivery.test.ts[delivery]
  written(): void {
    for (const done of this.#arrived.splice(0)) done();
  }

  /** Another conversation begins. What waited for the one before never comes. */
  // TEST:delivery.test.ts[delivery]
  forget(): void {
    this.#sent = [];
    this.#shown = [];
    this.#others.clear();
    this.#arrived = [];
  }
}

/** What is read of an entry of the conversation that an extension wrote. */
interface Entry {
  /** The id that pi gave it. */
  id: unknown;
  /** The facts that go along with it. */
  details?: { wake?: boolean };
}

/** Tells whether an entry is a message of ours with this text that woke nobody. */
function isShown(entry: unknown, content: string): entry is Entry {
  const { type, customType, content: text, details } = (entry ?? {}) as Partial<Entry> & Record<string, unknown>;
  return type === "custom_message" && customType === NEWS_TYPE && text === content && !details?.wake;
}

/** A text for the model that nothing else would bring back: what it is about was noted as told when the text was made. */
export interface Note {
  /** The text. */
  text: string;
  /** Set for a scheduled wake-up, which is over when the commander is only opened. */
  wake?: true;
}

/** Marks the file as ours and names its form. */
const SCHEMA = "dogr-pi-commander.undelivered/1";

/** The notes of a space that did not reach the conversation of its commander yet. Only the commander writes the file. */
export class Undelivered {
  /** The file. */
  readonly #file: string;

  /**
   * @param env - the environment
   * @param key - the key of the space
   */
  constructor(env: Env, key: string) {
    this.#file = join(tasksPlace(env, key), "undelivered.json");
  }

  /** @returns the notes, the oldest first; a file that cannot be read has none */
  // TEST:delivery.test.ts[notes]
  get notes(): Note[] {
    try {
      const { schema, notes } = JSON.parse(readFileSync(this.#file, "utf8"));
      return schema === SCHEMA && Array.isArray(notes) ? notes.filter((note) => typeof note?.text === "string") : [];
    } catch {
      return [];
    }
  }

  /** @param note - what is about to be told */
  // TEST:delivery.test.ts[notes]
  keep(note: Note): void {
    this.#write([...this.notes, note]);
  }

  /** @param text - the text of a note that was told */
  // TEST:delivery.test.ts[notes]
  drop(text: string): void {
    const { notes } = this;
    const at = notes.findIndex((note) => note.text === text);
    if (at >= 0) this.#write(notes.toSpliced(at, 1));
  }

  /** @returns all of them; they are told anew or are over, so the file is empty then */
  // TEST:delivery.test.ts[notes]
  take(): Note[] {
    const { notes } = this;
    if (notes.length) this.#write([]);
    return notes;
  }

  /** Writes the file. */
  #write(notes: Note[]): void {
    mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 });
    replaceFile(this.#file, { schema: SCHEMA, notes });
  }
}
