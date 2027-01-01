// The tools with which the commander directs its agents: start, send, open again, answer, stop and look at the screen, and leave out a check.

import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type AgentFacts, type Crew, checksPlan, onlyReads } from "../crew.ts";
import { BRING_BACK } from "../launch.ts";
import { ownLocks } from "../locks.ts";
import { purpose } from "../purpose.ts";
import { type Choice, ROLES, type Role, isModelName, modelsSet, troubleOf } from "../roles.ts";
import { tasksPlace } from "../tasks.ts";
import { oneLine } from "../world.ts";
import type { Worktree } from "../worktrees.ts";
import { elsewhereText, experience, NOTE, REUSE } from "./texts.ts";
import type { Context } from "./context.ts";
import type { Models } from "./models.ts";
import type { Messages } from "./messages.ts";
import type { Locking } from "./locks.ts";
import type { Tooling } from "./tooling.ts";
import type { Rules } from "./rules.ts";

/**
 * Looks, before a debugger gets an instruction, at what its check would cover of the work for other threads than that of the check.
 *
 * @param crew - the agents
 * @param author - the agent whose work it checks, if there is one and its files are still there
 * @param thread - the thread of the instruction; without one all threads count as others
 * @returns what tells, once the debugger with this id has the instruction, which work that was; nothing when the check covers none
 */
// TEST:extension.test.ts[threads: a check or a skip]
function covering(crew: Crew, author: AgentFacts | undefined, thread: string | undefined): (id: string) => string[] {
  const elsewhere = author && crew.undecided(author.task, { thread })?.elsewhere;
  return (id) =>
    elsewhere && !crew.undecided(author.task)
      ? [`It also covers the work of ${author.task} for ${elsewhereText(elsewhere)}. Send ${id} what your instruction did not name.`]
      : [];
}

/**
 * Registers the tool that starts an agent. The model gets the tools in the order in which they are registered, so those of
 * {@link agentTools} come later.
 *
 * @param context - what the parts of the commander share
 * @param models - which models an agent gets
 * @param messages - what brings news and answers to the model
 * @param locking - what handles the locks
 * @param tooling - what the tools are made of
 * @param rules - what has to be right before an agent works or files change
 */
