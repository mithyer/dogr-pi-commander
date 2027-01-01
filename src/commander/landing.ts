// The tool that brings the finished branches of a thread into their base, and what has to be right before. How a branch stands to its base is
// in src/land.ts.

import { existsSync } from "node:fs";
import { around } from "../neighbors.ts";
import { purpose } from "../purpose.ts";
import { type Landing, compare, sameLanding } from "../land.ts";
import { headTree } from "../snapshot.ts";
import { type Thread, nameThreads } from "../threads.ts";
import { oneLine } from "../world.ts";
import { cleanUp, listed, namedFiles, nextUp } from "./texts.ts";
import type { Context, Parts } from "./context.ts";
import type { Messages } from "./messages.ts";
import type { Locking } from "./locks.ts";
import type { Tooling } from "./tooling.ts";
import type { Rules } from "./rules.ts";

/** One branch of a thread that is asked to land. Exactly one of `landing`, `reason` and `over` is set. */
interface Piece {
  /** The folder it is checked out in; that of the git data when it is checked out in none of the thread. */
  folder: string;
  /** The branch; missing when none is known. */
  branch?: string;
  /** How it stands, when it can land now. */
  landing?: Landing;
  /** Why it cannot land now, or why nobody can tell whether it has to. */
  reason?: string;
  /** Why nothing is left to land. */
  over?: string;
}

/** Writes what is left of a thread, with the folder, the branch and the reason of each. */
// TEST:land.test.ts[left]
const piecesText = (pieces: Piece[]): string[] =>
  pieces.map(({ folder, branch, landing, reason }) => {
    const text = landing ? `${landing.ahead.length} commit(s) can go into ${landing.base}: call this again.` : (reason ?? "").replaceAll("\n", "\n  ");
    return `- ${folder} on ${branch ?? "no branch"}: ${text}`;
  });

/**
 * Registers the tool that lands the branches of a thread.
 *
 * @param context - what the parts of the commander share
 * @param messages - what brings news and answers to the model
 * @param locking - what handles the locks
 * @param tooling - what the tools are made of
 * @param rules - what has to be right before an agent works or files change
 */
