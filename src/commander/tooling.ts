// What all tools of the commander are made of: the space that is opened once, how a tool is registered, and the parameters and places that
// several of them have.

import { fileURLToPath } from "node:url";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { WAITS, StillOpen } from "../ask.ts";
import { holdsSpace } from "../claim.ts";
import { Undelivered } from "../delivery.ts";
import { Crew } from "../crew.ts";
import { FollowUp } from "../followup.ts";
import { takeOver } from "../launch.ts";
import { openScope } from "../scope.ts";
import { NONE, Threads } from "../threads.ts";
import { type Worktree, Worktrees } from "../worktrees.ts";
import { CLOSED } from "./texts.ts";
import type { Context, Parts } from "./context.ts";
import type { Messages } from "./messages.ts";
import type { Locking } from "./locks.ts";

/**
 * Makes what every tool needs. The space is opened with the first call that needs it.
 *
 * @param context - what the parts of the commander share
 * @param messages - what brings news and answers to the model
 * @param locking - what handles the locks
 * @returns what opens the space, registers a tool and finds its place, and the parameters that several tools have
 */
export function makeTooling(context: Context, messages: Messages, locking: Locking) {
  const { pi, questions } = context;
  const { useUp } = messages;
  const { nameReleases, decided } = locking;

  /** Opens the space and makes sure that the start command claimed it for this very pi. */
  const open = async (): Promise<Parts> => {
    const { home, token } = takeOver(process.env);
    const scope = await openScope(process.env, home);
    if (!(await holdsSpace(scope.claimDoc(), token))) throw new Error("This commander does not hold its space.");
    const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
    const threads = new Threads(process.env, scope.key);
    const crew = new Crew(scope, {
      pi: process.env.DOGR_PI || "pi",
      extension: at("../../extensions/worker.ts"),
      prompts: at("../../prompts"),
      env: process.env,
      releases: () => context.releases,
      ended: (id) => threads.isOver(id),
      only: (id) => threads.isOnly(id),
    });
    const followup = new FollowUp(process.env, scope.key);
    threads.takeOver(followup);
    // Somebody who found this commander closed may be about to have one of its locks. What is not decided in time the watch and
    // space_status say.
    if ([...threads.open, ...threads.parked].some(({ locks }) => locks)) await decided(scope);
    return { scope, crew, trees: new Worktrees(scope, process.env), followup, threads, undelivered: new Undelivered(process.env, scope.key) };
  };

  /** Gives the space and its agents. A try that failed is forgotten, so that the next call tries again. */
  // TEST:extension.test.ts[opened later]
  const parts = (): Promise<Parts> => {
    if (context.opened) return context.opened;
    const opening = (context.opened = open());
    opening.catch(() => {
      if (context.opened === opening) context.opened = undefined;
    });
    return opening;
  };

  /**
   * Registers a tool.
   *
   * @param name - its name
   * @param description - what the model reads about it
   * @param properties - its parameters; all are needed except those in `optional`
   * @param run - does the work and returns the text for the model; with `last` the model has nothing to add and is not called again,
   * and `details` are for the window. A tool with a question that does not hold up the work calls `about` with what this call is for, as
   * soon as it knows that, and gets the name of the call for `Matter`; without a value the call has nothing to do with such a question.
   * However the call ends, a yes for it is used up then, unless the question is still open: by StillOpen, or `waits` in the result
   * @param optional - the names of parameters that may be missing
   */
  const tool = (
    name: string,
    description: string,
    properties: Record<string, object>,
    run: (parts: Parts, params: any, ctx: ExtensionContext, about: (of?: string) => string) => Promise<string | { text: string; last: boolean; details?: object; waits?: boolean }>,
    optional: string[] = [],
  ) => {
    const required = Object.keys(properties).filter((key) => !optional.includes(key));
    pi.registerTool({
      name,
      label: name.replaceAll("_", " "),
      description,
      parameters: { type: "object", properties, required, additionalProperties: false } as any,
      // A model may ask for a worktree and for the agent in it at once, and the second needs the first.
      executionMode: "sequential",
      async execute(_id, params, _signal, _update, ctx) {
        const all = await parts();
        if (!context.releases) await nameReleases(all.scope, ctx.cwd);
        /** What this call is for; empty for nothing that the user is asked about in this way, and nothing as long as that is not known. */
        let call: string | undefined;
        /** Uses up what the user agreed to for this call, and says so when a question was open. */
        // TEST:land.test.ts[gone], git.test.ts[gone], thread-locks.test.ts[a yes is gone]
        const over = (): string => {
          if (call === undefined) questions.forget(`${name} `);
          return call && useUp(call) ? CLOSED : "";
        };
        try {
          const said = await run(all, params, ctx, (of) => (call = of === undefined ? "" : `${name} ${of}`));
          const { text, last, details, waits } = typeof said === "string" ? { text: said, last: false } : said;
          if (waits) return { content: [{ type: "text", text }], details: WAITS };
          return { content: [{ type: "text", text: `${text}${over()}` }], details, ...(last ? { terminate: true } : {}) };
        } catch (error) {
          // That is no failure: the question stays open, and the work goes on beside it.
          if (error instanceof StillOpen) return { content: [{ type: "text", text: error.message }], details: WAITS };
          const closed = over();
          throw closed ? new Error(`${(error as Error).message}${closed}`) : error;
        }
      },
    });
  };

  /**
   * Decides where an agent works.
   *
   * @param parts - the space with its agents and worktrees
   * @param params - `worktree` names a branch, `submodule` a path from the folder of the commander, `checks` a task
   * @param home - the folder of the commander
   * @returns the folder, its worktree when it is one, and the project around it when it is a submodule
   * @throws Error when the place is gone or was never there
   */
  // TEST:extension.test.ts[worktree, cannot happen, submodule]
  const placeOf = async (
    { scope, crew, trees }: Parts,
    params: { worktree?: string; submodule?: string; checks?: string },
    home: string,
  ): Promise<{ folder: string; tree?: Worktree; around?: string }> => {
    if (params.worktree) {
      const tree = trees.find(params.worktree);
      if (params.submodule) {
        // Accept a redundant `submodule` when it names the same repository the worktree belongs to; refuse any mismatch.
        const inside = await scope.submodules(home);
        const named = inside.find(({ path }) => path === params.submodule!.replace(/\/+$/, ""));
        const repo = named ? await scope.repository(named.folder) : undefined;
        if (!repo || repo.data !== tree.data) {
          throw new Error("Name the worktree alone, without the submodule: it belongs to one repository already.");
        }
      }
      const done = params.checks ? crew.report(params.checks).agent.folder : tree.folder;
      // Somewhere else the debugger would look at other files than those the work is in.
      if (done !== tree.folder) throw new Error(`${params.checks} worked in ${done}, not in the worktree ${params.worktree}.`);
      return { folder: tree.folder, tree };
    }
    const inside = params.submodule || params.checks ? await scope.submodules(home) : [];
    const named = params.submodule ? inside.find(({ path }) => path === params.submodule!.replace(/\/+$/, "")) : undefined;
    if (params.submodule && !named) {
      const there = inside.length ? ` There are ${inside.map(({ path }) => JSON.stringify(path)).join(", ")}.` : "";
      throw new Error(`No submodule ${JSON.stringify(params.submodule)} is checked out in your folder.${there}`);
    }
    // Work is checked where it was done, also when the model forgets to say so.
    const done = params.checks ? crew.report(params.checks).agent.folder : undefined;
    if (named && done && done !== named.folder) throw new Error(`${params.checks} worked in ${done}, not in the submodule ${named.path}.`);
    const folder = named?.folder ?? done ?? home;
    const tree = trees.list().find((each) => each.folder === folder);
    if (tree || folder === home) return { folder, ...(tree ? { tree } : {}) };
    if (!inside.some((each) => each.folder === folder)) {
      throw new Error(`${params.checks} worked in ${folder}, which is neither your folder, nor a submodule in it, nor one of your worktrees any more.`);
    }
    return { folder, around: home };
  };

  /** The parameter that names a submodule as the place of a step. */
  const submodule = {
    type: "string",
    description: "The path of a submodule in your folder, as space_status names it, when this is about that repository. Left out: your folder",
  };

  /** Reads a parameter `thread`. Models fill in what they leave out with an empty text. */
  // TEST:extension.test.ts[threads: an empty]
  const namedThread = (text: string | undefined): string | undefined => text?.trim() || undefined;

  /** The parameter that names the thread of an instruction. */
  const thread = {
    type: "string",
    description:
      `The thread this is for, for example t1. Needed only when several are open and neither the agent nor \`checks\` tells which one. "${NONE}" ` +
      "is for a planner or debugger whose step belongs to none",
  };

  /** The parameter that names an agent. */
  const task = { type: "string", description: "The id of the agent's task, for example c1" };

  /** What the user reads before work is handed out: the window of the commander shows it as a card. */
  const card = {
    saw: { type: "string", description: "What you see that makes this step needed, for the user: one or two plain sentences in their language" },
    plan: { type: "string", description: "Who gets what now and why, for the user: one or two plain sentences in their language" },
    gist: {
      type: "string",
      description:
        "What the agent works on from now on, for the user: one short sentence in their language, at most 80 columns (40 Chinese " +
        "characters), in words that need no knowledge of the code. It stands on the card of the agent, so leave out its name, why it is " +
        "needed, and commits. After a hint say what it still works on",
    },
  };

  /** The parameter of a tool that has no card. It stands above whatever the user is asked. */
  const why = { type: "string", description: "What this step is for, for the user: one plain sentence in their language" };

  return { parts, tool, placeOf, submodule, namedThread, thread, task, card, why };
}

/** What the tools are made of, see {@link makeTooling}. */
export type Tooling = ReturnType<typeof makeTooling>;