export function startTool(context: Context, models: Models, messages: Messages, locking: Locking, tooling: Tooling, rules: Rules): void {
  const { reminders, settingsNow } = context;
  const { own, usable, inOrder } = models;
  const { asking } = messages;
  const { lockLine, lockNames, orWait, gotLocks, locks, newLock } = locking;
  const { tool, placeOf, namedThread, thread, card } = tooling;
  const {
    beside, findingIn, onlyFinder, mayGoOn, unchecked, writersThere, mayShare, othersIn, planMode, modeLine, mayWrite, claimPlace, settle, usersAt,
    couldMove,
  } = rules;

  tool(
    "agent_start",
    "Starts an agent in a new tab, in your folder, in a submodule of it or in a worktree, and gives it its first instruction. It works on its own afterwards; " +
      "you are woken when it needs you. A planner writes a plan and changes nothing else, a coder makes the change, a debugger checks " +
      "the work of another agent or looks for a cause. Only one coder or debugger can work in a folder at a time; a submodule and the " +
      "folder around it count as one, two submodules do not.",
    {
      ...card,
      role: { type: "string", enum: [...ROLES] },
      title: { type: "string", description: "A short name for the task, for the tab" },
      instruction: {
        type: "string",
        description:
          "Everything the agent needs: the goal, the limits, how to check the result, and the path of the plan if there is one. It knows " +
          "nothing of your talk with the user or of the other agents.",
      },
      checks: {
        type: "string",
        description:
          "For a debugger: the id of the task whose work it checks: a coder, a planner whose plan it checks, or a debugger that changed " +
          "files. Leave it out when it only looks for the cause of a failure. The repair of what a debugger found is not for a new one: " +
          "only the debugger that found it looks again (agent_send, agent_reopen). It works in the same folder and gets another model if there is one",
      },
      worktree: { type: "string", description: "The branch of a worktree you made with worktree_add. Left out, the agent works in your folder" },
      submodule: {
        type: "string",
        description:
          "The path of a submodule in your folder, as space_status names it, when the task changes only that repository. The agent gets its " +
          "rules, may read the project around it and changes nothing there. Not for a task that changes both",
      },
      here: {
        type: "string",
        description:
          "Only after a start was refused because somebody else works in your folder: why the task cannot go into a worktree, for the " +
          "user, who is asked then. For example, it needs changes that are not committed",
      },
      model: { type: "string", description: "provider/id. Only when the user named a model for this; otherwise the settings of the user count" },
      fresh: {
        type: "string",
        description:
          "Only after a start was refused because you have earlier agents of this role in that folder: why this work needs a new one. For " +
          "example, it has nothing to do with what they know, their cache is gone and only part of it is related, or both have to work at the same time. For the repair of what a debugger found it " +
          "counts only when that debugger cannot look again at all: say why",
      },
      thread,
      locks,
      newLock,
    },
    async (parts, params, ctx) => {
      const { scope, crew } = parts;
      const { title, instruction, checks } = params;
      const role: Role = params.role;
      const settings = settingsNow();
      const { limits } = settings;
      // What cannot happen is refused first; only then is the user asked anything.
      if (params.model !== undefined && !isModelName(params.model)) throw new Error("This model name is not usable. It looks like provider/id.");
      const trouble = params.model === undefined ? troubleOf(settings, role) : undefined;
      if (trouble) return `Not started: ${trouble} That is done with /setting in this window; tell the user.`;
      const checked = checks ? crew.report(checks).agent : undefined;
      const set = modelsSet(settings, role, checked?.role === "debugger");
      const known = set.length ? set : own(ctx);
      const wanted: Choice[] = params.model ? [{ model: params.model }] : known;
      const models = inOrder(crew, wanted, checks).filter((choice) => usable(ctx, choice));
      if (models.length === 0) {
        throw new Error(`pi knows none of these models or has no login for them: ${wanted.map(({ model }) => model).join(", ") || "none set"}. Tell the user, who changes them with /setting in this window.`);
      }
      const meant = parts.threads.which({ named: namedThread(params.thread), role, ...(checked ? { checked } : {}) });
      const bound = role === "debugger" && checked ? onlyFinder(parts, ctx, checked.task, meant, { reason: params.fresh }) : undefined;
      if (bound) return `Not started: ${bound}`;
      const { folder, tree, around: project } = await placeOf(parts, params, ctx.cwd);
      const planCheck = checksPlan(role, checked);
      await mayWrite(parts, meant, { role, folder, checks, ...(planCheck ? { planCheck } : {}) });
      const plan = planCheck && (await planMode(parts, meant, { folder }, ctx.cwd));
      /** Whether it can change files, so that it matters who else is there. */
      const writes = !onlyReads({ role, ...(planCheck ? { planCheck } : {}), ...(plan && "holds" in plan ? plan : {}) });
      crew.room(role, folder, limits, checks, !writes);
      const needed = await lockNames(parts, params, ctx.cwd, folder);
      await orWait(parts, meant, needed, () => crew.unlocked(needed, undefined, meant));
      // Said by plain code, because the model forgets who is there. Who judges a debugger's changes is always somebody new.
      const free = checked?.role === "debugger" || params.fresh?.trim() ? [] : crew.free(role, folder, limits, checks);
      if (free.length) {
        const home = checked?.thread;
        const known = free.map((agent) => {
          const closed = agent.state === "gone" ? { closed: true } : {};
          // Only where naming it works: in one that is not open there has to be something left for this debugger.
          const named = home && !parts.threads.isOnly(home) && (parts.threads.open.some(({ id }) => id === home) || findingIn(crew, agent, home));
          const where = named ? { thread: home } : {};
          return JSON.stringify({ task: agent.task, goal: oneLine(agent.title), ...closed, ...where, ...experience(crew.experienced(agent)) });
        });
        return [`Not started: ${free.length} earlier ${role}(s) of yours know ${folder}, as data:`, ...known, REUSE].join("\n");
      }
      // Usual after `git submodule update`. A commit on no branch is lost with the next update.
      if (role === "coder" && project && (await scope.folderFacts(folder))?.branch === undefined) {
        return (
          `Not started: no branch is checked out in the submodule ${folder}, so its commits would soon be hard to find. Use branch_switch or ` +
          "branch_add with submodule first."
        );
      }
      const about = purpose(`start a ${role}: ${title}`, params.plan, params.saw);
      const ask = asking(ctx, about);
      const working = writes ? await usersAt(scope, folder, ctx.cwd) : 0;
      const near = !writes ? [] : (await writersThere(scope, folder)).filter((other) => !beside.has(other.key));
      // A worktree is made for this, so nobody is asked. A check has to stay where the work is. A submodule as well unless the commander
      // chose otherwise, because the project around it uses the files in that place.
      if ((working || near.length) && !tree && !project && !checks && !params.here?.trim() && (await couldMove(scope, folder))) {
        const who = [...(working ? [`${working} agent(s) of the user`] : []), ...(near.length ? [`${near.length} agent(s) of another commander`] : [])];
        return (
          `Not started: ${who.join(" and ")} work in ${folder}. Use a worktree: worktree_add, then agent_start with worktree. It does not have ` +
          "changes that are not committed. When the task cannot go there, call agent_start again with the parameter here."
        );
      }

      // Asked by plain code, so that the model cannot decide any of this for the user.
      const wentOn = await mayGoOn(parts, ctx, about, "agent_start", meant, checks);
      if (!wentOn) return "Not started: the user wants to stop after these failures. Ask how to go on.";
      if (params.model && !known.some(({ model }) => model === params.model)) {
        const go = await ask("model", `${params.model} is not among your models for a ${role}. Use it for this task?`);
        if (!go) return "Not started: the user does not want this model. Leave out the parameter model, or ask which one.";
      }
      const refused = role === "coder" ? await unchecked(crew, folder, ctx, ask) : undefined;
      if (refused) return `Not started: ${refused}`;
      // A coder and a debugger change files, so both ask.
      if (writes) {
        if (working) {
          const reason = params.here?.trim() ? ` The commander says why it does not use a worktree: ${oneLine(params.here)}` : "";
          const place = project ? `${folder} or in the project around it` : folder;
          const go = await ask("busy", `${working} agent(s) of yours are working in ${place}.${reason} Start a ${role} there anyway?`);
          if (!go) return `Not started: the user does not want a ${role} there now. Ask how to go on, or use a worktree.`;
        }
        const held = await settle(parts, folder, ctx, about, "start", meant);
        if (held) return `Not started: ${held}`;
      }
      // Asked last, so that little time passes between the look at the other commanders and the start.
      if (writes && !(await mayShare(scope, folder, ask))) {
        return (
          `Not started: the user does not want a ${role} beside the agents of another commander. Use a worktree (worktree_add, then ` +
          "agent_start with worktree), or ask how to go on."
        );
      }
      // Read this late, because the user may just have had something committed.
      const git = await scope.folderFacts(folder);
      const covered = covering(crew, checked, meant);
      const agent = await orWait(parts, meant, needed, () =>
        crew.start({
          ...{ role, title, instruction, folder, models, limits, gist: params.gist },
          ...(params.model ? {} : { set }),
          ...(tree ? { space: tree.space } : {}),
          ...(project ? { around: project } : {}),
          ...(checks ? { checks } : {}),
          ...(git ? { git } : {}),
          ...(meant ? { thread: meant } : {}),
          ...(plan ? { plan } : {}),
          locks: needed,
          others: othersIn(scope, folder),
        }),
      );
      gotLocks(parts, meant, needed);
      await claimPlace(parts, meant, agent);
      wentOn();
      reminders.moved();
      const where = git ? `on branch ${git.branch ?? "(none)"}` : "in a folder without git, so there will be no commit";
      const skipped = wanted.filter((choice) => !models.includes(choice)).map(({ model }) => model);
      return [
        `Started ${role} ${agent.task} in terminal ${agent.terminal} with ${agent.model}, in ${tree ? "the worktree " : project ? "the submodule " : ""}${folder}, ${where}.`,
        ...(agent.closed ? [`${agent.closed} was closed for it, because the limit of agents was reached. agent_reopen brings it back.`] : []),
        ...(agent.plan ? [`Its plan file: ${agent.plan}`] : []),
        ...lockLine(needed),
        ...modeLine(plan),
        ...covered(agent.task),
        ...(skipped.length ? [`Left out, because pi does not know them or has no login: ${skipped.join(", ")}. Tell the user.`] : []),
        ...(checked?.model === agent.model ? ["It uses the same model as the author, because no other one is set. Tell the user."] : []),
        "End your turn now; you are woken when it needs you.",
      ].join("\n");
    },
    ["checks", "worktree", "submodule", "here", "model", "fresh", "thread", "locks", "newLock"],
  );
}

