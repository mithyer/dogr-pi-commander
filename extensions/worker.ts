// The pi extension of every agent the commander starts. It takes the orders of the commander, writes down what happens, adds the tool
// `report`, refuses tool calls that leave the task, and holds back those that the commander has to allow first.

import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isAntigravity } from "../src/antigravity.ts";
import { prepareRequests } from "../src/cache.ts";
import { FROM_COMMANDER } from "../src/conversation.ts";
import { absolute, agentTools, besideReading, judge, ownPlaces } from "../src/guard.ts";
import { Devices } from "../src/locks.ts";
import { HandedOn, devicesOf, installedPlugins, judgePlugin, pluginOf, repeatOf } from "../src/plugins.ts";
import { failureOf, useModel } from "../src/recovery.ts";
import { type Choice, letsThrough } from "../src/roles.ts";
import { purposeIn } from "../src/purpose.ts";
import { REFLOG_MARK, REFLOG_VAR, changedFiles, changedLines, headCommit, hold, insideSubmodules, mergedFiles, movedSince, ownFiles, snapshot } from "../src/snapshot.ts";
import { type Answer, type Merged, type Order, type Repeat, type Report, type Rest, TASK_VAR, TaskFolder, nextOrder, owesReport } from "../src/tasks.ts";
import { useVersion } from "../src/version.ts";
import { neededSoon } from "../src/warm.ts";
import { oneLine } from "../src/world.ts";

/** How often the agent looks for new orders, in milliseconds. */
const LOOK_EVERY = 500;

/** How long pi gets to begin a run for a message, in milliseconds. Only tests set the variable. */
const START_WAIT = Number(process.env.DOGR_COMMANDER_START_WAIT) || 20_000;

/** How long an agent waits for an answer to a question, in milliseconds. Only tests set the variable. */
const ANSWER_WAIT = Number(process.env.DOGR_COMMANDER_ANSWER_WAIT) || 10 * 60_000;

/** The longest command that is put to somebody; a longer one could hide its end. */
const LONGEST_CALL = 4_000;

/** The reason given when pi did not begin a run: it shows such an error in the pane only and tells nobody. */
const NOT_STARTED = "The run did not start: pi could not send the message, for example because the model has no login. Its pane says why.";

/** Stands in front of every instruction, because the model sees what the user types in the same way. The worker prompt names it. */

/** Sent once when the agent stops without a report. */
const REMINDER =
  "You stopped without a report. If the work is not finished, go on. Otherwise call the tool `report` now, with the outcome that fits, " +
  "or with `question` when you need an answer.";

/** Sent to the next model after one failed. The work so far stays in the session, so it only has to go on. */
const GO_ON = `${FROM_COMMANDER}\nThe model before you failed. Go on with the last instruction where it stopped. Look at what is already there first.`;

/** Goes along with what the user types while an instruction has no report yet. Only the model can tell a question from a "go on". */
const STILL_OWED =
  "[note of dgrm, not a message of the user] The last instruction of the commander has no report yet. If the user lets you go on with " +
  "it, finish it and then call the tool `report`. If the user only asks or wants something else, answer here without `report`.";

/** Said when a device is in use: nobody waits for one inside of a run, so that two agents never wait for each other. */
const ELSEWHERE = "Do not wait for it: go on with what needs no device.";

/** What an agent can say about its own work. */
const OUTCOME = {
  type: "string",
  enum: ["done", "failed", "question"],
  description: "done: the work is finished; failed: you could not finish it; question: you need an answer to go on",
};

/** The same for a debugger, which can finish its work and still have found something wrong. pi refuses `rejected` from anybody else. */
const VERDICT = {
  type: "string",
  enum: ["done", "rejected", "failed", "question"],
  description:
    "done: you finished the check and everything fits, or you found the cause you were asked for; rejected: what you checked does not " +
    "fit; failed: you could not finish; question: you need an answer to go on",
};

