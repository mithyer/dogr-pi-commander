// What plain code looks at, and asks the user about, before an agent works or files change: so that the model cannot decide it.

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Named, askChoice } from "../ask.ts";
import { type AgentFacts, type Crew, type PlanMode, onlyReads } from "../crew.ts";
import { overlap, within } from "../guard.ts";
import { type Near, around } from "../neighbors.ts";
import { type VERBS, changeButtons } from "../unattended.ts";
import { ALL_ROUNDS, modelsSet, readSettings, troubleOf, WRITING } from "../roles.ts";
import type { SpaceScope } from "../scope.ts";
import { nameThreads } from "../threads.ts";
import { Uncommitted } from "../uncommitted.ts";
import { oneLine } from "../world.ts";
import { listed, sentence } from "./texts.ts";
import { type Ask, type Context, FAILURES, type Parts } from "./context.ts";
import type { Models } from "./models.ts";
import type { Messages } from "./messages.ts";

/** The message of a commit that the user chose in a question. Nobody read the changes, so it claims nothing about them. */
const SAVE_MESSAGE = "chore: save uncommitted changes";

/**
 * Makes the rules that hold a tool back, with what the user already agreed to.
 *
 * @param context - what the parts of the commander share
 * @param models - which models an agent gets
 * @param messages - what brings news and answers to the model
 * @returns the rules, each to be called by the tools it concerns
 */
