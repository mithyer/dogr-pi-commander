// The pi extension of the commander: the tools with which its model observes the space and directs agents, and the watch that wakes the
// model when an agent needs it.

import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { ASK_WAIT } from "../src/ask.ts";
import { keepCache, prepareRequests } from "../src/cache.ts";
import type { Undelivered } from "../src/delivery.ts";
import type { AgentFacts } from "../src/crew.ts";
import { MAX_WAKE_STREAK } from "../src/followup.ts";
import { CRASHED_VAR, RENEWED_VAR, STOP_ALL, STOP_RUN } from "../src/launch.ts";
import { nameSpace } from "../src/neighbors.ts";
import { failureOf, keepGoing } from "../src/recovery.ts";
import { cutOff } from "../src/resume.ts";
import { ASK_USER } from "../src/questions.ts";
import { isAlone } from "../src/unattended.ts";
import { type Thread, type Threads, nameThreads } from "../src/threads.ts";
import {
  AGAIN, CRASHED, FOCUS_REMINDER, GO_ON, GOES_ON, NOTE, remind, remindGoal, remindQuestions, remindThreads, RENEWED, type Shared, STOPPED,
  tell, wakeText, WENT_BACK,
} from "../src/commander/texts.ts";
import { FAILURES, makeContext, type Parts } from "../src/commander/context.ts";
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

// The tests read them here.
export { FOCUS_REMINDER, describe, listed, remindGoal, remindQuestions, tell } from "../src/commander/texts.ts";

/** How often the logs of the agents are looked at, in milliseconds. This reads small local files and calls no model. */
const LOOK_EVERY = 1_000;

/** How often the locks that threads wait for are looked at, in milliseconds. This reads the files of all commanders. */
const LOCKS_EVERY = 5_000;

/** How long the watch waits before it tries again to open a space that could not be opened, in milliseconds. */
const OPEN_AGAIN_AFTER = 5_000;

/** How long wake-ups wait at least for the turn on a message of the user, in milliseconds, before a commander at rest counts as done with it. */
const ANSWER_LIMIT = 10_000;

/** Marks the message that says that the user stopped all work. */
const STOPPED_TYPE = "commander-stopped";

/** The time limit that counts while the settings cannot be read. */
const LATE_WITHOUT_SETTINGS = { minutes: 30 };

/** Tells whether a thread only waits for a lock: nothing was said about it on which the commander has to act. */
const onlyWaits = ({ waits }: Pick<Thread, "waits">): boolean => waits !== undefined && !waits.told;

/**
 * Tells whether an unanswered `ask_user` form stands after the user's last message in the session branch.
 *
 * @param branch - session entries, oldest first
 * @returns true when an `ask_user` form is still open
 */
// TEST:extension.test.ts[goal_status]
function hasOpenForm(branch: readonly unknown[]): boolean {
  for (const entry of [...branch].reverse() as any[]) {
    if (entry?.type !== "message") continue;
    const message = entry.message;
    if (message?.role === "user") return false;
    if (message?.role === "toolResult" && message?.toolName === ASK_USER && !message?.isError && Array.isArray(message?.details?.questions)) {
      return true;
    }
  }
  return false;
}

/**
 * Tells whether the user stopped all work in this conversation and did not write since. A commander that takes over has to know it, or the
 * end of the agents that were interrupted would start the work again.
 *
 * @param branch - session entries, oldest first
 * @returns true when nothing may start by itself
 */