/** The parameters of the tool `report`; the same fields as {@link Report}. `outcome` depends on the role. */
const REPORT_PARAMETERS = {
  type: "object",
  properties: {
    outcome: OUTCOME,
    gist: {
      type: "string",
      description:
        "The result for the user, who reads only this: one short sentence in the language of the user, at most 80 columns (40 Chinese " +
        "characters), in words that need no knowledge of the code. With the outcome question it is what has to be decided",
    },
    summary: { type: "string", description: "What you did, what does not fit, or why it failed. Say plainly what is not done or not checked." },
    question: { type: "string", description: "The question, with the choices you see. Only for the outcome question." },
    commits: { type: "array", items: { type: "string" }, description: "The commits you made" },
    checks: {
      type: "array",
      description: "The checks you really ran, with their real results",
      items: {
        type: "object",
        properties: { command: { type: "string" }, passed: { type: "boolean" } },
        required: ["command", "passed"],
        additionalProperties: false,
      },
    },
    files: { type: "array", items: { type: "string" }, description: "Files somebody should read" },
  },
  required: ["outcome", "gist", "summary"],
  additionalProperties: false,
};

/**
 * The entry point pi calls.
 *
 * @param pi - the interface of pi for extensions
 * @throws Error when pi was not started by the commander
 */
