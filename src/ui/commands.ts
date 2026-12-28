// The slash commands of the window. They are for this program alone: no command ever reaches pi, and the model cannot run one.

import type { AutocompleteItem, AutocompleteProvider } from "@earendil-works/pi-tui";

/** The commands with what the list says about them, in its order. */
export const COMMANDS = {
  new: "Start a new conversation",
  resume: "Go back to an earlier conversation of this space",
  compact: "Shorten the older part of this conversation",
  preset: "Switch the models of this space",
  // Before "stop": it is what Enter takes after "/s".
  setting: "Models, limits, plugins and about",
  stop: "Interrupt the commander and all of its agents",
} as const;

/** The name of a command. */
export type Command = keyof typeof COMMANDS;

/** Other names that people try. They work, but the list does not show them. */
const ALIASES: Record<string, Command> = { settings: "setting", presets: "preset" };

/** What a text of the box is, when it is not one for the commander. */
export type Typed = { command: Command } | { problem: string };

/**
 * Tells whether a text is a command.
 *
 * @param text - what the user typed
 * @returns the command, or why it is none although it looks like one; nothing for a text that goes to the commander, such as a path
 */
// TEST:commands.test.ts[typed]
export function typed(text: string): Typed | undefined {
  const found = /^\/([a-z]+)(?:\s+(\S[\s\S]*))?$/i.exec(text.trim());
  if (!found) return undefined;
  const name = found[1]!.toLowerCase();
  const command = Object.hasOwn(COMMANDS, name) ? (name as Command) : Object.hasOwn(ALIASES, name) ? ALIASES[name] : undefined;
  if (!command) {
    // With more words behind it, it is a sentence that begins with a folder, such as "/tmp is full".
    return found[2] ? undefined : { problem: `There is no command /${name}. Type / to see all of them.` };
  }
  // Running it would drop the rest of the text without a word.
  return found[2] ? { problem: `/${name} takes no text behind it.` } : { command };
}

/** Offers the commands while the first word of the box is typed. */
// TEST:commands.test.ts[list]
export class CommandList implements AutocompleteProvider {
  async getSuggestions(lines: string[], cursorLine: number, cursorCol: number): Promise<{ items: AutocompleteItem[]; prefix: string } | null> {
    const prefix = lines[0]!.slice(0, cursorCol);
    // A command is the whole text. Anything else that begins with a slash is a path.
    if (cursorLine !== 0 || lines.length !== 1 || lines[0]!.length !== cursorCol || !/^\/[a-z]*$/i.test(prefix)) return null;
    const items = Object.entries(COMMANDS)
      .filter(([name]) => name.startsWith(prefix.slice(1).toLowerCase()))
      .map(([name, description]) => ({ value: name, label: `/${name}`, description }));
    return items.length ? { items, prefix } : null;
  }

  applyCompletion(_lines: string[], _cursorLine: number, _cursorCol: number, item: AutocompleteItem): { lines: string[]; cursorLine: number; cursorCol: number } {
    const line = `/${item.value}`;
    return { lines: [line], cursorLine: 0, cursorCol: line.length };
  }

  /** Files are never offered: the box takes plain text. */
  shouldTriggerFileCompletion(): boolean {
    return false;
  }
}