// TEST:extension.test.ts[found again]
function wasStopped(branch: readonly unknown[]): boolean {
  const last = (branch as any[]).findLast((entry) => entry?.customType === STOPPED_TYPE || (entry?.type === "message" && entry.message?.role === "user"));
  return last?.customType === STOPPED_TYPE;
}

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
  const { hidden, delivery, reminders, questions, settingsNow } = context;
  const { forgetAnswers, tellAnswers, bring, appeared } = messages;
  const { heldText, nameReleases, waitNews, lostLocks, undecidedLocks } = locking;
  const { parts } = tooling;
  /** Looks for news while the session is open. */
  let timer: NodeJS.Timeout | undefined;
  /** The last mistake in the settings that was shown, so that it is not shown every second. */
  let mistake = "";
  /** The last thing that kept the watch from looking, so that it is shown once as well. */
  let trouble = "";
  /** Whether the user was told that the preset of this space is gone. */
  let toldLost = false;
  /** Whether the user was told that wake-ups wait for a message, so that it is said once. */
  let toldHeld = false;
  /** Whether the user was told that goals could not be read. A further conversation in this window has nothing new to say about it. */
  let toldBroken = false;
  /**
   * When the user wrote while wake-ups were held back, in milliseconds. They wait until the turn on that message is over, because it may
   * cancel them or end their thread; 0 when nothing waits for that.
   */
  let answering = 0;

  /** When the locks were looked at last, in milliseconds. */
  let locksLooked = 0;
  /** Whether the locks that threads wait for were left aside because the model was at work. */
  let waitsAside = false;
  /** What the locks brought and no message took along yet. It is kept here, so that a look that fails half-way does not lose it. */
  let locksUntold = "";

  /** The files shared by two threads that the model was told of. Only in memory: a new commander says it once more. */
  const toldShared = new Set<string>();

  /**
   * Finds the files that an agent and another open thread both changed in one repository. Each is told once for the same two threads.
   *
   * @param parts - the agents and the threads
   * @param agent - an agent that came to rest
   * @returns the files that were not told yet
   */
  // TEST:extension.test.ts[threads: files]
  const sharedFiles = ({ crew, threads }: Parts, agent: AgentFacts): Shared[] => {
    /** The git data of a folder of a thread. It is kept with the thread, so it is still known once a worktree was removed. */
    const repository = (id: string | undefined, folder: string) => threads.find(id)?.repositories?.[folder];
    const data = repository(agent.thread, agent.folder);
    const others = new Set(threads.open.flatMap(({ id }) => (id === agent.thread ? [] : [id])));
    if (!data || !agent.thread || !others.size || agent.state === "working") return [];
    const runs = crew.changedFor();
    const own = new Set(runs.filter(({ task, thread }) => task === agent.task && thread === agent.thread).flatMap(({ files }) => files));
    const found = new Map<string, Set<string>>();
    for (const { thread, folder, files } of runs) {
      if (!others.has(thread) || repository(thread, folder) !== data) continue;
      for (const file of files) {
        const key = `${[agent.thread, thread].sort().join(" ")} ${data}\0${file}`;
        if (!own.has(file) || toldShared.has(key)) continue;
        toldShared.add(key);
        found.set(file, (found.get(file) ?? new Set()).add(thread));
      }
    }
    return [...found].map(([file, by]) => ({ file, threads: [...by] }));
  };

  /**
   * Finds the thread that has to be named beside news of an agent. While its thread is the only one there is nothing to tell apart.
   *
   * @param threads - the threads of the space
   * @param agent - the agent
   * @returns the thread, or nothing when it need not be named
   */
  // TEST:extension.test.ts[threads: two goals, threads: /new]
  const toName = (threads: Threads, agent: AgentFacts): Thread | undefined => {
    const thread = threads.find(agent.thread);
    if (thread?.state === "parked") return thread;
    return [...threads.open, ...threads.parked].some(({ id }) => id !== thread?.id) ? thread : undefined;
  };

  /**
   * Parks all threads and removes every wake-up, because nobody goes on by itself now. The user is told which threads wait.
   *
   * @returns the parked threads
   */
  // TEST:extension.test.ts[threads: /new]
  const parkAll = ({ threads, followup }: Parts, ctx: ExtensionContext): Thread[] => {
    const parked = threads.parkAll();
    followup.clearAll();
    const holding = parked.filter(({ locks }) => locks).map((each) => `${each.id} keeps ${heldText(each)}`);
    const kept = holding.length ? ` Locked until then: ${holding.join("; ")}.` : "";
    if (parked.length) ctx.ui.notify(`Parked: ${nameThreads(parked)}. The commander can take up what is parked again.${kept}`, "info");
    return parked;
  };

  /**
   * Looks what became of the locks that the threads have or wait for, and shows the user what the window does not show otherwise.
   *
   * While the model works, a note would wait for the end of its turn, and the thread can have got the lock until then. So what threads wait
   * for is looked at once the model is at rest: what is told then is true, and a thread that got its lock meanwhile waits no more.
   *
   * @param parts - the space with its threads
   * @param ctx - the window, and whether the model works
   * @param wake - whether what is found starts a turn
   * @returns what the model is to be told, or an empty text
   */
  // TEST:thread-locks.test.ts[another commander, left behind, a circle, opened cold, an agent at rest, overtaken]
  const lockNews = (parts: Parts, ctx: ExtensionContext, wake: boolean): string => {
    const busy = wake && !ctx.isIdle();
    const catchUp = waitsAside && !busy;
    if (context.deciding || (!catchUp && Date.now() - locksLooked < LOCKS_EVERY)) return "";
    locksLooked = Date.now();
    waitsAside = busy;
    parts.threads.forgetOver();
    const lost = lostLocks(parts);
    // When a commander is only opened nothing of this starts a turn, and the window does not show the note: the user is told all of it, as with
    // a wake-up that is over.
    const news = busy ? [] : waitNews(parts);
    for (const { shows } of news.filter(({ free }) => free || !wake)) ctx.ui.notify(shows, "info");
    if (!wake) for (const line of lost) ctx.ui.notify(line, "info");
    const said = [...lost, ...news.map(({ text }) => text)];
    if (said.length && wake) reminders.busy();
    return said.length ? `${NOTE}${said.join(" ")}` : "";
  };

  /**
   * Finds what the commander before noted as told although it is not known to have reached the model.
   *
   * @param parts - the space
   * @param ctx - the window
   * @param wake - whether the commander goes on. Only then a wake-up still counts
   */
  // TEST:extension.test.ts[undelivered notes]
  const takeBack = ({ crew, undelivered }: Parts, ctx: ExtensionContext, wake: boolean): void => {
    delivery.forget();
    crew.takeBack();
    const notes = undelivered.take();
    for (const { text } of notes.filter((note) => note.wake)) {
      if (wake) wakeWith(undelivered, ctx, text);
      else ctx.ui.notify(`Not carried out, because dgrm was closed: ${text}`, "info");
    }
    const locks = notes.filter((note) => !note.wake).map(({ text }) => text.replace(NOTE, "").replace(AGAIN, ""));
    if (!locks.length) return;
    if (!wake) for (const line of locks) ctx.ui.notify(line, "info");
    locksUntold = `${NOTE}${AGAIN}${locks.join(" ")}`;
    undelivered.keep({ text: locksUntold });
  };

  /** Finds the open goals that nobody works on and nothing will wake the commander for; the answer to an open question will. */
  // TEST:extension.test.ts[goal_status, crashed]
  const goalsLeft = ({ crew, followup, threads }: Parts): Thread[] => {
    // One that waits for another thread or for a lock has nothing to go on with.
    const asked = questions.threads;
    const open = threads.open.filter((each) => !threads.waitsFor(each).length && !onlyWaits(each) && !asked.includes(each.id));
    if (!open.length || followup.scheduled.length || crew.list().some((agent) => agent.state === "working")) return [];
    return open;
  };

  /**
   * Finds the changes without a decision and the questions without an answer in the files of the tasks. A parked thread waits by itself, and
   * one that is not known any more ended long ago.
   */
  // TEST:extension.test.ts[found again, long over]
  const findOpen = ({ crew, threads }: Parts): void => {
    const wanted = [...crew.list(), ...crew.closedUndecided()].filter(({ thread, asks }) => asks || !thread || threads.find(thread)?.state === "open");
    reminders.find(wanted, crew);
  };

  /** Wakes the model for scheduled wake-ups that are due, with the sentence that names them. */
  const wakeWith = (undelivered: Undelivered, ctx: ExtensionContext, said: string, more = ""): void => {
    reminders.busy();
    undelivered.keep({ text: said, wake: true });
    const content = `${NOTE}${said} Check current status (space_status / task_report) and continue.${more && `\n\n${more}`}`;
    bring(ctx, true, content, () => {
      undelivered.drop(said);
      if (more) undelivered.drop(more);
    });
  };

  /** Shows the agents in the footer and wakes the model when one of them or a scheduled wake-up needs it. */
  const look = (name: string, all: Parts, ctx: ExtensionContext, wake: boolean) => {
    const { crew, followup, threads, undelivered } = all;
    // Not every end of a turn is followed by an event.
    appeared(ctx);
    let { minutes } = LATE_WITHOUT_SETTINGS;
    try {
      const { limits, lost, presets } = settingsNow();
      ({ minutes } = limits);
      if (lost && !toldLost) ctx.ui.notify(`The preset of models that this space used is gone. "${presets[0]!.name}" counts now.`, "warning");
      toldLost = lost === true;
      mistake = "";
    } catch (error) {
      // The agents have to be watched all the same.
      if (mistake !== (error as Error).message) ctx.ui.notify((mistake = (error as Error).message), "error");
    }
    const batch = crew.news(minutes);
    // An agent that came to rest gave back its locks, so this look does not wait for its time.
    if (batch.length) locksLooked = 0;
    // What the locks bring goes along with the first message: a second one would come only after the turn that the first one starts.
    let failed: { error: unknown } | undefined;
    try {
      if (!locksUntold) {
        locksUntold = lockNews(all, ctx, wake);
        // It is noted with the threads that this was told.
        if (locksUntold) undelivered.keep({ text: locksUntold });
      }
    } catch (error) {
      // The news of the agents is told only once, so it goes out first.
      failed = { error };
    }
    /** Takes that out, to go along with one message. */
    const takeLocks = (): string => {
      const text = locksUntold;
      locksUntold = "";
      return text;
    };
    for (const news of batch) {
      if (wake) reminders.told(news);
      const { agent, outcome, late, questions } = news;
      // Others read these details, too (Collie), and know one question.
      const question = questions?.[0];
      // The content is written for the model; the window of the commander words these facts for the user.
      const details = { task: agent.task, role: agent.role, title: agent.title, thread: agent.thread, state: agent.state, outcome, late, question, wake };
      const line = tell(news, toName(threads, agent), questions || late ? [] : sharedFiles(all, agent));
      const locks = takeLocks();
      bring(ctx, wake, locks ? `${line}\n\n${locks}` : line, () => {
        crew.delivered(news);
        if (locks) undelivered.drop(locks);
      }, details);
    }
    if (!wake) {
      // Opening a commander cold must not start work or spend tokens on a wake-up that expired while closed.
      for (let expired; (expired = followup.dropExpiredWake()); ) ctx.ui.notify(`A scheduled wake-up expired while dgrm was closed: ${expired.reason}`, "info");
    } else {
      // Should no turn come of what the user wrote, the wake-ups must not wait for its end for ever.
      if (answering && Date.now() - answering > ANSWER_LIMIT && ctx.isIdle()) answering = 0;
      const due = answering ? undefined : followup.takeDueWake();
      if (!followup.held().length) toldHeld = false;
      else if (!toldHeld) {
        toldHeld = true;
        ctx.ui.notify(`${MAX_WAKE_STREAK} automatic wake-ups ran without a message from you. The next ones wait until you write.`, "info");
      }
      if (due) {
        // Those that are due at the same time are told together: they cost one turn.
        const reasons = [due, ...(due.more ?? [])].map((each) => wakeText(each, threads));
        const said = reasons.length === 1 ? `Your scheduled wake-up is due: ${reasons[0]}` : `${reasons.length} of your scheduled wake-ups are due: ${reasons.join(" | ")}`;
        for (const reason of reasons) ctx.ui.notify(`Scheduled wake-up: ${reason}`, "info");
        wakeWith(undelivered, ctx, said, takeLocks());
      }
    }
    if (locksUntold) {
      const locks = takeLocks();
      bring(ctx, wake, locks, () => undelivered.drop(locks));
    }
    if (failed) throw failed.error;
    const agents = crew.list().map((agent) => `${agent.task} ${agent.asks ? "asks" : agent.state}`);
    const next = answering ? undefined : followup.footer();
    ctx.ui.setStatus("commander", [`commander of ${name}`, ...agents, ...(next ? [next] : [])].join(" · "));
  };

  pi.on("session_start", async (event, ctx) => {
    clearInterval(timer);
    context.passing = { commands: [], folders: [], programs: [] };
    const branch = ctx.sessionManager?.getBranch?.() ?? [];
    reminders.begin(hasOpenForm(branch), wasStopped(branch));
    /** The name of the space, once it was looked at for the first time. */
    let name: string | undefined;
    /** Whether it was looked for what the commander before did not get told. */
    let back = false;
    /** What stood last in the conversation before anything was added to it here. A look that failed is repeated, so it is read only once. */
    let ending: { last?: SessionEntry } | undefined;
    // TEST:extension.test.ts[renewed]
    // What happened while no commander ran is only shown: opening one must not start work, or cost, by itself. After the change to
    // a newer version the commander never stopped working, so it goes on with it, and so does one whose pi crashed.
    const renewed = process.env[RENEWED_VAR] !== undefined && !reminders.halted;
    const crashed = process.env[CRASHED_VAR] !== undefined;
    delete process.env[RENEWED_VAR];
    delete process.env[CRASHED_VAR];
    /** Whether a look is under way; opening a space can take longer than the time between two looks. */
    let looking = false;
    /** When to try again after a space could not be opened. */
    let notBefore = 0;

    // Nothing here may throw: an error in a timer would end the commander.
    const watch = async () => {
      if (looking || Date.now() < notBefore) return;
      looking = true;
      try {
        const all = await parts();
        const { scope, crew, threads } = all;
        // The news of the agents does not wait for it.
        void all.trees.clearCards();
        if (name === undefined) {
          const found = (await scope.status()).name;
          crew.prune();
          threads.prune();
          // A new or resumed conversation does not go on with the goals and wake-ups of the previous one. The goals are kept, because
          // their agents and branches are still there.
          if (event.reason === "new" || event.reason === "resume") parkAll(all, ctx);
          if (threads.lost && !toldBroken) ctx.ui.notify(`Some goals could not be read and are missing. Tell the commander what is still to do. The file: ${threads.lost}`, "warning");
          toldBroken = true;
          if (!context.releases) await nameReleases(scope, ctx.cwd);
          for (const { text } of undecidedLocks(scope)) ctx.ui.notify(text, "warning");
          // News that came while the older version closed may stand in the conversation without an answer.
          ending ??= { last: renewed ? ctx.sessionManager.getBranch().findLast(({ type }) => type === "message" || type === "custom_message") : undefined };
          const { last } = ending;
          // Only once: when the look fails and is repeated, what it already brought is on its way.
          if (!back) {
            // First of all, so that whatever starts a turn finds it in the conversation.
            if (crashed) pi.sendMessage({ customType: "commander-crashed", content: CRASHED, display: false });
            takeBack(all, ctx, renewed);
            if (renewed) findOpen(all);
          }
          back = true;
          look(found, all, ctx, renewed);
          if (last?.type === "custom_message" && (last.details as { wake?: boolean } | undefined)?.wake) {
            pi.sendMessage({ customType: "commander-renewed", content: RENEWED, display: false }, { triggerTurn: true, deliverAs: "followUp" });
          } else if (crashed && renewed && !context.woke && !reminders.formOpen && (cutOff(last) || reminders.any || goalsLeft(all).length)) {
            // TEST:extension.test.ts[crashed]
            pi.sendMessage({ customType: "commander-renewed", content: GO_ON, display: false }, { triggerTurn: true, deliverAs: "followUp" });
          }
          name = found;
          nameSpace(process.env, scope.key, found);
        } else {
          // Not every work of pi ends with a run, such as shortening the conversation.
          tellAnswers(ctx);
          look(name, all, ctx, !reminders.halted);
        }
        trouble = "";
      } catch (error) {
        if (!context.opened) notBefore = Date.now() + OPEN_AGAIN_AFTER;
        const { message } = error as Error;
        if (trouble !== message) ctx.ui.notify(`Commander: ${(trouble = message)}`, "error");
      } finally {
        looking = false;
      }
    };
    timer = setInterval(() => void watch(), LOOK_EVERY);
    // TEST:extension.test.ts[went back]
    // Agents belong to the space and not to a conversation, so what this one says about them may be long over.
    if (event.reason === "resume") pi.sendMessage({ customType: "commander-went-back", content: WENT_BACK, display: false });
    await watch();
  });

  // The window sends this when the user confirmed `/stop`. A text of the user never runs it: the window puts a space before a slash.
  // TEST:extension.test.ts[stop all], open-questions.test.ts[busy], git.test.ts[busy]
  pi.registerCommand(STOP_ALL, {
    description: "Interrupts the commander and all of its agents",
    handler: async (args, ctx) => {
      // Before the run ends, or its end would tell the model of them and start it again.
      context.stops++;
      forgetAnswers(() => true);
      const unused = questions.clear();
      if (args.trim() === STOP_RUN) {
        if (unused) ctx.ui.notify("What you agreed to and was not done yet is taken back.", "info");
        ctx.abort();
        return;
      }
      reminders.stop();
      // First the commander, so that it cannot start another agent behind this.
      ctx.abort();
      await ctx.waitForIdle();
      const all = await parts();
      const { crew } = all;
      const parked = parkAll(all, ctx);
      const working = crew.list().filter(({ state }) => state === "working").map(({ task }) => task);
      for (const id of working) crew.interrupt(id);
      const content = [
        STOPPED,
        ...(working.length ? [`These agents were interrupted, too: ${working.join(", ")}.`] : []),
        ...(parked.length ? [`These threads are parked: ${nameThreads(parked)}. When the user wants to go on with one, open it with goal_status.`] : []),
      ].join(" ");
      pi.sendMessage({ customType: STOPPED_TYPE, content, display: false });
    },
  });

  pi.on("session_shutdown", async (event) => {
    clearInterval(timer);
    // Another conversation knows nothing of them. When the program closes, its next start tells that they are gone.
    const closes = event.reason === "quit" || event.reason === "reload";
    if (!closes) {
      context.stops++;
      forgetAnswers(() => true);
    }
    context.untold = [];
    questions.clear(closes);
  });

  pi.on("input", async (event) => {
    if (event.source === "extension") return;
    reminders.wrote();
    // Answers that the window sent without the user do not say that the user looked at anything.
    if (isAlone(event.text)) return;
    context.userSpoke = Date.now();
    hidden.clear();
    // The failures before this do not count any more, so nobody has to decide about them.
    const untoldYes = forgetAnswers(({ call, yes }) => yes && call.startsWith(FAILURES));
    if (questions.doneAll(FAILURES) || untoldYes) pi.sendMessage({ customType: "commander-question-over", content: GOES_ON, display: false }, { triggerTurn: false });
    if (context.opened) {
      try {
        const { followup } = await context.opened;
        if (followup.held().length) answering = Date.now();
        followup.resetStreak();
      } catch {
        // Space failed to open; nothing to reset yet.
      }
    }
  });

  // Appends a short hidden reminder after every user prompt so the commander delegates instead of doing an agent's work itself.
  // TEST:extension.test.ts[focus reminder]
  pi.on("before_agent_start", async (event) => {
    if (event.messageType !== "user") return undefined;
    return { message: { customType: "commander-focus", content: FOCUS_REMINDER, display: false } };
  });

  pi.on("agent_end", async (event) => {
    reminders.ran(failureOf(event.messages) !== undefined);
  });

  // A turn that ends without deciding about a change, answering an agent's question, or acting on an active goal gets one reminder.
  // Questions the reminders hold for the user stay quiet while an `ask_user` form is open, and are checked again after the user replies.
  // TEST:extension.test.ts[reminder, question reminder, goal_status]
  pi.on("agent_settled", async (event, ctx) => {
    answering = 0;
    // In its own window pi throws its queue away when the user interrupts it; behind ours it keeps it for the next turn.
    // TEST:delivery.test.ts[own window]
    if (event.aborted && ctx.mode === "tui") for (const { content, done, details } of delivery.dropped()) bring(ctx, false, content, done, details && { ...details, wake: false });
    const calm = reminders.settled(event.aborted);
    // After a failure of the model the next one goes on first (`keepGoing`); the watch tells the answers once it is at rest.
    if ((calm || event.aborted) && tellAnswers(ctx)) return;
    if (!calm) return;
    if (reminders.any) {
      const { changes, questions } = reminders.take((await parts()).crew);
      if (changes.length || questions.length) {
        reminders.remind();
        const content = [...(changes.length ? [remind(changes)] : []), ...(questions.length ? [remindQuestions(questions)] : [])].join("\n\n");
        pi.sendMessage({ customType: "agent-news", content, display: true }, { triggerTurn: true });
        return;
      }
    }

    // One-shot check for an active multi-step goal left idle with no working agent, open form, or scheduled wake-up.
    if (!reminders.goalDue || !context.opened) return;
    let current: Parts;
    try {
      current = await context.opened;
    } catch {
      return;
    }
    const open = goalsLeft(current);
    if (!open.length) return;
    reminders.remindGoal();
    pi.sendMessage({ customType: "agent-news", content: open.length === 1 ? remindGoal(open[0]!.goal) : remindThreads(open), display: true }, { triggerTurn: true });
  });

  // Without this a short failure of the network would stop the whole work, although the agents go on.
  keepGoing(pi, () => {
    try {
      return settingsNow().roles.commander;
    } catch {
      // The mistake is shown by `look`; the present model can still be tried again.
      return [];
    }
  });
  spaceTools(context, models, locking, tooling);
  startTool(context, models, messages, locking, tooling, rules);
  gitTools(messages, locking, tooling, rules);
  landingTool(context, messages, locking, tooling, rules);
  agentTools(context, models, messages, locking, tooling, rules);
  readingTools(context, tooling, rules);
  goalTools(context, locking, tooling);
}
