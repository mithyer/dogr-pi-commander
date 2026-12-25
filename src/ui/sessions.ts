// The list of the earlier conversations of the space, to go back to one of them.

import type { Conversation } from "../conversation.ts";
import { clean } from "./talk.ts";
import { Steps } from "./steps.ts";

/** Writes when a conversation went on last. The year stands only where it is another one. */
function when(changed: number, now: Date): string {
  const at = new Date(changed);
  const day = at.toLocaleDateString("en-US", { month: "short", day: "2-digit", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  return `${day} ${at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}

/** The window with the earlier conversations. */
// TEST:sessions.test.ts
export class SessionsWindow extends Steps {
  /**
   * @param conversations - the newest first
   * @param actions - `take` gets the file of the chosen one after the window was left, `close` closes it, `height` tells its lines
   */
  constructor(conversations: Conversation[], actions: { take(path: string): void; close(): void; height(): number }) {
    super("Resume", () => actions.height(), () => actions.close());
    const now = new Date();
    const rows = conversations.map(({ path, title, changed, messages }) => ({ value: path, label: clean(title), at: when(changed, now), count: String(messages) }));
    // Below each other the columns can be read at a glance.
    const [day, count] = [Math.max(0, ...rows.map(({ at }) => at.length)), Math.max(0, ...rows.map(({ count }) => count.length))];
    const options = rows.map(({ value, label, at, count: messages }) => ({ value, label, note: `${at.padEnd(day)}  ${messages.padStart(count)} from you` }));
    this.begin(this.list("Earlier conversations of this space", () => options, (path) => actions.take(path)));
  }
}
