// What goes into the conversation of the commander by itself: news that is noted until pi has written it, and the answers to questions that
// did not hold up the work.

import { existsSync } from "node:fs";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Matter, type Named, askYesNo } from "../ask.ts";
import { NEWS_TYPE } from "../delivery.ts";
import { NOTE } from "./texts.ts";
import type { Ask, Context, Parts, Untold } from "./context.ts";

/**
 * Makes what brings news and answers to the model, and notes what pi has written of it.
 *
 * @param context - what the parts of the commander share
 * @returns what asks the user beside the work, and what tells the model something
 */
export function keepMessages(context: Context) {
  const { pi, delivery, reminders, questions } = context;

  /** Forgets answers that the model was not told of, with their notes; tells whether there were any. */
  const forgetAnswers = (fits: (each: Untold) => boolean): boolean => {
    const gone = context.untold.filter(fits);
    context.untold = context.untold.filter((each) => !gone.includes(each));
    for (const { drop } of gone) drop();
    return gone.length > 0;
  };

  /** Ends a call as `OpenQuestions.done` does. To tell the model of an answer to it would be wrong from now on. */
  // TEST:git.test.ts[busy]
  const useUp = (call: string): boolean => {
    forgetAnswers((each) => each.call === call);
    return questions.done(call);
  };

  /** Asks with these lines above every question. */
  const asking = (ctx: ExtensionContext, about: string): Ask => (kind, question) => askYesNo(ctx, kind, `${about}\n\n${question}`);

  /**
   * Asks a question that does not hold up the work for long, see {@link OpenQuestions}. An answer that comes after the call wakes the model,
   * which has to make the same call once more: only that checks everything again.
   *
   * @param parts - the space
   * @param ctx - the context of the call
   * @param kind - the kind of the question
   * @param question - the question, with what it is for
   * @param about - `call`, `step`, `state`, `facts` and `bound` are as in `Matter`, `again` names the call for the model, such as "branch_land for t1", `goal`
   *   says what happens after a yes, such as "bring x into y", and `thread` is the thread; without it that is the only open one. `same` says
   *   what the call has to be made with, when not everything may be as before
   * @returns whether the user said yes
   * @throws StillOpen when there is no answer yet
   */
  // TEST:land.test.ts[later]
  const askBeside = (
    { undelivered, threads }: Parts,
    ctx: ExtensionContext,
    kind: Named,
    question: string,
    { again: named, goal, same = "with the same parameters", ...matter }: Pick<Matter, "call" | "step" | "state" | "facts" | "thread" | "bound"> & { again: string; goal: string; same?: string },
  ): Promise<boolean> => {
    const again = `call ${named} again`;
    const [only, ...more] = threads.open;
    const thread = matter.thread ?? (more.length ? undefined : only?.id);
    const round = context.stops;
    /** How the thread stands. */
    const stands = () => threads.find(thread)?.state;
    /** How it stood when the question came up: work of one that is over or parked can be asked about, too. */
    const before = stands();
    /** Stands in a file as long as an answer could still be lost together with this program. */
    const lost = `A question to the user was closed together with dgrm, and with it an answer that may have come: ${goal}? When that is still wanted, ${again} ${same}, and the user is asked anew.`;
    return questions.ask(ctx, kind, question, {
      ...matter,
      ...(thread ? { thread } : {}),
      open:
        `The user is asked whether to ${goal} and has not answered yet, so nothing was done. The question stays open in their window and holds up nothing else. ` +
        `Go on with other work, and do not ${again} before you are woken with the answer. With nothing else to do, end your turn.`,
      left: () => {
        // The model made the call in the run in which the earlier answer came, and the user is asked anew.
        forgetAnswers(({ call }) => call === matter.call);
        undelivered.keep({ text: lost, wake: true });
      },
      dropped: () => undelivered.drop(lost),
      answered: (yes) => {
        // Everything was stopped at the same moment.
        if (round !== context.stops) return undelivered.drop(lost);
        const said = yes
          ? `The question whether to ${goal} was answered with yes. Nothing is done yet: ${again} ${same}. It checks everything once more, and when something changed since, the user is asked again.`
          : `The user said no to this: ${goal}. Nothing was done. Do not ask the same again by yourself; ask how to go on, or go on with other work.`;
        // One that was taken up again since needs the answer as well.
        const over = () => matter.bound === true && stands() !== before && stands() !== "open";
        context.untold.push({ call: matter.call, yes, said, over, drop: () => undelivered.drop(lost) });
        tellAnswers(ctx);
      },
    });
  };

  /**
   * Tells the model what the user answered, all of it at once, as soon as the model is at rest. In the queue of pi an answer would stay
   * behind when the user interrupts the run: no turn would come of it, and it would stand after the next words of the user.
   *
   * @param ctx - whether the model works
   * @returns whether a turn starts with it
   */
  // TEST:open-questions.test.ts[busy], git.test.ts[busy], land.test.ts[later], extension.test.ts[failures later]
  const tellAnswers = (ctx: ExtensionContext): boolean => {
    if (!context.untold.length || !ctx.isIdle()) return false;
    // With the answer goes what was agreed to: a yes that the model never hears of must not count later.
    for (const { call } of context.untold.filter(({ over }) => over())) useUp(call);
    const told = context.untold.splice(0);
    if (!told.length) return false;
    reminders.busy();
    bring(ctx, true, `${NOTE}${told.map(({ said }) => said).join("\n\n")}`, () => {
      for (const { drop } of told) drop();
    });
    return true;
  };

  /**
   * Tells the model something and notes when it stands in the conversation. While the model works the message waits in the memory of pi.
   *
   * @param ctx - whether the model works
   * @param wake - whether it starts a turn
   * @param content - the text
   * @param done - called once pi has written it
   * @param details - facts for the window, and for others that read the conversation
   */
  // TEST:extension.test.ts[undelivered], delivery.test.ts[real pi]
  const bring = (ctx: ExtensionContext, wake: boolean, content: string, done: () => void, details?: object): void => {
    const message = { customType: NEWS_TYPE, content, display: true, ...(details ? { details } : {}) };
    if (wake) {
      context.woke++;
      delivery.sent(content, done, details);
      pi.sendMessage(message, { triggerTurn: true, deliverAs: "followUp" });
      return;
    }
    // At rest pi writes it at once. While it shortens the conversation it does so, too, but a turn that runs has to end first. pi tells
    // extensions of neither, so the conversation is looked at. Without `false` it would go into the running turn and cost a request.
    const atRest = ctx.isIdle();
    if (!atRest) delivery.shown(content, ctx.sessionManager?.getBranch?.() ?? [], done);
    pi.sendMessage(message, { triggerTurn: false });
    if (atRest) done();
    else appeared(ctx);
  };

  /** Tells whether the conversation is in a file. One in which nobody spoke yet is not, so nothing counts there. */
  const isKept = (ctx: ExtensionContext | undefined): boolean => {
    const file = ctx?.sessionManager?.getSessionFile?.();
    return file === undefined || existsSync(file);
  };

  /** Notes which messages that wake nobody stand in the conversation by now. */
  const appeared = (ctx: ExtensionContext | undefined): void => {
    if (delivery.waiting && isKept(ctx)) delivery.appeared(ctx?.sessionManager?.getBranch?.() ?? []);
  };

  /** Notes what pi has written by now. */
  const written = (ctx: ExtensionContext | undefined): void => {
    if (delivery.pending && isKept(ctx)) delivery.written();
    appeared(ctx);
  };
  for (const name of ["message_start", "turn_end", "agent_end", "agent_settled"] as const) pi.on(name as "message_start", async (_event, ctx) => written(ctx));
  pi.on("message_end", async ({ message }, ctx) => {
    written(ctx);
    if (message.role === "custom" && message.customType === NEWS_TYPE) delivery.arrived(message.content);
  });

  return { forgetAnswers, useUp, asking, askBeside, tellAnswers, bring, appeared };
}

/** What brings news and answers to the model, see {@link keepMessages}. */
export type Messages = ReturnType<typeof keepMessages>;
