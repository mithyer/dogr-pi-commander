// Whether what the commander is told really stands in its conversation. While its model works a message waits in the memory of pi, and is gone
// when pi ends. So whatever is told counts as told only once pi has written it, and until then a file says that it is still to come.

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Env } from "./backend.ts";
import { replaceFile, tasksPlace } from "./tasks.ts";

/** Follows messages from this process until pi has written them. */
export class Delivery {
  /** The messages that pi was given and that are not in the conversation yet, the oldest first. */
  #sent: { content: string; done: () => void }[] = [];
  /** What to do for those that are in it and that pi writes before the next event. */
  #arrived: (() => void)[] = [];

  /**
   * A message goes to pi.
   *
   * @param content - its text, by which it is known again
   * @param done - called once pi has written it
   */
  // TEST:delivery.test.ts[delivery]
  sent(content: string, done: () => void): void {
    this.#sent.push({ content, done });
  }

  /**
   * A message came into the conversation. pi writes it only after everybody was told, so it does not count yet.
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
    this.#arrived = [];
  }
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