export function landingTool(context: Context, messages: Messages, locking: Locking, tooling: Tooling, rules: Rules): void {
  const { questions } = context;
  const { askBeside } = messages;
  const { heldText, waitText, mayGiveBack } = locking;
  const { tool, namedThread, why } = tooling;
  const { inTheWay } = rules;

  /**
   * Looks how everything of a thread stands to its base: the branch in each of its folders, and each branch that was made for it and is
   * checked out in none of them any more. What fails for one of them becomes its reason, so that none is overlooked.
   *
   * @param parts - the space with its agents and threads
   * @param thread - the thread
   * @param named - the base that the call names, for a branch whose start is not known
   * @param home - the folder of the commander, in which and in whose submodules the base may be checked out
   * @returns an entry for each, in the order in which the thread came there
   */
  // TEST:land.test.ts[several repositories, left]
  const survey = async (parts: Parts, thread: Thread, named: string | undefined, home: string): Promise<Piece[]> => {
    const { scope, threads } = parts;
    const targets = [home, ...(await scope.submodules(home)).map(({ folder }) => folder)];
    const own = threads.branchesOf(thread.id);
    const pieces: Piece[] = [];
    /** The branches that an entry speaks of, with their repositories. */
    const seen = new Set<string>();
    const keyOf = (data?: string, branch?: string) => `${data}\0${branch}`;
    for (const { folder, branch: noted } of thread.places ?? []) {
      const piece: Piece = { folder, ...(noted ? { branch: noted } : {}) };
      pieces.push(piece);
      try {
        const data = existsSync(folder) ? (await scope.repository(folder))?.data : undefined;
        if (!data) throw new Error(`${folder}, where ${thread.id} works, is no git checkout any more.`);
        const branch = (await scope.folderFacts(folder))?.branch;
        if (!branch) throw new Error(`No branch is checked out in ${folder}, where ${thread.id} works.`);
        const made = threads.madeBranch(data, branch);
        // The user may have switched the folder since. A branch that was made for this thread, or is named with its base, is meant.
        const its = branch === noted || (made && (!made.thread || made.thread === thread.id)) || (!made && named !== undefined);
        if (!its) {
          throw new Error(
            `${folder} is on ${branch}, but ${thread.id} last worked there on ${noted ?? "no branch"}. Switch it back with branch_switch, ` +
              "or name base as well when this is the branch of the thread.",
          );
        }
        piece.branch = branch;
        seen.add(keyOf(data, branch));
        // The branch that others of the thread go into goes nowhere itself.
        if (!made && own.some((each) => each.data === data && each.base === branch)) {
          await tidy(parts, folder);
          piece.over = `The branches of ${thread.id} go into ${branch}, so there is nothing to land from it.`;
          continue;
        }
        // One that was removed since counts as not known.
        const known = made?.base && (await scope.tipOf(folder, made.base)) ? made.base : undefined;
        if (!known && made?.landed !== undefined && made.landed === (await scope.tipOf(folder, branch))) {
          await tidy(parts, folder);
          piece.over = `${branch} landed in ${made.base} already, so there is nothing to land.`;
          continue;
        }
        const base = known ?? named;
        if (base === undefined || base === branch) {
          throw new Error(
            `${base === branch ? `${branch} cannot go into itself` : `It is not known which local branch ${branch} started from`}. Name that with base. When the ` +
              `commits were made on the branch where they belong, nothing has to land: goal_status, state "done", thread "${thread.id}".`,
          );
        }
        const landing = await compare(scope, folder, data, branch, base, targets);
        if (!landing.ahead.length) {
          await tidy(parts, folder);
          piece.over = `${branch} has no commit that ${base} lacks, so there is nothing to land. When its work is in ${base} already: goal_status, state "done".`;
          continue;
        }
        if (known && named !== undefined && named !== known) throw new Error(`${branch} was made from ${known} and goes back there. Leave out base.`);
        await mayLand(parts, thread, landing);
        piece.landing = landing;
      } catch (error) {
        piece.reason = (error as Error).message;
        seen.add(keyOf(thread.repositories?.[folder], noted));
      }
    }
    // A worktree that was removed, or another branch in the same folder, must not hide what was committed before.
    for (const { data, branch, base, landed } of own) {
      if (seen.has(keyOf(data, branch))) continue;
      const piece: Piece = { folder: data, branch };
      pieces.push(piece);
      try {
        const tip = await scope.tipOf(data, branch);
        const old = base === undefined ? undefined : await scope.tipOf(data, base);
        const there = tip !== undefined && old !== undefined && !(await scope.commitsBetween(data, old, tip)).length;
        if (there || (landed !== undefined && (tip === undefined || (old === undefined && tip === landed)))) piece.over = `${branch} has nothing left to land.`;
        else if (tip === undefined) piece.reason = `${branch} is gone, so nobody can tell whether its work is anywhere else.`;
        else {
          const lacks = old === undefined ? "it is not known where it belongs" : `${base} lacks commits of it`;
          piece.reason = `No folder of ${thread.id} has ${branch} checked out, and ${lacks}. Check it out where ${thread.id} works (branch_switch).`;
        }
      } catch (error) {
        piece.reason = (error as Error).message;
      }
    }
    return pieces;
  };

  /**
   * Makes sure that nothing in a folder waits beside its commits.
   *
   * @param parts - the space with its agents
   * @param folder - the folder
   * @throws Error while an agent changes the folder, with files that are not committed, and with a change of a debugger that nobody checked
   */
  // TEST:land.test.ts[refused, left]
  const tidy = async ({ scope, crew }: Parts, folder: string): Promise<void> => {
    crew.oneWriter(folder);
    const changed = (await scope.folderFacts(folder))?.changed ?? 0;
    if (changed) throw new Error(`${changed} file(s) in ${folder} are not committed and would stay behind. Look with project_facts, then have them committed or ask the user.`);
    const unjudged = crew.unchecked(folder);
    if (!unjudged.length) return;
    const by = [...new Set(unjudged.map(({ task }) => task))].join(", ");
    throw new Error(`No debugger has checked what ${by} changed there. Start one with checks, or review_skip when the user said that it needs none.`);
  };

  /**
   * Makes sure that a branch can go into its base now.
   *
   * @param parts - the space with its agents and threads
   * @param thread - the thread of the branch
   * @param landing - how the branch stands
   * @throws Error with the reason and the next step
   */
  // TEST:land.test.ts[refused]
  const mayLand = async (parts: Parts, thread: Thread, { folder, branch, base, behind, both, conflicts, files, target, elsewhere }: Landing): Promise<void> => {
    const { scope, crew } = parts;
    if (elsewhere) throw new Error(`${base} is checked out in a folder that is neither yours nor a submodule of it, so it cannot be moved from here. Ask the user.`);
    if (target) {
      crew.oneWriter(target);
      const open = await scope.uncommitted(target, files);
      if (open.length) throw new Error([`${base} is checked out in ${target}, and these files there would be written over although they are not committed:`, ...listed(open)].join("\n"));
    }
    await tidy(parts, folder);
    if (!behind.length) return;
    throw new Error(
      [
        `${base} has ${behind.length} commit(s) that ${branch} lacks. Let the coder of ${thread.id} merge ${base} into ${branch} in ${folder} (no rebase) and run ` +
          "the checks again, have the result checked, and call this again. That changes only its own branch, so the user need not agree.",
        ...(conflicts?.length ? ["Git foresees conflicts in:", ...listed(conflicts)] : []),
        ...(conflicts ? [] : ["Git cannot tell whether there will be conflicts."]),
        ...(both.length ? ["Both sides changed:", ...listed(both)] : ["No file was changed on both sides. The two can still not fit together."]),
      ].join("\n"),
    );
  };

  /**
   * Finds who else changed the files of a branch: other threads that are not over, and agents of other commanders.
   *
   * @returns a line for each of them
   */
  // TEST:land.test.ts[two threads]
  const alsoChanged = async ({ scope, crew, threads }: Parts, id: string, { folder, data, files }: Landing): Promise<string[]> => {
    const mine = new Set(files);
    const by = new Map<string, Set<string>>();
    const add = (who: string, theirs: string[]) => {
      for (const file of theirs) if (mine.has(file)) by.set(who, (by.get(who) ?? new Set()).add(file));
    };
    const others = new Map([...threads.open, ...threads.parked].filter((each) => each.id !== id).map((each) => [each.id, each]));
    for (const { thread, folder, files } of crew.changedFor()) {
      const other = others.get(thread);
      if (other?.repositories?.[folder] === data) add(nameThreads([other]), files);
    }
    for (const { agent, space, files } of await around(process.env, scope, folder)) {
      // It is a hint only: a folder of somebody else that git cannot read must not keep this branch from landing.
      if ((await scope.repository(agent.folder).catch(() => undefined))?.data === data) add(`${agent.task} of ${space ? `the space "${oneLine(space)}"` : "another space"}`, files);
    }
    return [...by].map(([who, files]) => {
      const { plain, more } = namedFiles([...files]);
      return `${who}: ${[...plain, ...(more ? [`${more} more file(s)`] : [])].join(", ")}`;
    });
  };

  /** Tells whether the last debugger passed exactly what would land: this commit, without other files beside it when it looked. */
  // TEST:land.test.ts[passed]
  const isPassed = ({ crew }: Parts, id: string, { folder, tip }: Landing): boolean => {
    const said = crew.lastCheck(id, folder);
    return said?.outcome === "done" && said.commit === tip && said.tree !== undefined && said.tree === headTree(folder);
  };

  /** Says what a debugger looked at of a branch that is to land. */
  // TEST:land.test.ts[two threads, passed]
  const checkText = async (parts: Parts, id: string, landing: Landing): Promise<string> => {
    const { scope, crew } = parts;
    const { folder, tip, old, base } = landing;
    const said = crew.lastCheck(id, folder);
    if (!said) return "No debugger looked at it.";
    const { task, outcome, commit } = said;
    if (outcome !== "done") return `The last debugger, ${task}, did not pass it (${outcome}).`;
    if (isPassed(parts, id, landing)) return `The debugger ${task} passed exactly this.`;
    if (commit === tip) return `The debugger ${task} passed this commit, but not exactly it: other files were there, or the commit changed while it looked.`;
    try {
      const since = (await scope.commitsBetween(folder, commit!, tip)).length;
      const brought = (await scope.commitsBetween(folder, commit!, old)).length;
      return `The debugger ${task} passed an earlier state, ${since} commit(s) ago${brought ? `, before ${brought} commit(s) of ${base} were brought in` : ""}.`;
    } catch {
      return `The debugger ${task} passed an earlier state; which one is not known.`;
    }
  };

  tool(
    "branch_land",
    "Brings the finished branch of a thread into the branch it started from (the base) and ends the thread as landed. The user sees the commits and decides. It only " +
      "moves the base forward: when the base has commits that the branch lacks, you are told, and a coder of the thread merges the base into the branch first. Nothing is pushed.",
    {
      why,
      thread: { type: "string", description: "The thread whose branch it is. Left out, it is the only open one" },
      base: { type: "string", description: "The local branch it goes into, only when you were told that it is not known" },
    },
    async (parts, params, ctx, about) => {
      const { scope, crew, threads, followup } = parts;
      // Before anything can refuse it. Without a name it is the only open one; with several nobody knows, and it is about none.
      const meant = namedThread(params.thread) ?? (threads.open.length === 1 ? threads.open[0]!.id : undefined);
      const call = about(meant);
      const named = params.base?.trim() || undefined;
      /** Finds the thread, whose turn it has to be. Its end gives its locks back, so nobody may still work on what they protect. */
      const mine = (id: string | undefined): Thread => {
        const thread = threads.toLand(id);
        const before = threads.waitsFor(thread);
        if (before.length) throw new Error(`${thread.id} comes after ${nameThreads(before)}. Finish that first.`);
        if (thread.locks) mayGiveBack(crew, thread.id, heldText(thread));
        return thread;
      };
      /** Ends the thread as landed and says so. */
      const finish = (id: string): string => {
        const over = threads.land(id);
        questions.over(id);
        const woken = followup.cancelWake(over.id) ? " Its scheduled wake-up was cleared." : "";
        const working = crew.list().filter((agent) => agent.thread === over.id && agent.state === "working").map(({ task }) => task);
        const still = working.length ? ` Still working for it: ${working.join(", ")}.` : "";
        return `${over.id} is landed.${woken}${still}${nextUp(threads, over)}${waitText(parts)}`;
      };
      const thread = mine(namedThread(params.thread));
      const pieces = await survey(parts, thread, named, ctx.cwd);
      const found = pieces.find(({ landing }) => landing)?.landing;
      if (!found) {
        const left = pieces.filter(({ over }) => !over);
        if (left.length === 1) throw new Error(left[0]!.reason);
        if (left.length) throw new Error(["Nothing can land now:", ...piecesText(left)].join("\n"));
        // What was left after the last landing is in order by now.
        if (threads.branchesOf(thread.id).some(({ landedBy }) => landedBy === thread.id)) return `Nothing is left to land. ${finish(thread.id)}${cleanUp(parts)}`;
        throw new Error(pieces[0]?.over ?? `${thread.id} has no folder of its own by now. A branch lands from the folder in which its agents worked, before that is removed.`);
      }
      const { branch, base, tip, old, target, ahead, files, folder, data } = found;
      /** Finds who else works where files would change. */
      const others = async (): Promise<{ who: string[]; reasons: string[] }> => (target ? inTheWay(parts, target, ctx.cwd) : { who: [], reasons: [] });
      const { who, reasons } = await others();
      const goal = `bring ${branch} into ${base}`;
      const same = await alsoChanged(parts, thread.id, found);
      const check = await checkText(parts, thread.id, found);
      const text = [
        `${ahead.length} commit(s) of ${nameThreads([thread])} go from ${branch} into ${base}, ${files.length} file(s):`,
        ...listed(ahead),
        "",
        check,
        ...(same.length ? ["Others changed the same files, so they have to look again afterwards:", ...listed(same)] : []),
        target ? `${base} is checked out in ${target}; the files there change.` : `${base} is checked out nowhere, so no file changes.`,
        ...reasons,
        "",
        `Move ${base} forward to ${tip.slice(0, 12)}${reasons.length ? " anyway" : ""}? Nothing is pushed.`,
      ];
      /** Whether the check counts at the moment the question opens: then the user may have set that it is not even shown. */
      const passed = isPassed(parts, thread.id, found);
      const matter = {
        ...{ call, again: `branch_land for ${thread.id}`, same: `with thread "${thread.id}" and otherwise the same parameters`, step: "landing", goal },
        // One question for all of it, so that one yes is enough. It holds for what it showed: these commits, this check, and whoever works there.
        // Who else changed the same files is only a hint: it changes all the time while others work, and nobody decides by it.
        ...{ thread: thread.id, bound: true, state: [data, folder, branch, base, tip, old, target], facts: [check, who] },
      };
      if (!(await askBeside(parts, ctx, passed ? "landingPassed" : "landing", `${purpose(goal, params.why)}\n\n${text.join("\n")}`, matter))) {
        return "Not landed: the user does not want this now. Ask how to go on.";
      }
      // The question can stand for long. What goes in is what the user saw, or nothing.
      try {
        const now = (await survey(parts, mine(thread.id), named, ctx.cwd)).find((piece) => piece.folder === folder);
        if (now?.reason) throw new Error(now.reason);
        // Somebody who is done there by now is in nobody's way. Agents of other spaces are known only by their folder, so each one that the
        // question showed stands for one of them.
        const shown = [...who];
        const more = (await others()).who.some((each) => {
          const at = shown.indexOf(each);
          if (at >= 0) shown.splice(at, 1);
          return at < 0;
        });
        // The words about the check are what the user decided by, also when nobody had passed it.
        if (!now?.landing || !sameLanding(found, now.landing) || more || (await checkText(parts, thread.id, found)) !== check) {
          return "Not landed: a branch, or who works there, changed while the user was asked, or its check did. Call this again, so that the user sees how it is now.";
        }
        // Once more: looking at the branches took a while, and after the base has moved it is too late to refuse.
        mine(thread.id);
      } catch (error) {
        return `Not landed, because something changed while the user was asked: ${(error as Error).message}`;
      }
      if (target) await scope.forward(target, tip);
      else await scope.moveBranch(folder, base, tip, old);
      // Also for a base that the call named: the branch must never go into another one later.
      threads.made({ data, branch, base, thread: thread.id, landed: tip, landedBy: thread.id });
      const behind = threads.open.filter((each) => {
        const its = (each.places ?? []).find((place) => each.repositories?.[place.folder] === data);
        return each.id !== thread.id && its?.branch !== undefined && threads.madeBranch(data, its.branch)?.base === base;
      });
      const told = [
        `Landed: ${base} is at ${tip} now, before it was at ${old}. ${target ? `The files in ${target} have it.` : "No folder changed."} It is not pushed.`,
        ...(same.length ? ["These changed the same files:", ...listed(same)] : []),
        ...(behind.length ? [`Behind ${base} now, so each has to bring it in and check again before it lands: ${nameThreads(behind)}.`] : []),
      ];
      // Looked at only now: the user can have answered late, and the base that moved can be that of another branch of the thread.
      const left = await survey(parts, threads.find(thread.id) ?? thread, undefined, ctx.cwd).then(
        (all) => all.filter(({ over }) => !over),
        (error: Error): Piece[] => [{ folder: ctx.cwd, reason: error.message }],
      );
      if (left.length) {
        const rest = `${thread.id} is not over, because this is left of it. Call this again once it can land, or set goal_status, state "done", when the rest is not to land:`;
        return [...told, rest, ...piecesText(left)].join("\n");
      }
      return [...told, `${finish(thread.id)} The branch ${branch} and its folder are still there.${cleanUp(parts)}`].join("\n");
    },
    ["thread", "base"],
  );
}
