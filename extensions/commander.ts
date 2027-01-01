// The pi extension of the commander: the tools with which its model observes the space and directs agents, and the watch that wakes the
// model when an agent needs it. This file only puts the parts together; they are in src/commander/.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ASK_WAIT } from "../src/ask.ts";
import { keepCache, prepareRequests } from "../src/cache.ts";
import { keepGoing } from "../src/recovery.ts";
import { FOCUS_REMINDER } from "../src/commander/texts.ts";
import { makeContext } from "../src/commander/context.ts";
import { guardTools } from "../src/commander/permissions.ts";
import { chooseModels } from "../src/commander/models.ts";
import { keepMessages } from "../src/commander/messages.ts";
import { keepLocks } from "../src/commander/locks.ts";
import { makeTooling } from "../src/commander/tooling.ts";
import { keepRules } from "../src/commander/rules.ts";
import { gitTools } from "../src/commander/git-tools.ts";
import { landingTool } from "../src/commander/landing.ts";
import { readingTools, spaceTools } from "../src/commander/space-tools.ts";
import { agentTools, startTool } from "../src/commander/agent-tools.ts";
import { goalTools } from "../src/commander/goal-tools.ts";
import { watchSpace } from "../src/commander/watch.ts";

// The tests read them here.
export { FOCUS_REMINDER, describe, listed, remindGoal, remindQuestions, tell } from "../src/commander/texts.ts";

/**
 * The entry point pi calls.
 *
 * @param pi - the interface of pi for extensions
 * @param askWait - how long a call waits for an answer that may come later, in milliseconds; only tests give another
 */
// TEST:extension.test.ts[lock, unclaimed]
export default function commander(pi: ExtensionAPI, askWait = ASK_WAIT): void {
  prepareRequests(pi);
  keepCache(pi);

  const context = makeContext(pi, askWait);
  guardTools(context);
  const models = chooseModels(context);
  const messages = keepMessages(context);
  const locking = keepLocks(context, messages);
  const tooling = makeTooling(context, messages, locking);
  const rules = keepRules(context, models, messages);
  watchSpace(context, messages, locking, tooling);

  // Appends a short hidden reminder after every user prompt so the commander delegates instead of doing an agent's work itself.
  // TEST:extension.test.ts[focus reminder]
  pi.on("before_agent_start", async (event) => {
    if (event.messageType !== "user") return undefined;
    return { message: { customType: "commander-focus", content: FOCUS_REMINDER, display: false } };
  });

  // Without this a short failure of the network would stop the whole work, although the agents go on.
  keepGoing(pi, () => {
    try {
      return context.settingsNow().roles.commander;
    } catch {
      // The mistake is shown by `look`; the present model can still be tried again.
      return [];
    }
  });

  // The model gets the tools in this order, and the prompt cache depends on it.
  spaceTools(context, models, locking, tooling);
  startTool(context, models, messages, locking, tooling, rules);
  gitTools(messages, locking, tooling, rules);
  landingTool(context, messages, locking, tooling, rules);
  agentTools(context, models, messages, locking, tooling, rules);
  readingTools(context, tooling, rules);
  goalTools(context, locking, tooling);
}