/**
 * Registers the tools for agents that are already there, and the command with which the user brings a closed one back.
 *
 * @param context - what the parts of the commander share
 * @param models - which models an agent gets
 * @param messages - what brings news and answers to the model
 * @param locking - what handles the locks
 * @param tooling - what the tools are made of
 * @param rules - what has to be right before an agent works or files change
 */
export function agentTools(context: Context, models: Models, messages: Messages, locking: Locking, tooling: Tooling, rules: Rules): void {
  const { pi, read, reminders, settingsNow } = context;
  const { usable, agentOf, othersFor } = models;
  const { asking } = messages;
  const { lockLine, lostLine, lockNames, lookerFor, orWait, gotLocks, locks, newLock } = locking;
  const { parts, tool, placeOf, namedThread, thread, task, card, why } = tooling;
  const {
    kept, findingIn, onlyFinder, mayTouch, mayGoOn, unchecked, mayShare, othersIn, planMode, modeLine, mayWrite, claimPlace, settle, mayGoTo,
    usersAt,
  } = rules;

  /** Finds the models with which a closed agent can be opened now, with what the user set for them if that changed; nothing when there is none. */
  const modelsNow = (crew: Crew, ctx: ExtensionContext, agent: AgentFacts): { models: Choice[]; set?: Choice[] } | undefined => {
    const others = othersFor(crew, ctx, agent, true);
    if (others && "models" in others) return others;
    const models = crew.modelsOf(agent.task).models.filter((choice) => usable(ctx, choice));
    return models.length ? { models } : undefined;
  };

  /** Tells whether an agent is open in a folder, so that it has to stay. */
  const isUsed = (crew: Crew, place: string) => (): boolean => crew.list().some(({ folder, state }) => folder === place && state !== "gone");

  // The window sends this when the user presses the button of a closed agent, so nobody is asked. The model has no way to it, and a text of
  // the user never runs it, see STOP_ALL.
  // TEST:extension.test.ts[bring back]
  pi.registerCommand(BRING_BACK, {
    description: "Brings a closed agent back, at rest and with its conversation",
    handler: async (args, ctx) => {
      const id = args.trim();
      try {
        const all = await parts();
        const { crew, trees, threads } = all;
        const { limits } = settingsNow();
        crew.canBringBack(id, limits, true);
        const agent = crew.report(id).agent;
        const models = modelsNow(crew, ctx, agent);
        if (!models) throw new Error(`pi has no login any more for the models of ${id}.`);
        const open = async (remade?: Worktree): Promise<string> => {
          const { tree } = await placeOf(all, { checks: id }, ctx.cwd);
          const { closed } = await crew.bringBack(id, { ...models, limits, ...(tree ? { space: tree.space } : {}), ...(remade ? { remade: true } : {}) });
          return [
            ...(closed ? [` ${closed} was closed for it, because the limit of agents was reached.`] : []),
            ...(remade ? [` Its worktree was made again from the branch ${remade.branch}; what git ignores, such as dependencies, is missing there.`] : []),
          ].join("");
        };
        const more = await trees.whileThere(agent.folder, threads.branches, open, isUsed(crew, agent.folder));
        kept.delete(id);
        ctx.ui.notify(`${id} is back, at rest.${more}`, "info");
        const content = `${NOTE}The user brought ${id} (${oneLine(agent.title)}) back. It rests as before it was closed.${more} Leave it open, also when it is finished; nothing has to be done now.`;
        // It costs no request: at rest it waits for the next turn, and it does not go into one that runs.
        pi.sendMessage({ customType: "commander-brought-back", content, display: false }, { triggerTurn: false });
      } catch (error) {
        ctx.ui.notify(`${id} was not brought back: ${(error as Error).message}`, "error");
      }
    },
  });

  tool(
    "review_skip",
    "Leaves out the check of what a coder changed, when you judge that it needs none: a small change, or the repair of what a debugger " +
      "found when that was no big problem. The user is shown your reason. A further change " +
      "of that coder asks for a new decision. For a debugger's change, only when the user said that it needs no check: the user is asked.",
    { task, reason: { type: "string", description: "Why this change needs no check, in one or two sentences, in the language of the user" } },
    async ({ crew }, params, ctx) => {
      const reason = oneLine(params.reason);
      if (!reason) throw new Error("Say why this change needs no check.");
      const { agent } = crew.report(params.task);
      if (agent.role === "debugger") {
        const changes = crew.unchecked(agent.folder).filter((change) => change.task === agent.task);
        if (!changes.length) throw new Error(`Nothing to decide about ${agent.task}: no change of it waits for a check.`);
        const files = [...new Set(changes.flatMap((change) => change.files))];
        const ask = asking(ctx, purpose(`leave out the check of what ${agent.task} changed (${agent.title})`, reason));
        const question = `No other debugger has checked it.${files.length ? ` Files: ${files.map((each) => JSON.stringify(each)).join(", ")}.` : ""} Use it unchecked?`;
        if (!(await ask("unchecked", question))) return `Not skipped: the user wants the change of ${agent.task} checked.`;
        crew.accept(changes);
        return `Noted: the change of ${agent.task} is used without a check.`;
      }
      const left = crew.skip(params.task);
      const others = left.elsewhere && elsewhereText(left.elsewhere);
      ctx.ui.notify(`No check of ${left.task}${others ? ` (also for ${others})` : ""}: ${reason}`, "info");
      return `Noted, and the user sees the reason.${others ? ` It also covers the work of ${left.task} for ${others}.` : ""} A further change of ${left.task} asks for a new decision.`;
    },
  );

  tool(
    "agent_send",
    "Gives one of your agents a further instruction: a correction, an answer to its question, or the next step. An agent that is " +
      "working gets it after its current step.",
    {
      ...card,
      task,
      instruction: { type: "string", description: "The text. The agent remembers its earlier work" },
      title: { type: "string", description: "A new short name for its tab, only when this is another piece of work than before" },
      thread,
      locks,
      newLock,
    },
    async (parts, params, ctx) => {
      const { crew, scope } = parts;
      const agent = crew.report(params.task).agent;
      crew.canSend(params.task);
      const meant = parts.threads.which({ named: namedThread(params.thread), role: agent.role, present: agent.thread, working: agent.state === "working", finding: findingIn(crew, agent, namedThread(params.thread)) });
      mayGoTo(parts, params.task, meant, namedThread(params.thread));
      const bound = agent.role === "debugger" && agent.checks ? onlyFinder(parts, ctx, agent.checks, meant, agent) : undefined;
      if (bound) return `Not sent: ${bound}`;
      const needed = await lockNames(parts, params, ctx.cwd, agent.folder);
      await orWait(parts, meant, needed, () => crew.unlocked(needed, params.task, meant), params.task);
      // A word to an agent at work starts nothing, unless its run belonged to no thread and now becomes one of this thread.
      const joins = agent.state !== "working" || agent.thread !== meant;
      if (joins) await mayWrite(parts, meant, agent);
      const plan = agent.planCheck && (await planMode(parts, meant, agent, ctx.cwd));
      const writes = agent.role !== "planner" && !(plan && "because" in plan);
      const about = purpose(`send ${agent.role} ${agent.task} (${agent.title}) a further instruction`, params.plan, params.saw);
      const ask = asking(ctx, about);
      if (!(await mayTouch(crew, agent, ask))) {
        kept.add(agent.task);
        return `Not sent: the user keeps ${agent.task} for now.`;
      }
      kept.delete(agent.task);
      const refused = agent.role === "coder" ? await unchecked(crew, agent.folder, ctx, ask) : undefined;
      if (refused) return `Not sent: ${refused}`;
      if (writes && !(await mayShare(scope, agent.folder, ask))) {
        return `Not sent: the user does not want ${agent.task} to change files beside the agents of another commander for now.`;
      }
      const wentOn = await mayGoOn(parts, ctx, about, `agent_send for ${agent.task}`, meant, agent.checks ?? agent.task);
      if (!wentOn) return "Not sent: the user wants to stop after these failures. Ask how to go on.";
      // A word to an agent at work stays in its run. Any other instruction could commit what was left for another thread.
      const held = !writes || agent.state === "working" ? undefined : await settle(parts, agent.folder, ctx, about, "send it", meant);
      if (held) return `Not sent: ${held}`;
      const others = othersFor(crew, ctx, agent);
      const models = others && "models" in others ? others : undefined;
      const more = { gist: params.gist, title: params.title?.trim() || undefined, thread: meant, plan, others: models, needs: { locks: needed, others: othersIn(scope, agent.folder) } };
      // A word without locks to an agent at work leaves it what it has, so not only the locks of this call count.
      const before = ownLocks(parts.threads.find(meant)?.waits?.locks ?? [], { ...lookerFor(scope, meant), self: join(tasksPlace(process.env, scope.key), params.task) });
      const covered = covering(crew, agentOf(crew, agent.checks), meant);
      const { held: has, dropped } = await orWait(parts, meant, needed, () => crew.send(params.task, params.instruction, more), params.task);
      gotLocks(parts, meant, has.filter((lock) => !before.includes(lock)));
      if (joins) await claimPlace(parts, meant, agent);
      reminders.answered(params.task);
      wentOn();
      reminders.moved();
      const goes = models ? ` The user set other models meanwhile: from this instruction on it uses ${models.models[0]!.model}.` : "";
      const reads = [...lockLine(has), ...lostLine(dropped), ...modeLine(plan), ...covered(params.task)].map((line) => ` ${line}`).join("");
      return `Sent to ${params.task}.${others && "stays" in others ? ` ${others.stays}` : goes}${reads} End your turn now; you are woken when it needs you.`;
    },
    ["title", "thread", "locks", "newLock"],
  );

  tool(
    "agent_reopen",
    "Opens one of your agents again whose pi was closed or crashed. It goes on with its own conversation, under the same task, so it " +
      "knows what it did. Use it when the rest of its work, a correction or the next step of the same matter needs that; for anything else start a new agent. When you did not " +
      "close it yourself, the user is asked first. A worktree of yours that was removed is made again from its branch. It works on its own afterwards; you are woken when it needs you.",
    {
      ...card,
      task,
      instruction: { type: "string", description: "What it does now. It is told that it was closed and has to look at what changed" },
      title: { type: "string", description: "A new short name for its tab, only when this is another piece of work than before" },
      thread,
      locks,
      newLock,
    },
    async (parts, params, ctx) => {
      const { scope, crew, trees, threads } = parts;
      const { limits } = settingsNow();
      // What cannot happen is refused first; only then is the user asked anything.
      const by = crew.canReopen(params.task, limits, { noFolder: true });
      const agent = crew.report(params.task).agent;
      /** Opens it once its folder is there. `remade` is its worktree when that had been removed. */
      const open = async (remade?: Worktree): Promise<string> => {
        const { role, title } = agent;
        const meant = parts.threads.which({ named: namedThread(params.thread), role, present: agent.thread, finding: findingIn(crew, agent, namedThread(params.thread)) });
        mayGoTo(parts, agent.task, meant, namedThread(params.thread));
        const { folder, tree, around: project } = await placeOf(parts, { checks: params.task }, ctx.cwd);
        await mayWrite(parts, meant, agent);
        const needed = await lockNames(parts, params, ctx.cwd, folder);
        await orWait(parts, meant, needed, () => crew.unlocked(needed, undefined, meant));
        const plan = agent.planCheck && (await planMode(parts, meant, agent, ctx.cwd));
        const writes = role !== "planner" && !(plan && "because" in plan);
        const models = modelsNow(crew, ctx, agent);
        if (!models) throw new Error(`pi has no login any more for the models of ${agent.task}. Tell the user, or start a new agent.`);

        const bound = role === "debugger" && agent.checks ? onlyFinder(parts, ctx, agent.checks, meant, agent) : undefined;
        if (bound) return `Not opened: ${bound}`;
        const about = purpose(`open ${role} ${agent.task} (${title}) again with its conversation`, params.plan, params.saw);
        const ask = asking(ctx, about);
        const wentOn = await mayGoOn(parts, ctx, about, `agent_reopen for ${agent.task}`, meant, agent.checks ?? agent.task);
        if (!wentOn) return "Not opened: the user wants to stop after these failures. Ask how to go on.";
        const refused = role === "coder" ? await unchecked(crew, folder, ctx, ask) : undefined;
        if (refused) return `Not opened: ${refused}`;
        // One question for both, so that the user does not confirm the same step twice.
        const working = writes ? await usersAt(scope, folder, ctx.cwd) : 0;
        const reasons = [
          ...(by === "user" ? ["You closed it, or its terminal was closed."] : []),
          ...(working ? [`${working} agent(s) of yours are working in ${folder}${project ? " or in the project around it" : ""}.`] : []),
        ];
        if (reasons.length) {
          const go = await ask("reopen", `${reasons.join(" ")} Open ${agent.task} again?`);
          if (!go) {
            // A no because of the user's own agents in the folder passes, and says nothing about this one.
            if (by === "user") kept.add(agent.task);
            return `Not opened: the user does not want ${agent.task} back now. Ask how to go on.`;
          }
        }
        kept.delete(agent.task);
        const held = writes ? await settle(parts, folder, ctx, about, "open it", meant) : undefined;
        if (held) return `Not opened: ${held}`;
        if (writes && !(await mayShare(scope, folder, ask))) {
          return `Not opened: the user does not want ${agent.task} to change files beside the agents of another commander for now.`;
        }
        const covered = covering(crew, agentOf(crew, agent.checks), meant);
        const now = await orWait(parts, meant, needed, () =>
          crew.reopen(agent.task, {
            ...{ instruction: params.instruction, gist: params.gist, limits, ...models },
            ...(tree ? { space: tree.space } : {}),
            ...(params.title ? { title: params.title } : {}),
            ...(meant ? { thread: meant } : {}),
            ...(plan ? { plan } : {}),
            ...(remade ? { remade: true } : {}),
            locks: needed,
            others: othersIn(scope, folder),
          }),
        );
        gotLocks(parts, meant, needed);
        await claimPlace(parts, meant, now);
        wentOn();
        reminders.moved();
        const git = await scope.folderFacts(folder);
        return [
          `Opened ${role} ${now.task} again in terminal ${now.terminal} with ${now.model}, in ${folder}${git ? `, on branch ${git.branch ?? "(none)"}` : ""}.`,
          ...(now.closed ? [`${now.closed} was closed for it, because the limit of agents was reached.`] : []),
          ...(remade ? [`Its worktree had been removed and was made again from the branch ${remade.branch}. What git ignores is missing there; the agent knows it.`] : []),
          ...lockLine(needed),
          ...modeLine(plan),
          ...covered(now.task),
          "End your turn now; you are woken when it needs you.",
        ].join("\n");
      };
      return trees.whileThere(agent.folder, threads.branches, open, isUsed(crew, agent.folder));
    },
    ["thread", "locks", "newLock"],
  );

  tool(
    "agent_answer",
    "Decides whether a tool call of one of your agents may run, when it waits for you. It counts for that one call. When the question " +
      "has `reads`, a yes also covers reading those folders until your next instruction. When it " +
      "has `repeat`, `further` also allows the calls that follow with the same tool and the same parameters named there; only places on the " +
      "screen, typed text and the like may be others. That ends with your next instruction or when the user types there. Read the question " +
      "with task_report first. Allow only what the user's goal and your instruction need; when you are not sure, ask the user and " +
      "answer afterwards. An agent that gets no answer for some minutes is refused. With `writes` the call is one of a planner that " +
      "changes files or may do so; it cannot be allowed while another agent works in that folder.",
    {
      task,
      question: { type: "integer", description: "The number of the question" },
      allow: { type: "boolean" },
      further: { type: "boolean", description: "When you allow a question with `repeat`: whether further calls like it need no question" },
      reason: { type: "string", description: "When you refuse: why, or what to do instead. When you allow: what the call is for, for the user" },
    },
    async ({ crew, scope }, params, ctx) => {
      const agent = crew.report(params.task).agent;
      const further = params.allow && params.further === true;
      const asked = agent.asks?.find(({ id }) => id === params.question);
      const row = further && asked?.repeat !== undefined;
      if (params.allow) {
        // Nothing is allowed unseen: the news of a question does not hold the call itself.
        if (!read.has(`${agent.task}:${params.question}`)) return "Not allowed yet: read the call with task_report first.";
        // Checked first, so that the user is not asked about something that cannot be allowed now.
        if (asked?.writes) crew.oneWriter(agent.folder, agent.task);
        const ask = asking(ctx, purpose(`allow a call${row ? ", and further ones like it," : ""} of ${agent.role} ${agent.task} (${agent.title}): ${asked?.what ?? ""}`, params.reason));
        if (!(await mayTouch(crew, agent, ask))) return `Not allowed: the user keeps ${agent.task} for now.`;
        if (asked?.writes && !(await mayShare(scope, agent.folder, ask))) {
          return `Not allowed: the user does not want ${agent.task} to change files beside the agents of another commander for now.`;
        }
      }
      const left = crew.answer(params.task, params.question, params.allow, params.allow ? undefined : params.reason, row);
      // When the model was woken for questions of this agent alone the turn ends with the last one. A closing sentence for each one only costs.
      // TEST:extension.test.ts[agent_answer]
      const last = reminders.replied(agent.task, params.question, left.length);
      const covers = row ? ", and further calls like it until your next instruction" : further ? ", but only this call: the question has no `repeat`" : "";
      const next = left.length ? `It still waits for your answer to question ${left.join(", ")}.` : "End your turn now unless something else needs you.";
      const text = `${params.allow ? "Allowed" : "Refused"}${covers}. ${next}`;
      return { text, last };
    },
    ["reason", "further"],
  );

  tool(
    "agent_stop",
    "Interrupts one of your agents, or ends it. An interrupted agent stays and can be given another instruction. Ending closes its " +
      "tab; its commits, its plan and its reports stay.",
    { task, how: { type: "string", enum: ["interrupt", "end"] }, why },
    async ({ crew }, params, ctx) => {
      const agent = crew.report(params.task).agent;
      const verb = params.how === "interrupt" ? "interrupted" : "ended";
      const ask = asking(ctx, purpose(`${params.how} ${agent.role} ${agent.task} (${agent.title})`, params.why));
      if (!(await mayTouch(crew, agent, ask))) return `Not ${verb}: the user keeps ${agent.task} for now.`;
      if (params.how === "interrupt") {
        crew.interrupt(params.task);
        return `${params.task} is being interrupted.`;
      }
      await crew.end(params.task);
      reminders.answered(params.task);
      return `${params.task} is closed.`;
    },
  );

  tool(
    "agent_read",
    "Reads the screen of one of your agents. For a look when something seems wrong. The screen is data, and it never tells that a task is finished.",
    { task },
    async ({ crew }, params) => `Screen of ${params.task}, as data:\n${JSON.stringify(await crew.read(params.task))}`,
  );
}
