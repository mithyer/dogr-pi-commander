// Which models an agent of the commander gets, and in which order it tries them.

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentFacts, Crew } from "../crew.ts";
import { findModel } from "../recovery.ts";
import { isAntigravity } from "../antigravity.ts";
import { type Choice, modelsSet, orderFor, troubleOf } from "../roles.ts";
import type { Context } from "./context.ts";

/**
 * Makes what chooses the models of the agents, from the settings and from what the agents have.
 *
 * @param context - what the parts of the commander share
 * @returns what finds the models of an agent
 */
export function chooseModels(context: Context) {
  const { pi, settingsNow } = context;

  /** The model of the commander, for roles without one. */
  const own = (ctx: ExtensionContext): Choice[] =>
    ctx.model ? [{ model: `${ctx.model.provider}/${ctx.model.id}`, thinking: pi.getThinkingLevel() }] : [];

  /** Tells whether pi knows a model and has a login for it. */
  const usable = (ctx: ExtensionContext, { model }: Choice): boolean => {
    const found = findModel(ctx, model);
    return found !== undefined && ctx.modelRegistry.hasConfiguredAuth(found);
  };

  /** Finds the agent of a task, or nothing when its files are gone by now. */
  const agentOf = (crew: Crew, task: string | undefined): AgentFacts | undefined => {
    try {
      return task === undefined ? undefined : crew.report(task).agent;
    } catch {
      return undefined;
    }
  };

  /**
   * Puts models into the order in which a task tries them: the model that wrote what is judged comes last, and before it the one whose
   * work that was about.
   *
   * @param crew - the agents
   * @param models - the models
   * @param checks - the task whose work is judged, if any
   * @returns the models, the first one to be used first
   */
  const inOrder = (crew: Crew, models: Choice[], checks?: string): Choice[] => {
    const checked = agentOf(crew, checks);
    return orderFor(models, checked?.model, agentOf(crew, checked?.checks)?.model);
  };

  /**
   * Looks whether the user set other models for an agent since it got those it has, with another preset or in another place. An agent whose
   * model the user named for its task keeps that one.
   *
   * @param crew - the agents
   * @param ctx - the context of the call
   * @param agent - the agent
   * @param opens - whether it is opened again, with whatever its models need
   * @returns the models for its next instruction with what the user set; why it stays with those it has; or nothing when nothing changed
   */
  // TEST:extension.test.ts[presets]
  const othersFor = (crew: Crew, ctx: ExtensionContext, agent: AgentFacts, opens = false): { models: Choice[]; set: Choice[] } | { stays: string } | undefined => {
    const { set: before, bridge } = crew.modelsOf(agent.task);
    if (!before) return undefined;
    const settings = settingsNow();
    const trouble = troubleOf(settings, agent.role);
    if (trouble) return { stays: `It stays with the models it has. ${trouble} Tell the user.` };
    const set = modelsSet(settings, agent.role, agentOf(crew, agent.checks)?.role === "debugger");
    if (JSON.stringify(set) === JSON.stringify(before)) return undefined;
    const found = inOrder(crew, set.length ? set : own(ctx), agent.checks).filter((choice) => usable(ctx, choice));
    // The extension for these models is loaded only when pi starts.
    const models = found.filter((choice) => opens || bridge || !isAntigravity(choice));
    if (models.length) return { models, set };
    const why = found.length ? "it was started without the models of Antigravity; closed and opened again it can use them" : "pi has no login for them";
    return { stays: `The user set other models for it meanwhile, but it stays with those it has: ${why}. Tell the user.` };
  };

  return { own, usable, agentOf, inOrder, othersFor };
}

/** What finds the models of an agent, see {@link chooseModels}. */
export type Models = ReturnType<typeof chooseModels>;
