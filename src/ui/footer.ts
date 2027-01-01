// The last line of the window: the buttons, and behind them the numbers of the commander's own session and what plugins tell, which pi
// shows in two lines of its own.

import { type Component, type TuiMouseEvent, type TuiMouseEventResult, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { OURS, TAKEN_BACK } from "../ask.ts";
import type { Buttons } from "./buttons.ts";
import { grey, ink } from "./colors.ts";
import { type PiRecord, oneLine } from "./talk.ts";

/** The status with which our own extension tells what runs in the space. It has a line of its own above the box. */
export const SPACE_STATUS = "commander";

/** From which share of the context pi warns, in percent, and from which it shows it in red. */
const [WARN_ABOVE, RED_ABOVE] = [70, 90];

/** The empty columns between the buttons and the numbers. */
const GAP = 2;

/** The least room behind the buttons in which the numbers still say something, in columns. */
const LEAST = 12;

/**
 * Writes a number of tokens the way pi does.
 *
 * @param count - the number
 * @returns the text, such as `9.8M`
 */
// TEST:footer.test.ts[tokens]
export function tokens(count: number): string {
  if (count < 1_000) return String(count);
  if (count < 10_000) return `${(count / 1_000).toFixed(1)}k`;
  if (count < 1_000_000) return `${Math.round(count / 1_000)}k`;
  if (count < 10_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  return `${Math.round(count / 1_000_000)}M`;
}

/** The numbers and the statuses, built from the records of `pi --mode rpc`. */
export class Footer implements Component {
  /** Whether the numbers changed since pi was asked for them last. Whoever asks takes it back. */
  stale = false;
  /** What pi answered last about the session. */
  #stats?: PiRecord;
  /** The size of the context of the model, for a session that has no context yet. */
  #window = 0;
  /** Whether pi shortens the conversation by itself. */
  #auto = false;
  /** How much of the last request came from the cache, in percent. pi does not answer that, so it is taken from the messages. */
  #hits?: number;
  /** What plugins tell, by their keys, and in which conversation they said it. */
  readonly #statuses = new Map<string, { text: string; round: number }>();
  /** Counts the conversations that were asked for. */
  #round = 0;

  /** Has to be called before pi is asked for another conversation: what plugins say from then on belongs to that one. */
  leaving(): void {
    this.#round++;
  }

  /**
   * Takes in one record of pi.
   *
   * @param record - an event, a request of an extension or a response
   */
  // TEST:footer.test.ts
  take(record: PiRecord): void {
    const { type, command, success, data } = record;
    if (type === "extension_ui_request" && record.method === "setStatus") {
      const key = String(record.statusKey ?? SPACE_STATUS);
      if (key === SPACE_STATUS || key === OURS || key === TAKEN_BACK) return;
      const text = oneLine(record.statusText);
      if (text) this.#statuses.set(key, { text, round: this.#round });
      else this.#statuses.delete(key);
    } else if (type === "message_end") {
      this.#said(record.message);
      this.stale = true;
    } else if (type === "compaction_end") this.stale = true;
    else if (type === "response" && success) {
      if (command === "get_session_stats") this.#stats = data;
      else if (command === "get_state") {
        this.#window = data?.model?.contextWindow ?? 0;
        this.#auto = data?.autoCompactionEnabled === true;
        this.stale = true;
      } else if (command === "get_messages") for (const message of data?.messages ?? []) this.#said(message);
      else if ((command === "new_session" || command === "switch_session") && !data?.cancelled) {
        this.#stats = this.#hits = undefined;
        // pi forgets them, too. A plugin that says something in the new conversation did so before this answer.
        for (const [key, { round }] of this.#statuses) if (round < this.#round) this.#statuses.delete(key);
      }
    }
  }

  /** Works out from an answer of the model how much came from the cache. */
  #said(message: PiRecord | undefined): void {
    if (message?.role !== "assistant" || !message.usage) return;
    const { input = 0, cacheRead = 0, cacheWrite = 0 } = message.usage;
    const all = input + cacheRead + cacheWrite;
    this.#hits = all > 0 ? (cacheRead / all) * 100 : undefined;
  }

  /** The numbers in the order and the form of pi; none before pi answered. */
  #numbers(): string[] {
    if (!this.#stats) return [];
    const { tokens: used = {}, cost = 0, contextUsage: context } = this.#stats;
    const counts = [["↑", used.input], ["↓", used.output], ["R", used.cacheRead], ["W", used.cacheWrite]] as const;
    const percent: number | null = context ? context.percent : 0;
    const size = `${percent === null ? "?" : `${percent.toFixed(1)}%`}/${tokens(context?.contextWindow ?? this.#window)}${this.#auto ? " (auto)" : ""}`;
    const color = (percent ?? 0) > RED_ABOVE ? ink("red") : (percent ?? 0) > WARN_ABOVE ? ink("yellow") : grey;
    return [
      ...counts.flatMap(([sign, count]) => (count ? [grey(`${sign}${tokens(count)}`)] : [])),
      ...((used.cacheRead || used.cacheWrite) && this.#hits !== undefined ? [grey(`CH${this.#hits.toFixed(1)}%`)] : []),
      ...(cost ? [grey(`$${cost.toFixed(3)}`)] : []),
      color(size),
    ];
  }

  /** Always one line, also while there is nothing to tell, so that the box does not move. */
  // TEST:footer.test.ts[width]
  render(width: number): string[] {
    const said = [...this.#statuses].sort(([a], [b]) => a.localeCompare(b)).map(([, { text }]) => text);
    const parts = [this.#numbers().join(" "), said.length ? grey(said.join(" ")) : ""].filter(Boolean);
    return [truncateToWidth(parts.join(grey(" · ")), width)];
  }

  invalidate(): void {}
}

/**
 * The buttons with the footer behind them. Both share one line: a line of the buttons alone would be empty most of the time, and one that
 * comes and goes would move the box under the hands of the user.
 */
// TEST:footer.test.ts[LastLine]
export class LastLine implements Component {
  readonly #buttons: Buttons;
  readonly #footer: Footer;
  readonly #hint: () => string | undefined;

  /**
   * @param buttons - the buttons; they come first and go on in further lines when they do not fit
   * @param footer - gets the room that the buttons leave in their last line
   * @param hint - tells what stands in place of everything else, already colored; undefined when there is nothing to say
   */
  constructor(buttons: Buttons, footer: Footer, hint: () => string | undefined) {
    this.#buttons = buttons;
    this.#footer = footer;
    this.#hint = hint;
  }

  render(width: number): string[] {
    const hint = this.#hint();
    if (hint !== undefined) return [truncateToWidth(hint, width)];
    // The buttons begin in the first column, so the places at which they take a click stay right.
    const lines = this.#buttons.render(width);
    const last = lines.pop() ?? "";
    const taken = visibleWidth(last);
    if (!taken) return [...lines, ...this.#footer.render(width)];
    const room = width - taken - GAP;
    return [...lines, room < LEAST ? last : `${last}${" ".repeat(GAP)}${this.#footer.render(room)[0] ?? ""}`];
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    // The buttons are not to be seen behind a hint.
    return this.#hint() === undefined ? this.#buttons.handleMouse(event) : undefined;
  }

  invalidate(): void {}
}