export function keepRules(context: Context, models: Models, messages: Messages) {
  const { questions, file, settingsNow } = context;
  const { own, usable, agentOf, othersFor } = models;
  const { useUp, askBeside } = messages;

  /** For each agent whose pane the user typed into, up to when the user agreed that the commander goes on, see `typedAt` of the crew. */
  const goesOn = new Map<string, number>();
  /** The tasks of other commanders beside which the user let this one work, by `Neighbor.key`. Only in memory: a new one asks again. */
  const beside = new Set<string>();

  /** The ids of the tasks whose agent the user did not let the commander use when it last asked. */
  const kept = new Set<string>();

  /**
   * Finds the thread of the work that an agent is to look at again: the one in which it found problems whose repair only it may check, or
   * the one in which a change of the coder it was started for waits for a check. That check belongs there, also when the thread is parked
   * or over.
   *
   * @param crew - the agents
   * @param agent - the agent
   * @param named - the parameter `thread` of the call, if any
   * @returns the thread, when it is the one that was named or else the present one of the agent; nothing otherwise
   */
  // TEST:extension.test.ts[finder]
  const findingIn = (crew: Crew, { task, role, checks, thread }: AgentFacts, named: string | undefined): string | undefined => {
    const home = named ?? thread;
    const found = role === "debugger" && checks && home ? crew.finder(checks, home) : undefined;
    if (found?.agent.task === task && found.thread === home) return home;
    const author = role === "debugger" && home ? agentOf(crew, checks) : undefined;
    return author && author.thread === home && crew.undecided(author.task) ? home : undefined;
  };

  /**
   * Holds the repair of what a debugger found for that debugger, whatever the model decided.
   *
   * @param parts - the agents and the threads
   * @param ctx - the context of the call
   * @param id - the id of the task whose work is to be checked
   * @param thread - the thread of the check, if any
   * @param by - the reason for a new debugger, if one was given, or the agent that is to go on
   * @returns why nobody else may look and whom to ask; nothing when this one may
   */
  // TEST:extension.test.ts[finder]
  const onlyFinder = (parts: Parts, ctx: ExtensionContext, id: string, thread: string | undefined, by: { reason?: string } | AgentFacts): string | undefined => {
    const held = parts.crew.finders(id, thread, "task" in by ? by.task : undefined).flatMap((found) => heldBy(parts, ctx, id, thread, by, found) ?? []);
    // One that no reason clears comes first, or a new debugger would be promised in vain.
    return (held.find(({ firm }) => firm) ?? held[0])?.says;
  };

  /**
   * Tells whether one finding keeps a debugger from a check, see {@link onlyFinder}.
   *
   * @param parts - the agents and the threads
   * @param ctx - the context of the call
   * @param id - the id of the task whose work is to be checked
   * @param thread - the thread of the check, if any
   * @param by - the reason for a new debugger, if one was given, or the agent that is to go on
   * @param found - the finding
   * @returns what the commander is told, and in `firm` whether a reason changes nothing about it; nothing when the finding holds nobody back
   */
  // TEST:extension.test.ts[finder]
  const heldBy = (
    { crew, threads }: Parts, ctx: ExtensionContext, id: string, thread: string | undefined, by: { reason?: string } | AgentFacts, found: ReturnType<Crew["finders"]>[number],
  ): { says: string; firm: boolean } | undefined => {
    const other = "task" in by ? by : undefined;
    /** Whether the check has no thread and would pass what was found in one where the other agent is not. */
    const astray = thread === undefined && found.thread !== undefined && found.thread !== other?.thread;
    // One at work is only told something, and what a debugger changed itself has to be put right by it.
    const own =
      other &&
      (other.task === found.agent.task || other.state === "working" || (!astray && crew.unchecked(other.folder).some((change) => change.task === other.task)));
    if (own) return undefined;
    const { agent } = found;
    const { task, state } = agent;
    /** Says how other work gets done: the change of the author that waits in another thread, which may be over, and anything else. */
    const elsewhere = (who: AgentFacts, author?: AgentFacts, its?: string): string => {
      const waits = author?.thread && author.thread !== its && who.state !== "working" && crew.undecided(id) ? author.thread : undefined;
      const call = who.state === "gone" ? "agent_reopen" : "agent_send";
      const change = waits ? ` The change of ${id} in ${waits} is checked by ${who.task}: ${call} with thread "${waits}".` : "";
      // A new check goes to the thread of the work by itself, as soon as any goal is open.
      const more = !threads.open.length ? " For other work open a new goal first (goal_status)." : other ? " For other work name its goal in thread." : "";
      return `${change}${more}`;
    };
    /** Whether a model is left that it could be opened with. */
    const runs = () => {
      const others = othersFor(crew, ctx, agent, true);
      return (others && "models" in others) || crew.modelsOf(task).models.some((choice) => usable(ctx, choice));
    };
    const cannot =
      found.cannot ??
      (kept.has(task) ? `The user did not let you use ${task}.` : state === "gone" && !runs() ? `pi has no login any more for the models of ${task}.` : undefined);
    const rule = `${task} found problems in the work of ${id}, and only the one who found them looks at the repair.`;
    if (cannot) return "task" in by || by.reason?.trim() ? undefined : { says: `${rule} ${cannot} So a new one may do it: call agent_start again and say in fresh why.`, firm: false };
    // Without it the instruction would go to the open one.
    const where = found.thread && !threads.isOnly(found.thread) ? ` and thread "${found.thread}"` : "";
    const way = state === "gone" ? `Open ${task} again with agent_reopen${where}` : state === "working" ? `${task} is working: wait for its report, or tell it with agent_send` : `Ask ${task} with agent_send${where}`;
    const author = agentOf(crew, id);
    const skip = author?.role === "coder" ? " When the repair is small, leave the second check out (review_skip)." : "";
    const none = astray ? ` Without a thread this would count as that check.${elsewhere(other ?? agent, author, found.thread)}` : "";
    return { says: `${rule} ${way}.${skip}${none}${other ? "" : ` A reason in fresh changes nothing as long as ${task} can do it.`}`, firm: true };
  };

  /**
   * Asks the user before the commander acts on an agent whose pane the user typed into: the user wins. A yes holds until the user types
   * there again: an agent asks the commander dozens of times, and one remark in its pane must not bring a question for each of them.
   *
   * @param crew - the agents
   * @param agent - the agent
   * @param ctx - the context of the tool call
   * @returns whether it may act
   */
  // TEST:extension.test.ts[user first, typed once]
  const mayTouch = async (crew: Crew, agent: AgentFacts, ask: Ask): Promise<boolean> => {
    if (!agent.userTyped || agent.state === "gone") return true;
    // Looked at before the question: what the user types while it is open is newer than the yes.
    const typed = crew.typedAt(agent.task);
    if (goesOn.get(agent.task) === typed) return true;
    const text = `You typed into ${agent.task} (${agent.title}). May the commander go on with it? A yes holds until you type there again.`;
    if (!(await ask("typed", text))) return false;
    goesOn.set(agent.task, typed);
    return true;
  };

  /**
   * Asks the user before the work goes on after too many failures. Plain code asks, so that the model cannot go round in circles. An answer
   * that comes after the call lets the work go on as if the user had said so when the question came up: failures since then count again.
   *
   * @param parts - the agents and the threads
   * @param ctx - the context of the call
   * @param purpose - what the question is for, as the user reads it
   * @param again - the call for the model, such as "agent_send for c1"
   * @param thread - the thread of the instruction, if any
   * @param about - the task whose work goes on; without it nobody knows whether it is the one that failed, so any work counts
   * @returns undefined when the user wants to stop, else what to call once the work really went on: only then does a yes count as
   *   the user's last word on the failures, so that a start that fails is asked about again
   * @throws StillOpen when there is no answer yet
   */
  // TEST:extension.test.ts[failures, a yes counts, failures later]
  const mayGoOn = async (parts: Parts, ctx: ExtensionContext, purpose: string, again: string, thread: string | undefined, about?: string): Promise<(() => void) | undefined> => {
    const { crew, threads } = parts;
    const { rounds } = readSettings(file).limits;
    /** Counts the failures since a time, and tells whether these are too many. */
    const since = (time: number) => {
      const found = crew.failedRounds(time, about, [...threads.open, ...threads.parked].map(({ id }) => id));
      return { ...found, many: found.work >= rounds || found.all >= rounds * ALL_ROUNDS };
    };
    const { work, task, all, many } = since(context.userSpoke);
    if (!many) {
      // Whatever was asked about this is settled.
      for (const which of ["", about ?? ""]) useUp(`${FAILURES}${which}`);
      return () => {};
    }
    const call = `${FAILURES}${work < rounds ? "" : task}`;
    const agreed = questions.agreedTo(call);
    if (agreed !== undefined) {
      // It is for this call, whatever comes of it, as a yes that comes at once.
      useUp(call);
      if (agreed >= context.userSpoke && !since(agreed).many) return () => void (context.userSpoke = Math.max(context.userSpoke, agreed));
      // The user has written since, or there were as many again. That yes was about others.
    }
    const failed = work < rounds ? `${all} results about different work are failures` : `${work} results in a row about the work of ${task} are failures`;
    const goal = `let the agents go on although ${failed}`;
    if (!(await askBeside(parts, ctx, "failures", `${purpose}\n\n${failed}. Let the agents go on?`, { call, again, step: "failures", goal, facts: failed, ...(thread ? { thread, bound: work >= rounds } : {}) }))) return undefined;
    // This call goes on with it at once. When it fails, the user is asked again.
    useUp(call);
    const at = Date.now();
    return () => void (context.userSpoke = Math.max(context.userSpoke, at));
  };

  /**
   * Holds a coder back in a folder where a debugger's changes wait for their check. The next step is clear then, another debugger, so
   * the user is asked only when none can judge the changes: no model is there for it, or what was changed is not known.
   *
   * @returns undefined when the coder may go on, else what the model is told
   */
  // TEST:extension.test.ts[unchecked changes]
  const unchecked = async (crew: Crew, folder: string, ctx: ExtensionContext, ask: Ask): Promise<string | undefined> => {
    const changes = crew.unchecked(folder);
    if (!changes.length) return undefined;
    const judged = changes.find((change) => change.after);
    const settings = settingsNow();
    const set = modelsSet(settings, "debugger", true);
    const able = !troubleOf(settings, "debugger") && (set.length ? set : own(ctx)).some((choice) => usable(ctx, choice));
    if (judged && able) {
      return (
        `no debugger has checked what ${judged.task} changed. Start one first: agent_start, role debugger, checks ${judged.task}. Only when ` +
        `the user said that this needs no check: review_skip for ${judged.task}.`
      );
    }
    const by = [...new Set(changes.map((change) => change.task))];
    const files = [...new Set(changes.flatMap((change) => change.files))];
    const unknown = changes.some((change) => !change.after) ? " What one of its runs changed is not known." : "";
    const listed = files.length ? ` Files: ${files.map((file) => JSON.stringify(file)).join(", ")}.` : "";
    const question = `No other debugger has checked what ${by.join(", ")} changed.${listed}${unknown} Let a coder go on anyway?`;
    if (await ask("unchecked", question)) {
      crew.accept(changes);
      return undefined;
    }
    return `no debugger has checked what ${by.join(", ")} changed, and the user does not want a coder to go on. Ask how to go on.`;
  };

  /** Finds the agents of other commanders that may change the checkout of a folder. A planner changes nothing. */
  const writersThere = async (scope: SpaceScope, folder: string): Promise<Near[]> =>
    (await around(process.env, scope, folder)).filter((other) => other.here && !onlyReads(other.agent));

  /**
   * Asks the user before an agent changes files in a checkout in which another commander has agents. Plain code asks, so that the
   * model cannot decide it. A yes holds for those agents; a further one is asked about again.
   *
   * @returns whether it may
   */
  // TEST:extension.test.ts[other spaces]
  const mayShare = async (scope: SpaceScope, folder: string, ask: Ask): Promise<boolean> => {
    const others = (await writersThere(scope, folder)).filter((other) => !beside.has(other.key));
    if (!others.length) return true;
    const who = others.map(
      ({ agent, space }) =>
        `${agent.role} ${agent.task} ("${oneLine(agent.title)}") of ${space ? `the space "${oneLine(space)}"` : "another space"}` +
        (agent.folder === folder ? "" : `, in ${oneLine(agent.folder)}`),
    );
    const where = others.every(({ agent }) => agent.folder === folder) ? folder : `or around ${folder}`;
    const question =
      `Another commander has agents in ${where}: ${who.join(", ")}. Changes of both would mix, and a commit of one could take files of ` +
      "the other along. A worktree avoids this. Let an agent of this commander work there anyway?";
    if (!(await ask("shared", question))) return false;
    for (const other of others) beside.add(other.key);
    return true;
  };

  /**
   * Makes the look for commanders that began to change a folder after the user was asked about it. The crew calls it once its own claim is
   * written, so of two commanders that start at the same moment at most one goes on.
   *
   * @returns the look, which says who is there, or nothing when nobody new is
   */
  // TEST:locks.test.ts[folder]
  const othersIn = (scope: SpaceScope, folder: string) => async (): Promise<string | undefined> => {
    const other = (await writersThere(scope, folder)).find(({ key }) => !beside.has(key));
    if (!other) return undefined;
    const space = other.space ? `the space ${JSON.stringify(oneLine(other.space))}` : "another space";
    return `${other.agent.role} ${other.agent.task} of ${space} began in ${other.agent.folder} at this moment. Call this again: the user is asked then.`;
  };

  /** Tells whether the task that an agent checks belongs to a thread. A debugger that goes on for another thread checks nothing there. */
  const checksFor = (crew: Crew, id: string, checks: string | undefined): boolean => checks !== undefined && agentOf(crew, checks)?.thread === id;

  /**
   * Tells whether an agent needs neither a place nor its turn for a thread: a planner, a debugger with a plan of that thread, and one that
   * judges what such a debugger changed. A plan can be checked where another thread has its place by then, and its check must not wait for it.
   */
  // TEST:extension.test.ts[threads: checking a plan, plan check]
  const needsNoPlace = (crew: Crew, id: string, { role, checks, planCheck }: Pick<AgentFacts, "role" | "checks" | "planCheck">): boolean =>
    role === "planner" || ((planCheck === true || agentOf(crew, checks)?.planCheck === true) && checksFor(crew, id, checks));

  /** Says why no further thread may write now, or nothing when one may. */
  const tooMany = (crew: Crew, id: string): string | undefined => {
    const writing = crew.writing();
    const most = settingsNow().writing ?? WRITING;
    if (writing.includes(id) || writing.length < most) return undefined;
    return `${writing.length} threads have a coder or debugger at work (${writing.join(", ")}), and ${most} may at once`;
  };

  /**
   * Decides how a debugger that checks a plan may work with its next instruction. It gets the folder for one run when nobody else needs
   * it. Otherwise it only reads instead of waiting, so no thread can wait for another one because of a plan.
   *
   * @param parts - the space with its agents and threads
   * @param id - the thread of the instruction, if any
   * @param agent - the folder, and for an agent that is there already its task and whether it works
   * @param home - the folder of the commander
   * @returns that it has the folder, or why it only reads
   */
  // TEST:extension.test.ts[plan check]
  const planMode = async ({ scope, crew, threads }: Parts, id: string | undefined, agent: Pick<AgentFacts, "folder"> & Partial<AgentFacts>, home: string): Promise<PlanMode> => {
    // What is said to an agent at work becomes part of its run, which goes on as it began.
    if (agent.state === "working") return agent.holds ? { holds: true } : { because: "its present run only reads" };
    const { folder } = agent;
    try {
      crew.oneWriter(folder, agent.task);
    } catch (error) {
      return { because: (error as Error).message.replace(/ Wait for .*$/s, "").replace(/\.$/, "") };
    }
    const holder = threads.holderOf(folder, id);
    if (holder) return { because: `the folder is the place of thread ${nameThreads([holder])}` };
    const full = id && tooMany(crew, id);
    if (full) return { because: full };
    // With one goal the user is asked about others who work there, as for any debugger.
    if (threads.open.length < 2) return { holds: true };
    const others = (await writersThere(scope, folder)).length + (await usersAt(scope, folder, home));
    return others ? { because: `${others} agent(s) of the user or of another commander work in the folder` } : { holds: true };
  };

  /** Tells the commander when the check of a plan only reads. */
  const modeLine = (plan: PlanMode | undefined): string[] =>
    plan && "because" in plan ? [`It only reads this time and cannot run tests or builds there: ${sentence(plan.because)} When the plan needs them, let it check again once the folder is free.`] : [];

  /**
   * Makes sure that a thread may have an agent change files in a folder: in its turn, in a place of its own, on a branch that is not
   * meant for another one, and beside not too many others. Without a thread, or for an agent that only reads, there is nothing to look at.
   *
   * @param parts - the space with its agents and threads
   * @param id - the thread of the instruction, if any
   * @param agent - the role, the folder, the task whose work it checks, if any, and whether that is a plan
   * @throws Error with what to do instead
   */
  // TEST:extension.test.ts[threads: order, threads: a second goal, threads: no more than three, threads: a branch]
  const mayWrite = async ({ scope, crew, threads }: Parts, id: string | undefined, agent: Pick<AgentFacts, "role" | "folder" | "checks" | "planCheck">): Promise<void> => {
    const { role, folder, checks, planCheck } = agent;
    if (!id) return;
    const free = needsNoPlace(crew, id, agent);
    if (free && (role === "planner" || planCheck)) return;
    if (!free) threads.mayWrite(id, folder, role === "coder" || !checksFor(crew, id, checks));
    const full = tooMany(crew, id);
    if (full) {
      throw new Error(
        `${full}. Wait until one of them rests. ` +
          'Only the user changes this number: "threads": {"writing": ...} in the settings file.',
      );
    }
    if (role !== "coder") return;
    const branch = (await scope.folderFacts(folder))?.branch;
    const data = branch === undefined ? undefined : (await scope.repository(folder))?.data;
    const owner = data === undefined ? undefined : threads.madeFor(id, data, branch!);
    if (!owner) return;
    throw new Error(
      `The branch ${branch} in ${folder} was made for ${nameThreads([owner])}, which is ${owner.state}. Switch the branch first (branch_switch or branch_add). ` +
        `When this is the same work, go on with ${owner.id} instead, or end it with goal_status.`,
    );
  };

  /** Remembers where a thread writes, once an agent has its instruction. Who checks a plan has a folder for one run at most, never as a place. */
  // TEST:extension.test.ts[threads: a second goal, threads: a branch]
  const claimPlace = async ({ scope, crew, threads }: Parts, id: string | undefined, agent: AgentFacts): Promise<void> => {
    if (!id || agent.planCheck || needsNoPlace(crew, id, agent)) return;
    const { folder } = agent;
    const branch = (await scope.folderFacts(folder))?.branch;
    threads.claim(id, { folder, ...(branch ? { branch } : {}) }, (await scope.repository(folder))?.data);
  };

  /** The uncommitted changes the user agreed to leave. */
  const uncommitted = new Uncommitted();

  /**
   * Has the user decide about changes that are not committed, before an agent writes in the folder or its branch is switched. The same
   * changes are asked about once, and those an agent of this commander made not at all.
   *
   * @param parts - the space with its agents
   * @param folder - the folder
   * @param ctx - the context of the call
   * @param about - what the question is for
   * @param verb - what happens next. An agent that is only sent on is held up by what was made for other threads, not by what the user changed
   * @param thread - the thread of the agent that writes there next, if any: what was made for another thread is asked about
   * @returns undefined when it may go on, else why not, for the model
   */
  // TEST:extension.test.ts[uncommitted, threads: uncommitted, threads: an agent, threads: a correction]
  const settle = async ({ scope, crew }: Parts, folder: string, ctx: ExtensionContext, about: string, verb: (typeof VERBS)[number], thread?: string): Promise<string | undefined> => {
    const find = () => uncommitted[verb === "send it" ? "openOfOthers" : "open"](folder, crew.works(folder), thread);
    for (;;) {
      const open = find();
      if (!open) return undefined;
      const { files, inside } = open;
      const branch = (await scope.folderFacts(folder))?.branch;
      const { commit, leave, stop } = changeButtons(verb);
      // Without a branch a commit would soon be hard to find.
      const offers = files.length > 0 && branch !== undefined;
      const text = [
        ...[about, ""],
        ...(files.length ? [`These files in ${folder} have changes that are not committed:`, ...listed(files)] : []),
        ...(inside.length ? [`Changes inside of submodules, which a commit here cannot take: ${inside.map(oneLine).join(", ")}`] : []),
        ...(files.length || inside.length ? [] : [`Git cannot tell what is not committed in ${folder}.`]),
        "",
        ...(offers ? [`"${commit}" makes one commit of all these files on ${branch}: "${SAVE_MESSAGE}".`] : []),
        `"${leave}" keeps them as they are; a later commit of an agent could take them along. You are not asked about the same changes again.`,
      ].join("\n");
      // The harmless button is last.
      const answer = await askChoice(ctx, "uncommitted", text, [...(offers ? [commit] : []), leave, stop]);
      if (answer === leave) {
        uncommitted.agree(folder, open);
        return undefined;
      }
      if (answer !== commit) return "the user does not want that with the changes that are not committed. Ask how to go on.";
      // Only what the user saw is committed.
      if (find()?.tree !== open.tree) {
        ctx.ui.notify("The files changed meanwhile, so nothing was committed. Please look again.", "warning");
        continue;
      }
      try {
        await scope.commitFiles(folder, files, SAVE_MESSAGE);
      } catch (error) {
        ctx.ui.notify(`Not committed: ${(error as Error).message}`, "error");
        return "the user wanted the uncommitted changes committed first, and git refused. The user sees why. Ask how to go on.";
      }
      ctx.ui.notify(`Committed ${files.length} file(s) on ${branch}: ${SAVE_MESSAGE}`, "info");
      // A yes to go on covers the submodules that were named beside the files.
      uncommitted.agree(folder, open);
      return undefined;
    }
  };

  /**
   * Makes sure that an agent may go to another thread with its next instruction.
   *
   * @param parts - the agents and the threads
   * @param id - the id of its task
   * @param to - the thread of the instruction, if any
   * @param named - the parameter `thread` of the call. Without it an agent leaves its thread for none only when no thread is open, and
   *   then there is nothing to keep apart but a check that waits
   * @throws Error while it works, while a change or a question of it waits in a thread that is not over, and when an instruction without
   *   a thread would count as a check of work that waits for one
   */
  // TEST:extension.test.ts[threads: another thread, threads: what waits]
  const mayGoTo = ({ crew, threads }: Parts, id: string, to: string | undefined, named: string | undefined): void => {
    const { agent, undecided, unchecked, report, earlier } = crew.report(id);
    const from = agent.thread;
    // Without a thread an instruction to a debugger counts as a check of the work it was started for, wherever the debugger itself is now.
    const author = to === undefined ? agentOf(crew, agent.checks) : undefined;
    const its = threads.find(author?.thread);
    if (author && its && !its.ended && crew.undecided(author.task)) {
      throw new Error(`A change of ${author.task} still waits for a check, and this would count as one. Name its thread, "${its.id}", or take another agent.`);
    }
    if (to === undefined && named === undefined) return;
    if (!from || from === to) return;
    // The instruction would become part of the run it is in.
    if (agent.state === "working") throw new Error(`${id} is working for ${from}. Wait for its report before you give it work of another thread, or take another agent.`);
    const old = threads.find(from);
    if (!old || old.ended) return;
    // Its next report takes the place of this one, and nobody would know that something was asked.
    // One that is gone has no outcome any more, but its question is still there unless the user went on in its pane.
    const asked = agent.outcome === "question" || (agent.state === "gone" && report?.outcome === "question" && !earlier && !agent.userTyped);
    if (asked) throw new Error(`${id} asked something for ${from}. Answer it there first, or take another agent.`);
    if (!(undecided || unchecked)) return;
    const next = undecided ? `have it checked, or say with review_skip why not` : `start a debugger with checks ${id}`;
    throw new Error(`A change of ${id} for ${from} still waits: ${next}. Then it can work for another thread. Or take another agent.`);
  };

  /**
   * Finds the user's own agents that are working in the checkout a folder belongs to, those in other spaces included. For a submodule
   * those in the project around it count as well, but none that was started further up, for example in the home folder of the user.
   *
   * @param scope - the space
   * @param folder - the folder
   * @param home - the folder of the commander
   * @returns an entry for each: its terminal, or its folder when it is in another space, of which nothing else is told
   */
  // TEST:extension.test.ts[branch, somebody else works, submodule]
  const usersIn = async (scope: SpaceScope, folder: string, home: string): Promise<string[]> => {
    const { panes } = await scope.status();
    // A change of files concerns the whole checkout, not only the folder that was named.
    const top = (await scope.repository(folder))?.top ?? folder;
    const here = panes.filter((pane) => pane.owner === "user" && pane.state === "working").map(({ terminal, folder }) => ({ name: terminal, folder }));
    const elsewhere = (await scope.elsewhere()).map((folder) => ({ name: folder, folder }));
    return [...here, ...elsewhere].filter((each) => within(each.folder, top) || (within(each.folder, home) && overlap(each.folder, top))).map(({ name }) => name);
  };

  /** Counts what {@link usersIn} finds. */
  const usersAt = async (scope: SpaceScope, folder: string, home: string): Promise<number> => (await usersIn(scope, folder, home)).length;

  /**
   * Tells whether a task in a folder could go into a worktree instead.
   *
   * @param scope - the space
   * @param folder - the folder
   * @returns false without git, and with submodules, which a worktree starts without
   */
  // TEST:extension.test.ts[somebody else works]
  const couldMove = async (scope: SpaceScope, folder: string): Promise<boolean> => {
    const top = (await scope.repository(folder))?.top;
    return top !== undefined && !existsSync(join(top, ".gitmodules"));
  };

  /**
   * Finds who works in a folder whose files are about to change, other than the agents of this commander.
   *
   * @param parts - the space with its agents
   * @param folder - the folder
   * @param home - the folder of the commander
   * @returns `who` with an entry for each of them, in a fixed order, and `reasons` with what the user has to read about them before they agree
   * @throws Error while an agent of this commander changes the folder
   */
  // TEST:extension.test.ts[branch], land.test.ts[one question, while the question stands, later]
  const inTheWay = async ({ scope, crew }: Parts, folder: string, home: string): Promise<{ who: string[]; reasons: string[] }> => {
    crew.oneWriter(folder);
    const working = await usersIn(scope, folder, home);
    // Asked each time: a yes to share the folder is no yes to another branch.
    const others = (await writersThere(scope, folder)).map(({ key }) => key);
    // Asked by plain code: the files change under the hands of whoever works there.
    const reasons = [
      ...(others.length ? [`${others.length} agent(s) of another commander work there; the files change for them too.`] : []),
      ...(working.length ? [`${working.length} agent(s) of yours are working there.`] : []),
    ];
    return { who: [...others, ...working].sort(), reasons };
  };

  /**
   * Makes sure that the files of a folder may change under whoever works there: refused while an agent of this commander does, and the
   * user is asked when somebody else does.
   *
   * @param parts - the space with its agents
   * @param folder - the folder
   * @param home - the folder of the commander
   * @param ask - asks the user
   * @param kind - the kind of the question
   * @param step - what happens after a yes, such as "Switch x to y"
   * @returns whether it may
   * @throws Error while an agent of this commander changes the folder
   */
  // TEST:extension.test.ts[branch]
  const mayMove = async (parts: Parts, folder: string, home: string, ask: Ask, kind: Named, step: string): Promise<boolean> => {
    const { reasons } = await inTheWay(parts, folder, home);
    return reasons.length === 0 || ask(kind, `${reasons.join(" ")} ${step} anyway?`);
  };

  return {
    beside, kept, findingIn, onlyFinder, mayTouch, mayGoOn, unchecked, writersThere, mayShare, othersIn, planMode, modeLine, mayWrite,
    claimPlace, settle, mayGoTo, usersAt, couldMove, inTheWay, mayMove,
  };
}

/** What has to be right before an agent works or files change, see {@link keepRules}. */
export type Rules = ReturnType<typeof keepRules>;