// TEST:worker.test.ts
export default function worker(pi: ExtensionAPI): void {
  prepareRequests(pi);
  const path = process.env[TASK_VAR];
  if (!path) throw new Error("This extension belongs to an agent of the commander.");
  const folder = new TaskFolder(path);
  const task = folder.task();
  /** What may have come along. Whether a plugin really did shows in where a tool comes from. */
  const plugins = installedPlugins(process.env);
  /** What belongs to dgrm itself, which the agent never changes. */
  const own = ownPlaces(task.settings);

  /** Looks for orders while the session is open. */
  let timer: NodeJS.Timeout | undefined;
  /** Whether a run is going on. A reminder belongs to the run before it. */
  let busy = false;
  /** Who began the current run. */
  let by: "commander" | "user" = "commander";
  /** Whether the user began the current run while an instruction still had no report: the run may finish that work. */
  let owed = false;
  /** Whether the current run handed in a report. */
  let reported = false;
  /** Whether the agent was already asked for its report in this run. */
  let reminded = false;
  /** The error of the model at the end of the last turn, if any. */
  let error: string | undefined;
  /** The number of the task's model that is in use. */
  let model = 0;
  /** Its name. */
  let used = task.began ?? task.models[0]?.model ?? "";
  /** The models that count from the next run of an instruction on, because the user set others. */
  let coming: Choice[] | undefined = task.began === undefined ? undefined : task.models;
  /** The numbers of the models that failed for the present instruction. */
  const failed = new Set<number>();
  /** Set from the moment a message is given to pi until its run begins: the time at which it is given up. */
  let starting: number | undefined;
  /** Whether a run was interrupted and is not over yet. */
  let stopping = false;
  /** Whether the end of a run is being dealt with. */
  let settling = false;
  /** The files of the folder as they were before the run on an instruction, until that run is over. */
  let before: { tree?: string } | undefined;
  /** Whether the folder is held for the current run of a debugger that checks a plan, so that it may run tests. It ends when the agent rests. */
  let holds = false;
  /** The commit that was checked out then. */
  let commit: string | undefined;
  /** The files that the agent wrote with a tool of pi in that run, as absolute paths. */
  const written = new Set<string>();
  /** When the run began whose files are looked at, in milliseconds. */
  let since = 0;
  /** The calls of a planner that were allowed to change files and are not over yet. */
  const changing = new Set<string>();
  /** The calls of the gateway to MCP servers that were allowed. */
  const handedOn = new HandedOn();
  /** What the commander allowed together with further calls like it. Its next instruction and a word of the user end that. */
  let repeats: Repeat[] = [];
  /** The folders outside of the work folder that the commander allowed to be read, for as long as `repeats`. */
  let opened: string[] = [];
  /** The calls that throw something away and are not over yet. */
  const losing = new Set<string>();
  /** The devices it uses, which nobody else may use until it comes to rest. */
  const using = new Devices(folder, process.env);
  /** What ends each wait for an answer without one. Several calls can wait at once, when a script of the agent makes them. */
  const waiting = new Set<() => void>();
  /** The size of the conversation after the last run, in tokens; missing when it is not known. */
  let context: number | undefined;
  /**
   * How often a call with an id came by the guard and has no result yet. They are counted because nothing keeps a provider from giving
   * two calls the same id. One that was refused never has a result and stays here, which can hide a call and never raises a false alarm.
   */
  const seen = new Map<string, number>();
  /** Why this agent has to close: a call ran that the guard did not see. */
  let broken: string | undefined;
  /** The name of the task as the session has it. */
  let named = task.title;

  /**
   * Waits until the commander answered a question.
   *
   * @param id - the number of the question
   * @param signal - the signal of the run
   * @returns the answer, or nothing when none came in time or the run was interrupted
   */
  const answerTo = (id: number, signal?: AbortSignal): Promise<Answer | undefined> =>
    new Promise((resolve) => {
      const end = Date.now() + ANSWER_WAIT;
      const done = (answer?: Answer) => {
        clearInterval(look);
        signal?.removeEventListener("abort", stop);
        waiting.delete(stop);
        resolve(answer);
      };
      const stop = () => done();
      const look = setInterval(() => {
        const answer = folder.answers().find((each) => each.id === id);
        if (signal?.aborted) done();
        else if (answer || Date.now() > end) done(answer);
      }, LOOK_EVERY);
      signal?.addEventListener("abort", stop);
      waiting.add(stop);
    });

  /** Writes down which thinking level pi really uses, for the cards of the commander: it can be another one than the task asks for. */
  // TEST:worker.test.ts[level]
  const tellLevel = (ctx: ExtensionContext) => {
    if (!ctx.model) return;
    const level = ctx.model.reasoning ? pi.getThinkingLevel() : undefined;
    folder.tellLevel({ model: `${ctx.model.provider}/${ctx.model.id}`, ...(level ? { level } : {}), at: Date.now() });
  };

  /**
   * Uses another of the task's models from now on.
   *
   * @param ctx - the context of the event
   * @param index - its number
   * @param back - whether the model before did not fail
   * @returns whether pi can use it
   */
  const change = async (ctx: ExtensionContext, index: number, back = false): Promise<boolean> => {
    const choice = task.models[index]!;
    if (!(await useModel(pi, ctx, choice))) return false;
    folder.note({ kind: "model", model: choice.model, after: used, ...(back ? { back } : {}) });
    used = choice.model;
    model = index;
    return true;
  };

  /**
   * Goes to the best model of the task that did not fail for this instruction.
   *
   * @param ctx - the context of the event
   * @returns whether there was one
   */
  const nextModel = async (ctx: ExtensionContext): Promise<boolean> => {
    failed.add(model);
    for (let index = 0; index < task.models.length; index++) {
      if (failed.has(index)) continue;
      if (await change(ctx, index)) return true;
      failed.add(index);
    }
    return false;
  };

  /**
   * Returns to a model that stands before the present one in the task's list, if pi can use one.
   *
   * @param ctx - the context of the event
   * @param back - whether the present model did not fail
   */
  const toPreferred = async (ctx: ExtensionContext, back: boolean): Promise<void> => {
    for (let index = 0; index < model; index++) if (await change(ctx, index, back)) return;
  };

  /**
   * Goes to the models that the user set meanwhile. When pi can use none of them, the agent stays with those it has.
   *
   * @param ctx - the context of the event
   * @param models - the new models, the preferred one first
   */
  // TEST:worker.test.ts[preset]
  const toOthers = async (ctx: ExtensionContext, models: Choice[]): Promise<void> => {
    const before = used;
    for (const [index, choice] of models.entries()) {
      if (!(await useModel(pi, ctx, choice))) continue;
      task.models = models;
      used = choice.model;
      model = index;
      break;
    }
    // Also when nothing changed: the task names the new models by now, and this tells which one really is in use.
    folder.note({ kind: "model", model: used, after: before, back: true, chosen: true });
  };

  /** Starts to count a run anew. */
  const begin = (who: typeof by) => {
    by = who;
    owed = who === "user" && owesReport(folder.notes(), folder.orders());
    reported = false;
    reminded = false;
    error = undefined;
  };

  /** Says for a note whether files in a submodule are not committed. Only a debugger has to have seen exactly what is committed. */
  // TEST:worker.test.ts[inside]
  const inside = (): { inside?: true } => (task.role === "debugger" && insideSubmodules(task.folder).length ? { inside: true } : {});

  /** Notes what the folder holds before a run on an instruction, or one that may go on with it, so that nobody has to take the agent's word for what it changed. */
  const lookBefore = () => {
    // A planner writes only its plan, which lies outside of the project. What it is allowed to change is noted call by call.
    // Who checks a plan and only reads changes nothing, and what somebody else changes there meanwhile must not count as its work.
    before = task.role === "planner" || (task.planCheck && !holds) ? undefined : snapshot(task.folder);
    commit = before && headCommit(task.folder);
    written.clear();
    since = Date.now();
    if (before) folder.note({ kind: "before", ...before, ...(commit ? { commit } : {}), ...inside(), at: Date.now() });
  };

  /**
   * Finds the files that a run changed. For a debugger what others committed meanwhile is left out: a second debugger would have to
   * judge it, although the first one changed nothing. For the others it is only told what changed, so there everything counts.
   *
   * @param tree - the tree before the run
   * @param after - the tree after it
   * @returns the files; nothing when git cannot tell
   */
  // TEST:worker.test.ts[trees, others]
  const filesOf = (tree: string, after: string): string[] | undefined =>
    task.role === "debugger" ? ownFiles(task.folder, { tree, ...(commit ? { commit } : {}) }, after, written) : changedFiles(task.folder, tree, after);

  /**
   * Finds what of a coder's change only came in with a merge, for telling it apart. It stays part of the change.
   *
   * @param from - the tree before the run
   * @param after - the tree after it
   * @returns the files with their lines; nothing when there are none or git cannot tell
   */
  // TEST:worker.test.ts[merged]
  const mergedIn = (from: string, after: string): { merged: Merged } | undefined => {
    if (task.role !== "coder") return undefined;
    const files = mergedFiles(task.folder, { tree: from, ...(commit ? { commit } : {}) }, after, since, written);
    const lines = files.length ? changedLines(task.folder, from, after, files) : undefined;
    return lines && { merged: { files, added: lines[0], removed: lines[1] } };
  };

  /**
   * Notes what the run changed.
   *
   * @param ran - false when no run began, so that nothing in the folder is the agent's
   */
  const lookAfter = (ran = true) => {
    if (!before) return;
    const { tree } = before;
    before = undefined;
    const after = ran ? snapshot(task.folder)?.tree : tree;
    const files = tree && after ? filesOf(tree, after) : undefined;
    const lines = files?.length ? changedLines(task.folder, tree!, after!, files) : undefined;
    const merged = files?.length ? mergedIn(tree!, after!) : undefined;
    // Two different trees count as a change. When nothing in between is the agent's, the first one stands for both.
    const end = task.role === "debugger" && !files?.length ? tree : after;
    const now = headCommit(task.folder);
    folder.note({ kind: "after", ...(files ? { tree: end!, files } : {}), ...(now ? { commit: now } : {}), ...inside(), ...(lines ? { lines } : {}), ...merged, at: Date.now() });
  };

  /**
   * Notes what the folder of a planner holds before a call that was allowed to change files. The commander starts nobody else there
   * until the end of the call is noted.
   *
   * @param call - the id of the call
   */
  // TEST:worker.test.ts[planner]
  const beginChange = (call: string) => {
    if (!changing.size) {
      before = snapshot(task.folder) ?? {};
      folder.note({ kind: "before", ...before, at: Date.now() });
    }
    changing.add(call);
  };

  /**
   * Keeps what the repositories of a call hold before the call throws something away.
   *
   * @param call - the id of the call
   * @param what - its command
   * @param folders - where git throws something away
   * @throws Error when not everything could be kept, so that the call must not run
   */
  // TEST:worker.test.ts[thrown away]
  const keepBefore = (call: string, what: string, folders: string[]) => {
    const held = folders.flatMap((each) => hold(each) ?? []);
    // Several folders can lie in one repository.
    for (const each of new Map(held.map((one) => [one.folder, one])).values()) folder.keep({ ...each, call, what, at: Date.now() });
    losing.add(call);
  };

  /** Writes down that the agent came to rest. */
  const rest = (why: Rest, reason?: string, ran = true) => {
    // Before the note of the rest: it is what wakes the commander.
    lookAfter(ran);
    changing.clear();
    // Before the note as well: whoever is woken by it may need the device.
    using.release();
    busy = false;
    // From here on somebody else may start in the folder. What the user begins in this pane only reads as well.
    holds = false;
    folder.note({ kind: "rest", why, ...(reason ? { error: reason } : {}), at: Date.now(), ...(context ? { context } : {}) });
  };

  /**
   * Gives an instruction of the commander to pi. It is sent through pi instead of typed into the terminal: a text with several lines
   * stays one message, it cannot mix with what the user is typing, and pi tells the two apart.
   *
   * @param ctx - the context of the event
   * @param order - the instruction, with the models of the task from now on when the user set others
   */
  const instruct = async (ctx: ExtensionContext, { text = "", gist, models, holds: held }: Order): Promise<void> => {
    // A run that is going on ends with the model it has.
    coming = models ?? coming;
    // Into a run of the commander the text is steered; a new run has to be waited for.
    const fresh = !busy;
    if (fresh) {
      // Nothing else is taken while the model is changed.
      starting = Number.POSITIVE_INFINITY;
      if (coming) await toOthers(ctx, coming);
      coming = undefined;
      // The last model of a debugger is the one of the author, so it does not stay where a failure brought it.
      if (task.role === "debugger") await toPreferred(ctx, true);
    }
    // The commander gives an agent that is already here another piece of work, with a name of its own.
    const { title } = folder.task();
    if (title !== named) pi.setSessionName(`${task.id}: ${(named = title)}`);
    failed.clear();
    repeats = [];
    opened = [];
    begin("commander");
    // A run that is going on keeps what it began with: the folder was not looked at before it.
    if (fresh) holds = held === true;
    if (fresh) lookBefore();
    if (fresh) starting = Date.now() + START_WAIT;
    // The instruction is mostly English. This line alone tells the agent which language the user reads.
    const shown = gist ? `\n\nThe user sees this instruction as ${JSON.stringify(gist)}. Write \`gist\` of your report in that language.` : "";
    pi.sendUserMessage(`${FROM_COMMANDER}\n${text}${shown}`, { deliverAs: "steer" });
  };

  /** Takes the orders that were not taken yet. The log says which, so an order is never carried out twice. */
  const takeOrders = (ctx: ExtensionContext) => {
    // It is about to close, and whatever it began now would run without the guard.
    if (settling || broken) return;
    if (starting !== undefined) {
      // While pi compacts the session it is not idle, and the run still comes.
      if (Date.now() < starting || !ctx.isIdle()) return;
      starting = undefined;
      rest("error", NOT_STARTED, false);
    }
    // What is said to an interrupted run is lost with it, so the next order waits until the run is over.
    if (stopping && !ctx.isIdle()) return;
    stopping = false;
    const orders = folder.orders();
    let dropped = false;
    for (let index = nextOrder(folder.notes()); index < orders.length; index++) {
      const order = orders[index]!;
      // A run of the user is not steered by the commander: the user wins, and the instruction waits until that run is over.
      const waits = order.kind === "instruction" && (busy ? by === "user" : !ctx.isIdle());
      // Unless an order to stop or to close follows, which takes the waiting instruction with it.
      const cancelled = waits && orders.slice(index + 1).some((later) => later.kind !== "instruction");
      if (waits && !cancelled) return;
      folder.note({ kind: "took", order: index, at: Date.now(), ...(cancelled ? { dropped: true as const } : {}) });
      if (cancelled) {
        dropped = true;
        // The commander says it only once that there are other models.
        coming = order.models ?? coming;
      } else if (order.kind === "end") {
        // pi closes only when the run is over, and a run that waits for an answer is not.
        for (const giveUp of [...waiting]) giveUp();
        ctx.shutdown();
        return;
      } else if (order.kind === "stop") {
        if (busy) {
          stopping = true;
          ctx.abort();
          return;
        }
        if (dropped) rest("stopped");
      } else {
        // One at a time: the next one has to know whether the run of this one began.
        void instruct(ctx, order);
        return;
      }
    }
  };

  // The files of this version stay while the agent runs, whatever version the commander changes to.
  useVersion();
  // Only for a debugger, because only there it matters who committed: `git checkout -` cannot find the branch before a marked step.
  if (task.role === "debugger") process.env[REFLOG_VAR] = REFLOG_MARK;

  pi.on("session_start", async (event, ctx) => {
    const session = ctx.sessionManager.getSessionFile();
    const known = folder.sessions();
    // The user can open a conversation of their own in this pane (`/resume`), and fork it. That one stays theirs: it keeps its name
    // and its place.
    const began = event.reason === "startup" || event.reason === "new";
    const own = began || known.includes((event.reason === "fork" ? event.previousSessionFile : session) ?? "");
    using.release();
    folder.note({ kind: "started", pid: process.pid, at: Date.now(), ...(own && session ? { session } : {}) });
    if (own) pi.setSessionName(`${task.id}: ${(named = folder.task().title)}`);
    ctx.ui.setStatus("commander", `${task.role} ${task.id} of the commander`);
    // With plugins pi was started without a list of tools. Those of pi are the ones of the role, whatever the user's settings add; the
    // guard below would refuse the others anyway, but the model should not see them.
    const active = new Set(pi.getActiveTools());
    const allowed = agentTools(task.role, task.readOnly);
    const wanted = pi.getAllTools().filter(({ name, sourceInfo }) => (sourceInfo.source === "builtin" ? allowed.includes(name) : active.has(name)));
    pi.setActiveTools(wanted.map(({ name }) => name));
    tellLevel(ctx);
    takeOrders(ctx);
    timer = setInterval(() => takeOrders(ctx), LOOK_EVERY);
  });

  // Also when the user chose another one in the pane, and when pi changed the level because the new model does not know the old one.
  pi.on("model_select", async (_event, ctx) => tellLevel(ctx));
  pi.on("thinking_level_select", async (_event, ctx) => tellLevel(ctx));

  pi.on("session_shutdown", async (event) => {
    clearInterval(timer);
    // Also before another conversation: a call that still waits for a device must not take it after that one has begun.
    using.release();
    if (event.reason !== "quit") return;
    // A run that is cut off here has changed what it has changed.
    lookAfter();
    // pi has stopped the run before it says this, so nothing is written to the conversation any more.
    folder.keepSessions();
    folder.note({ kind: "ended" });
  });

  pi.on("input", async (event) => {
    if (event.source === "extension") return;
    folder.note({ kind: "user" });
    // From here on the commander has to ask the user before it goes on with this agent, so nothing runs on its earlier word.
    repeats = [];
    opened = [];
    // A remark of the user during a run does not make it the user's own run; the report is still owed.
    if (!busy) begin("user");
  });

  pi.on("before_agent_start", async () => {
    if (by === "user" && owed) return { message: { customType: "still-owed", content: STILL_OWED, display: false } };
  });

  pi.on("agent_start", async () => {
    starting = undefined;
    // Not before the run is sure to begin: a note without its counterpart would count as a change that nobody knows. One is there
    // already when the user typed in the moment between an instruction and its run.
    if (!busy && by === "user" && owed && !before) lookBefore();
    if (!busy) folder.note({ kind: "busy", by });
    busy = true;
  });

  pi.on("turn_end", async (event, ctx) => {
    // `report` ends the run by itself only when it was the one call of the turn. With other calls beside it pi would ask the model
    // once more: that request costs money, and its failure would be taken for the failure of a finished task.
    const beside = reported && event.toolResults.length > 1 && event.toolResults.some(({ toolName }) => toolName === "report");
    // An instruction that came in meanwhile has begun a new count (`reported` is false then); what the user queued still goes on.
    if (beside && !ctx.hasPendingMessages()) ctx.abort();
  });

  pi.on("agent_end", async (event) => {
    error = failureOf(event.messages);
  });

  /**
   * Deals with the end of a run: another model, a reminder, or rest.
   *
   * @param aborted - whether the run was interrupted
   * @param ctx - the context of the event
   */
  const settle = async (aborted: boolean, ctx: ExtensionContext): Promise<void> => {
    /** Sends a message that begins another run of the same instruction. */
    const follow = (text: string) => {
      starting = Date.now() + START_WAIT;
      pi.sendUserMessage(text);
    };
    // Before everything else: also after a report, or in a run of the user, somebody has to know why the agent is gone.
    if (broken) return rest("error", broken);
    if (reported) return rest("report");
    if (by === "user" && !owed) return rest("user");
    if (aborted) return rest("stopped");
    // The user is there, so nothing is done by itself: no other model, and no reminder after what may have been only a question.
    if (by === "user") return error ? rest("error", error) : rest("unreported");
    // pi tried again on its own before this, so the model or its provider really is of no use now.
    if (error && (await nextModel(ctx))) {
      begin("commander");
      return follow(GO_ON);
    }
    if (error) {
      const reason = error;
      // Often the network was away and no model is to blame, so the next instruction begins with the preferred one again. Otherwise a
      // debugger would stay on the model of the author.
      failed.clear();
      await toPreferred(ctx, false);
      return rest("error", reason);
    }
    if (reminded) return rest("silent");
    reminded = true;
    follow(REMINDER);
  };

  pi.on("agent_settled", async (event, ctx) => {
    settling = true;
    // The models of Antigravity report no real number, and a wrong one would mislead the commander.
    context = isAntigravity({ model: used }) ? undefined : (ctx.getContextUsage()?.tokens ?? undefined);
    try {
      await settle(event.aborted, ctx);
    } finally {
      settling = false;
    }
  });

  // pi asks this before it repeats a request to keep the prompt cache. During a run, and while the user talks to the agent, its own
  // judgement stands. At rest only the files of the tasks tell whether more work is near. After a "stop" pi asks again only when
  // there was another real request.
  // TEST:warm.test.ts
  pi.on("cache_warming_decision", async () => (busy || by === "user" ? undefined : { action: neededSoon(folder) ? "warm" : "stop" }));

  pi.on("tool_call", async (event, ctx) => {
    seen.set(event.toolCallId, (seen.get(event.toolCallId) ?? 0) + 1);
    // The tool of a plugin can go on with calls of its own after the run was interrupted.
    if (broken) return { block: true, reason: broken };
    const input = event.input as Record<string, unknown>;
    if (event.toolName === "write" || event.toolName === "edit") written.add(absolute(String(input.path ?? ""), task.folder));
    // The files of the commander for all spaces lie two folders above the one of this task.
    const state = dirname(dirname(folder.path));
    const work = { ...task, planCheck: holds ? undefined : task.planCheck, state, own, pi: process.env.PI_CODING_AGENT_DIR };
    const plugin = pluginOf(plugins, pi.getAllTools().find(({ name }) => name === event.toolName)?.sourceInfo.path);
    const verdict = besideReading(work, (each) => (plugin ? judgePlugin(plugin, event.toolName, input, each) : judge(event.toolName, input, each)), opened);
    const block = (reason: string) => {
      folder.note({ kind: "refused", tool: event.toolName, reason: oneLine(reason) });
      return { block: true, reason: `Refused: ${reason} Do not work around this. If the task needs it, report it as a question.` };
    };
    if (verdict && "refuse" in verdict) return block(verdict.refuse);
    const devices = plugin ? devicesOf(input) : [];
    /** Takes the devices of the call, which runs right after this. In a run that the user began they are only noted. */
    const hold = async () => {
      const busyWith = devices.length ? await using.take(devices, by === "user") : undefined;
      return busyWith ? block(`${busyWith} ${ELSEWHERE}`) : undefined;
    };
    if (!verdict) return hold();
    // Looked at before anybody is asked, and taken only when the call runs: one that waits for an answer holds nothing.
    const busyWith = devices.length && by !== "user" ? using.trouble(devices) : undefined;
    if (busyWith) return block(`${busyWith} ${ELSEWHERE}`);
    if (plugin && handedOn.covers(plugin, event.parentToolCallId, event.toolName, input)) return undefined;
    // Which parameter of a plugin's tool matters is not known, so all of them are shown.
    const what = plugin ? JSON.stringify(input) : String(input.command ?? input.path ?? ".");
    if (what.length > LONGEST_CALL) return block(`${verdict.ask} The call is too long to be judged; make it shorter.`);
    /** Lets the call run that somebody allowed, unless it would throw away what could not be kept. */
    const run = async () => {
      const held = await hold();
      if (held) return held;
      try {
        if (verdict.loses) keepBefore(event.toolCallId, what, verdict.loses);
        if (plugin) handedOn.allow(plugin, event.toolCallId, event.toolName, input);
        return undefined;
      } catch (error) {
        return block(`${verdict.ask} It was allowed and did not run: ${(error as Error).message.split("\n")[0]}`);
      }
    };
    // In a run the user began, the user is at this pane and decides here.
    if (by === "user") {
      const about = purposeIn(ctx.sessionManager?.getBranch() ?? [], "the agent");
      const allow = await ctx.ui.confirm(verdict.ask, about ? `${about}\n\n${what}` : what, { signal: ctx.signal, timeout: ANSWER_WAIT });
      if (allow && verdict.writes) beginChange(event.toolCallId);
      folder.note({ kind: "answered", id: 0, allow, by: "user" });
      return allow ? run() : block(`${verdict.ask} The user did not allow it.`);
    }
    // What a planner may change is looked at each time, because another agent may be at work in the folder by then.
    const repeat = plugin && !verdict.writes ? repeatOf(plugin, event.toolName, input) : undefined;
    // The gateway hands the call on to its tool, and that one is of the same row.
    if (repeat && repeats.some((each) => isDeepStrictEqual(each, repeat))) return hold();
    // The user lets such calls through. A planner stays one that only reads, and what may reach the files of dgrm is looked at all the same.
    // Nothing is remembered from it: once it is switched off, the next call is asked about.
    // TEST:worker.test.ts[let through]
    if (!verdict.writes && !verdict.near && letsThrough(task.settings)) {
      const held = await run();
      if (!held) folder.note({ kind: "passed", tool: event.toolName, what, reason: [verdict.ask, ...(verdict.also ?? [])].join(" "), at: Date.now() });
      return held;
    }
    const id = folder.notes().filter((note) => note.kind === "ask").length + 1;
    const more = { ...(verdict.writes ? { writes: true as const } : {}), ...(repeat ? { repeat } : {}), ...(verdict.reads ? { reads: verdict.reads } : {}) };
    const question = { id, tool: event.toolName, what, reason: verdict.ask, ...more };
    folder.note({ kind: "ask", question, at: Date.now() });
    const answer = await answerTo(id, ctx.signal);
    // Before the note of the answer, so that there is no moment at which the change to come cannot be seen.
    if (answer?.allow && verdict.writes) beginChange(event.toolCallId);
    // Only this extension knows what the call was, so it alone decides whether further ones can be allowed.
    const further = answer?.allow && answer.further && repeat;
    if (further) repeats.push(further);
    if (answer?.allow && verdict.reads) opened.push(...verdict.reads);
    folder.note({ kind: "answered", id, allow: answer?.allow ?? false, by: answer ? "commander" : "nobody", ...(further ? { further: true } : {}) });
    if (answer?.allow) return run();
    const why = answer ? `The commander did not allow it${answer.reason ? `: ${answer.reason}` : ""}.` : "Nobody allowed it.";
    return block(`${verdict.ask} ${why}`);
  });

  // pi tells about a result only when the call ran, and it ran only after `tool_call` (tried with pi 1.11.0 for every way a call can end). One
  // that did not come by there was judged by nobody, and neither will be the next ones. To refuse them is not enough, because refusing needs
  // `tool_call` as well. What ran already cannot be taken back.
  // TEST:worker.test.ts[seen, unseen]
  pi.on("tool_result", async (event, ctx) => {
    const count = seen.get(event.toolCallId);
    if (count) {
      if (count > 1) seen.set(event.toolCallId, count - 1);
      else seen.delete(event.toolCallId);
      return;
    }
    if (broken) return;
    broken = `A call of \`${oneLine(event.toolName)}\` ran and the guard of dgrm did not see it before. So this agent was closed: nothing would hold back its next calls.`;
    // The end of the run writes the reason down. Without a run nothing else would.
    if (busy) ctx.abort();
    else rest("error", broken);
    ctx.shutdown();
  });

  // It comes for every call, also for one that something else refused after it was allowed here.
  pi.on("tool_execution_end", async (event) => {
    handedOn.over(event.toolCallId);
    if (changing.delete(event.toolCallId) && !changing.size) lookAfter();
    if (!losing.delete(event.toolCallId)) return;
    for (const kept of folder.kept()) if (kept.call === event.toolCallId) folder.keep({ ...kept, refs: movedSince(kept) });
  });

  pi.registerTool({
    name: "report",
    label: "Report",
    description: "Hands your result to the commander and ends your work on this instruction. Call it exactly once, at the end.",
    parameters: (task.role === "debugger"
      ? { ...REPORT_PARAMETERS, properties: { ...REPORT_PARAMETERS.properties, outcome: VERDICT } }
      : REPORT_PARAMETERS) as any,
    async execute(_id, params) {
      // An answer to the user is no result of the task: it would wake the commander and hide the real report. While that report is
      // still owed, this may be it.
      if (by === "user" && !owed) {
        const text = "Not handed over: the user asked this, not the commander. Answer the user here, in plain text.";
        return { content: [{ type: "text", text }], details: undefined };
      }
      folder.note({ kind: "report", report: params as Report, at: Date.now() });
      reported = true;
      return { content: [{ type: "text", text: "Handed over." }], details: params, terminate: true };
    },
  });
}
