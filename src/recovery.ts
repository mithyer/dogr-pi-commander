// What to do when a model does not answer. Used by the commander for itself; the agents share the parts that are the same.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Choice } from "./roles.ts";
import { oneLine } from "./world.ts";

/** The pauses before all models are tried once more, in milliseconds. After the last one the user has to say something. */
const PAUSES = [1, 3, 10].map((minutes) => minutes * 60_000);

/** Sent to the model that goes on. The conversation so far stays, so nothing has to be repeated. */
const GO_ON =
  "[note of dgrm, not a message of the user] The model did not answer the last request. Go on where it stopped. Look first at what " +
  "was already done, so that nothing is done twice.";

/**
 * Finds a model that pi knows.
 *
 * @param ctx - the context of an event or a tool
 * @param name - the model, as `provider/id`
 * @returns the model of pi, or undefined
 */
export function findModel(ctx: ExtensionContext, name: string) {
  const slash = name.indexOf("/");
  return ctx.modelRegistry.find(name.slice(0, slash), name.slice(slash + 1));
}

/**
 * Switches the session to another model.
 *
 * @param pi - the interface of pi
 * @param ctx - the context of the event
 * @param choice - the model and its thinking level
 * @returns false when pi does not know the model or has no login for it
 */
export async function useModel(pi: ExtensionAPI, ctx: ExtensionContext, { model, thinking }: Choice): Promise<boolean> {
  const found = findModel(ctx, model);
  if (!found || !(await pi.setModel(found))) return false;
  if (thinking) pi.setThinkingLevel(thinking as any);
  return true;
}

/**
 * Reads from the end of a run whether the model failed.
 *
 * @param messages - the messages of the run
 * @returns the reason in one line, or undefined when it answered or was interrupted
 */
export function failureOf(messages: any[]): string | undefined {
  const last = messages.findLast((message) => message.role === "assistant");
  return last?.stopReason === "error" ? oneLine(last.errorMessage) || "The model failed." : undefined;
}

/**
 * Keeps a session going when its model fails. pi has tried again a few times on its own by then. First the other models of the list go on;
 * when none answers, the network is often the reason, so all of them are tried again after a pause. A message of the user comes first at any
 * time, and goes to the model that was in use before the switch, unless the user has chosen another one since. Nothing is asked again
 * without end, and an interrupted run is left alone.
 *
 * @param pi - the interface of pi
 * @param choices - gives the models, the preferred one first; with an empty list only the present one is tried again
 * @param pauses - the pauses in milliseconds; only tests give others
 */
// TEST:recovery.test.ts
export function keepGoing(pi: ExtensionAPI, choices: () => Choice[], pauses = PAUSES): void {
  /** Why the last run failed, if it did. */
  let error: string | undefined;
  /** The models that failed since the last answer or pause. */
  const failed = new Set<string>();
  /** How many pauses there were since the last answer. */
  let paused = 0;
  /** Ends the present pause. */
  let timer: NodeJS.Timeout | undefined;
  /** Counts what makes a retry needless, so that one that is already under way notices it. */
  let dropped = 0;
  /** The model to go back to with the next message of the user, while this code has another one in its place. */
  let home: Choice | undefined;
  /** The preferred model of the settings when `home` was taken, to notice that the user set another one since. */
  let preferred: string | undefined;
  /** The model this code switched to last. Another one in use means that the user has chosen since. */
  let put: string | undefined;

  /** The name of the model in use, as `provider/id`. */
  const present = (ctx: ExtensionContext) => (ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined);

  /** Gives up the retry that waits or is under way. */
  const drop = () => {
    dropped += 1;
    clearTimeout(timer);
  };

  /** Forgets the failures. */
  const reset = () => {
    failed.clear();
    paused = 0;
  };

  /** Switches to the first model that did not fail yet. */
  const next = async (ctx: ExtensionContext): Promise<string | undefined> => {
    const now = present(ctx);
    // A model that this code did not put there is the one the session began with, or one the user chose: that one is to go back to.
    // It is read before the switch, which also changes the thinking level.
    const back = home && now === put ? home : now ? { model: now, thinking: pi.getThinkingLevel() } : undefined;
    for (const choice of choices()) {
      if (!failed.has(choice.model) && (await useModel(pi, ctx, choice))) {
        if (back !== home) preferred = choices()[0]?.model;
        home = back;
        put = choice.model;
        return choice.model;
      }
    }
    return undefined;
  };

  /** Lets the model go on. A message of this kind is not taken for one of the user. */
  const goOn = () => pi.sendMessage({ customType: "commander-retry", content: GO_ON, display: true }, { triggerTurn: true });

  // Whatever starts a run during a pause, for example news of an agent, makes the retry needless.
  pi.on("agent_start", async () => drop());
  pi.on("session_shutdown", async () => drop());
  pi.on("input", async (event, ctx) => {
    if (event.source === "extension") return;
    drop();
    reset();
    // A message that is put into a running run leaves its model alone; the next one that starts a run goes back.
    if (event.streamingBehavior || !home) return;
    // Another preferred model in the settings since then is the user's newer wish: that is the one to go back to.
    const [first] = choices();
    if (first && first.model !== preferred) home = first;
    // The user's own choice since then stays. A model that cannot be used just now is tried again with the next message.
    if (present(ctx) !== put || (await useModel(pi, ctx, home))) home = undefined;
  });

  pi.on("agent_end", async (event) => {
    error = failureOf(event.messages);
  });

  pi.on("agent_settled", async (event, ctx) => {
    if (!error || event.aborted) return reset();
    if (ctx.model) failed.add(`${ctx.model.provider}/${ctx.model.id}`);
    const model = await next(ctx);
    if (model) {
      ctx.ui.notify(`The model failed: ${error} Now ${model} goes on.`, "warning");
      return goOn();
    }
    failed.clear();
    const pause = pauses[paused++];
    if (pause === undefined) {
      paused = 0;
      ctx.ui.notify("Still no model answers. Write a message to go on.", "error");
      return;
    }
    ctx.ui.notify(`No model answers. The next try is in ${Math.ceil(pause / 60_000)} minute(s), or when you write a message.`, "warning");
    timer = setTimeout(() => {
      const before = dropped;
      // Switching takes time. A run, a message or the end of the session in the meantime must not be followed by the retry.
      void next(ctx).catch(() => undefined).then(() => {
        if (dropped === before) goOn();
      });
    }, pause);
  });
}
