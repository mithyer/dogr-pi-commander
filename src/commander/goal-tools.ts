// The tools for what the commander has in hand: questions to the user, wake-ups and the goals, which stand side by side as threads.

import { StillOpen } from "../ask.ts";
import { MAX_WAKE_MINUTES, MIN_WAKE_MINUTES, formatTime } from "../followup.ts";
import { NO_LOCK } from "../locks.ts";
import { ASK_PARAMETERS, ASK_USER, checkQuestions } from "../questions.ts";
import { NEW, NONE, nameThreads } from "../threads.ts";
import { cleanUp, nextUp, sentence } from "./texts.ts";
import type { Context } from "./context.ts";
import type { Locking } from "./locks.ts";
import type { Tooling } from "./tooling.ts";

/**
 * Registers the tools for questions, wake-ups and goals.
 *
 * @param context - what the parts of the commander share
 * @param locking - what handles the locks
 * @param tooling - what the tools are made of
 */
export function goalTools(context: Context, locking: Locking, tooling: Tooling): void {
  const { reminders, questions } = context;
  const { heldText, findLocks, waitText, lostLocks, decided, holdLocks, mayGiveBack, newLock } = locking;
  const { tool, namedThread } = tooling;

  tool(
    ASK_USER,
    "Asks the user up to four questions in a form: for each question its options with what happens, what speaks for and against each, and " +
      "which one you recommend and why. The user can also answer in their own words. Use it for every decision you need, also for a yes " +
      "to a plan. Ask together what belongs together. Write in the language of the user, and so that somebody who has not followed the " +
      "work can decide. The form does not wait: your turn ends with it, and the answers come as a message of the user. So do everything " +
      "that does not need an answer first, and call it last and alone.",
    ASK_PARAMETERS,
    async (_parts, params, ctx) => {
      if (!ctx.hasUI) throw new Error("Nobody sees a form here. Write the question into your answer.");
      checkQuestions(params.questions);
      reminders.asked();
      const text = "The form is open. The answers come as a message of the user; until then nothing is agreed.";
      // The window takes the questions from here, also when it shows the conversation again after a restart.
      return { text, last: true, details: { questions: params.questions } };
    },
  );

  tool(
    "wake_after",
    "Schedules a single automatic wake-up after a delay (1 to 120 minutes), or cancels the pending one with cancel: true. Use this when " +
      "you need to wait on time (such as a model quota reset, a CI build, or TestFlight processing) instead of asking the user to come " +
      "back later and tell you to continue. Scheduling again replaces the previous wake-up. With thread it is one of that thread, beside the one of the space. At most 5 automatic wake-ups may run without " +
      "a message from the user in between. End your turn after scheduling; you are woken automatically when the time arrives.",
    {
      minutes: { type: "number", description: `Minutes to wait (${MIN_WAKE_MINUTES} to ${MAX_WAKE_MINUTES}). Required unless cancel is true` },
      reason: { type: "string", description: "One short sentence naming what to check or resume when woken; shown to the user. Required unless cancel is true" },
      cancel: { type: "boolean", description: "Set true to clear the pending wake-up" },
      thread: { type: "string", description: "The open thread that waits, for example t1. Left out: the one wake-up of the space" },
    },
    async ({ followup, threads }, params, ctx) => {
      const named = namedThread(params.thread);
      const own = named === undefined || named === NONE ? undefined : threads.mustBeOpen(named).id;
      if (params.cancel === true) {
        const had = followup.cancelWake(own);
        if (had) ctx.ui.notify("Cleared the scheduled wake-up.", "info");
        if (had) return "Cleared the scheduled wake-up.";
        // Not guessed: what another thread waits for may still matter.
        const left = followup.scheduled.map((each) => each.thread ?? "the space");
        return left.length ? `No wake-up of ${own ?? "the space"} was scheduled. Still scheduled: that of ${left.join(", ")}. Say which one with thread.` : "No wake-up was scheduled.";
      }
      const res = followup.schedule(params.minutes, params.reason, Date.now(), own);
      if (!res.ok) return res.refusal;
      reminders.moved();
      const when = formatTime(res.wake.at);
      ctx.ui.notify(`Will resume automatically at ${when}: ${res.wake.reason}`, "info");
      return `Scheduled a wake-up ${own ? `for ${own} ` : ""}at ${when} (in ${params.minutes} min): ${sentence(res.wake.reason)} End your turn now; you are woken when the time arrives.`;
    },
    ["minutes", "reason", "cancel", "thread"],
  );

  tool(
    "goal_status",
    'Tracks the user\'s multi-step goals, each as a thread of its own. Set state "active" with a short summary of what remains for work ' +
      'that spans multiple steps or waits; update it as steps finish; set state "done" once the work is complete or handed back. With one ' +
      `goal leave thread out. An independent goal beside it gets thread "${NEW}": without that, the summary replaces the one of the only open ` +
      'thread. "parked" puts a thread aside until "active" takes it up again, "dropped" gives it up; its branch and files stay. A thread with ' +
      "after gets no coder until those threads are over. While a goal " +
      "is active, ending a turn with no working agent, no open ask_user form, and no scheduled wake_after reminds you once to continue, " +
      "schedule a wake-up, ask the user, or mark it done.",
    {
      state: { type: "string", enum: ["active", "done", "parked", "dropped"], description: "How the goal stands from now on" },
      summary: { type: "string", description: 'One short sentence naming the goal and what remains. Required when state is "active", except to take up a parked thread as it was, or to change only its after or locks' },
      thread: { type: "string", description: `"${NEW}" for a further goal beside an open one, or the id of a thread, for example t1. Needed only when several are open` },
      after: {
        type: "array",
        items: { type: "string" },
        description: `With state "active": the threads whose result this one needs, or that change the same files, for example ["t1"]. ["${NONE}"] when it needs none any more. Left out, the order stays`,
      },
      locks: {
        type: "array",
        items: { type: "string" },
        description:
          `With state "active": all that this thread keeps to itself over several instructions, also while it is parked: "release" (version and tags of your folder), ` +
          `"release:" with the path of a submodule, or a name of the project, for example "staging". Only its own agents may use it then. ["${NO_LOCK}"] gives everything back. ` +
          "Left out, nothing changes. For one instruction use locks of the agent instead, and always for a device",
      },
      newLock,
    },
    async (parts, params, ctx, about) => {
      const { followup, threads, crew } = parts;
      reminders.moved();
      const named = namedThread(params.thread);
      about();
      // Models fill in what they leave out with nothing.
      const after = ((params.after ?? []) as string[]).flatMap((id) => namedThread(id) ?? []);
      // What is no list goes on to be refused with the right words.
      const says = Array.isArray(params.locks) ? params.locks.some((name: unknown) => name !== "") : Boolean(params.locks);
      /** Says what else is open, once there is more than one thread to think of. */
      const others = (id: string) => {
        const left = threads.open.filter((each) => each.id !== id);
        return left.length ? ` Also open: ${nameThreads(left)}.` : "";
      };
      if (params.state === "active") {
        // Only a call about locks has to do with a taking over, and it is known for which thread before anything can refuse it.
        const its = threads.find(named) ?? (named === undefined && threads.open.length === 1 ? threads.open[0] : undefined);
        if (says) about(its?.id);
        const { full: locks, remember } = says ? await findLocks(parts, params, ctx.cwd) : { full: [], remember: () => {} };
        if (locks.some((lock) => lock.startsWith("device:"))) throw new Error("A device belongs to one agent at a time: name it in locks of agent_start, agent_send or agent_reopen.");
        const parked = threads.find(named)?.state === "parked";
        // Refused before anything is recorded.
        const back = says ? (its?.locks ?? []).filter(({ lock }) => !locks.includes(lock)) : [];
        if (its && back.length) mayGiveBack(crew, its.id, heldText({ locks: back }));
        const { id, goal } = threads.activate(params.summary, named, Date.now(), after.length ? after : undefined, says);
        remember();
        // Somebody may be taking over what it had while it was parked, or did so already.
        const unsure = parked && threads.find(id)?.locks ? await decided(parts.scope) : [];
        const gone = lostLocks(parts);
        // What was decided just now is said as lost, and not as undecided as well.
        const still = unsure.filter((each) => threads.find(each.thread)?.locks?.some(({ lock }) => lock === each.lock));
        const lost = [...gone, ...still.map(({ text }) => text)].map((line) => ` ${line}`).join("");
        const open = still.filter(({ thread }) => thread === id).map(({ lock }) => lock);
        const kept = (threads.find(id)?.locks ?? []).filter(({ lock }) => !open.includes(lock));
        let waits = false;
        /** What came of the locks. While the user is asked about them, the rest of this call counts all the same. */
        const taking = async () => {
          try {
            return await holdLocks(parts, id, locks, ctx, open, about(id));
          } catch (error) {
            if (!(error instanceof StillOpen)) throw error;
            waits = true;
            return error.message;
          }
        };
        const held = says ? ` ${await taking()}` : parked && kept.length ? ` It holds ${heldText({ locks: kept })}.` : "";
        const before = threads.waitsFor(threads.find(id)!);
        const order = before.length ? ` It waits for ${nameThreads(before)}: no coder starts for it before.` : "";
        const more = `${lost}${held}${says ? waitText(parts) : ""}`;
        const text = named === undefined && !after.length ? `Active goal recorded: ${more ? `${sentence(goal)}${more}` : goal}` : `Active goal recorded as ${id}: ${sentence(goal)}${order}${more}${others(id)}`;
        return { text, last: false, waits };
      }
      if (after.length || says) throw new Error(`${after.length ? "after" : "locks"} goes with state "active" only.`);
      // Parked it keeps them. With its end they are free, and an agent that still works would not know.
      const ending = params.state === "parked" ? undefined : named === undefined ? (threads.open.length === 1 ? threads.open[0] : undefined) : threads.find(named);
      if (ending?.locks) mayGiveBack(crew, ending.id, heldText(ending));
      const over = threads.close(params.state, named);
      if (!over) return "No active goal was set.";
      const { id, state } = over;
      const woken = `${followup.cancelWake(id) ? " Its scheduled wake-up was cleared." : ""}${questions.over(id) ? " Its question to the user is closed without an answer." : ""}`;
      const finished = state === "parked" ? "" : cleanUp(parts);
      if (state === "done" && named === undefined) return `Marked the goal finished.${woken}${waitText(parts)}${finished}`;
      const working = crew.list().filter((agent) => agent.thread === id && agent.state === "working").map(({ task }) => task);
      const still = working.length ? ` Still working for it: ${working.join(", ")}.` : "";
      const keeps = over.locks ? ` It keeps ${heldText(over)}: end it, or open it and give that back, when nobody needs it. Another goal can take it over only with a yes of the user, for which the program asks.` : "";
      return `${nameThreads([over])} is ${state} now.${woken}${still}${keeps}${nextUp(threads, over)}${waitText(parts)}${others(id)}${finished}`;
    },
    ["summary", "thread", "after", "locks", "newLock"],
  );
}
