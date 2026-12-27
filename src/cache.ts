// What keeps the prompt cache of a session usable: a name for the session that a gateway in front of the model can read, a refresh that
// stays small, and for the commander the choice between a cache that is refreshed and one that lives for an hour.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Env } from "./backend.ts";

/** The variable of pi that says how long a provider keeps the prompt cache. pi reads it anew for every request. */
export const RETENTION_VAR = "PI_CACHE_RETENTION";

/** Set by the start command when the user did not set {@link RETENTION_VAR}, so that the commander may choose. */
export const CHOOSE_VAR = "DOGR_COMMANDER_CACHE";

/** The session ids of pi. Any other text would not be found in the name. */
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** What has to be known about the model that is asked. */
export interface Target {
  /** The kind of interface, as pi names it. */
  api: string;
  /** Where the requests go. */
  baseUrl: string;
}

/**
 * Tells whether requests go straight to a service that needs no name for a session.
 *
 * The address decides, not the name of the provider: `anthropic` can be pointed at a gateway in `models.json`. The plugin
 * `pi-sticky-session` has the same rule for the user's own pi, so change it in both places.
 *
 * @param baseUrl - where the requests go
 * @returns whether it is Anthropic itself or GitHub Copilot
 */
// TEST:cache.test.ts[isDirect]
export function isDirect(baseUrl: string): boolean {
  if (!URL.canParse(baseUrl)) return false;
  const { hostname } = new URL(baseUrl);
  return ["anthropic.com", "githubcopilot.com"].some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

/**
 * Puts the name of the session into a request.
 *
 * A gateway such as sub2api shares the requests among several accounts, and a prompt cache belongs to one account. It keeps a session on
 * its account by the session in `metadata.user_id`. Without that it goes by the text of the message that is marked for the cache, which
 * is another one after every line of the user, so the next answer may come from an account that has nothing cached.
 *
 * @param payload - the request as pi built it
 * @param session - the id of pi's session
 * @param model - the model that is asked
 * @returns the request with the name, or undefined when it stays as it is
 */
// TEST:cache.test.ts[withSession]
export function withSession(payload: unknown, session: string, model?: Target): object | undefined {
  if (model?.api !== "anthropic-messages" || isDirect(model.baseUrl) || !SESSION_ID.test(session)) return undefined;
  if (typeof payload !== "object" || payload === null) return undefined;
  const { metadata } = payload as { metadata?: { user_id?: unknown } | null };
  if (metadata?.user_id !== undefined) return undefined;
  // The form that gateways for this interface read. The first part stands for a device; it is made from the session, so it tells nothing
  // about the computer or the person.
  const device = createHash("sha256").update(session).digest("hex");
  return { ...payload, metadata: { ...metadata, user_id: `user_${device}_account__session_${session}` } };
}

/** The most tokens of the answer to a refresh: the least that billion-context leaves alone. */
const REFRESH_TOKENS = 201;

/**
 * Keeps the refresh of a cache small. pi repeats the last request for it and asks for one token. The extension billion-context takes up
 * to 200 tokens for a mistake of pi and asks for the most the model can write, so the model writes a whole answer that nobody reads.
 *
 * @param payload - the request as pi built it; it is not changed
 * @param model - the model that is asked
 * @returns a request with a limit that is left alone, or undefined when it is no refresh and stays as it is
 */
// TEST:cache.test.ts[withSmallRefresh]
export function withSmallRefresh(payload: unknown, model: { api: string } | undefined): object | undefined {
  if (model?.api !== "anthropic-messages" || typeof payload !== "object" || payload === null) return undefined;
  const { max_tokens, tools } = payload as { max_tokens?: unknown; tools?: unknown };
  // Without tools billion-context keeps the one token, which is cheaper.
  return max_tokens === 1 && Array.isArray(tools) && tools.length ? { ...payload, max_tokens: REFRESH_TOKENS } : undefined;
}

/** What has to be known about a model to tell whether its cache can be refreshed. */
export interface Warmable {
  /** The kind of interface, as pi names it. */
  api: string;
  /** Whether it thinks before it answers. */
  reasoning?: boolean;
  /** How long its cache lives, in seconds. A model that the user added by hand often does not say so. */
  promptCache?: { short?: number };
  /** What is special about it. */
  compat?: object;
}

/**
 * Tells whether pi can keep the short cache of a model by repeating the last request. The rules are those of pi itself: it has to know
 * how long the cache lives, and a model with a fixed budget for thinking would get another budget with the repeated request.
 *
 * @param model - the model
 * @returns false for other interfaces than Anthropic's too, because only there an hour costs more to write
 */
// TEST:cache.test.ts[canWarm]
export function canWarm(model?: Warmable): boolean {
  if (model?.api !== "anthropic-messages" || !model.promptCache?.short) return false;
  return !model.reasoning || (model.compat as { forceAdaptiveThinking?: boolean } | undefined)?.forceAdaptiveThinking === true;
}

/**
 * Tells whether pi refreshes the cache while nothing runs. The user can switch that off in the settings of pi.
 *
 * @param env - the environment
 * @returns true unless the setting `cacheWarming` says something else than `idle`, which is also what counts without it
 */
function warmsAtRest(env: Env): boolean {
  const agent = env.PI_CODING_AGENT_DIR || join(env.HOME || homedir(), ".pi", "agent");
  try {
    const { cacheWarming } = JSON.parse(readFileSync(join(agent, "settings.json"), "utf8"));
    return cacheWarming === undefined || cacheWarming === "idle";
  } catch {
    return true;
  }
}

/**
 * Chooses how the commander keeps its cache while it waits for its agents and for the user. Where pi can refresh it, it takes the usual
 * five minutes and has pi repeat the last request, for 30 minutes at most (a limit of pi). Elsewhere it takes the hour, because five
 * minutes without a refresh are the dearest of the three.
 *
 * @param pi - what pi gives an extension
 * @param env - the environment, which pi reads for every request
 */
// TEST:cache.test.ts[keepCache]
export function keepCache(pi: ExtensionAPI, env: Env = process.env): void {
  // The user chose, or this pi was not started by `dgrm`.
  if (!env[CHOOSE_VAR]) return;
  let warms = false;
  const choose = (ctx: ExtensionContext) => {
    warms = canWarm(ctx.model) && warmsAtRest(env);
    env[RETENTION_VAR] = warms ? "short" : "long";
  };
  pi.on("session_start", async (_event, ctx) => choose(ctx));
  // Before every request, because the model changes when one fails or the user picks another.
  pi.on("turn_start", async (_event, ctx) => choose(ctx));
  // pi alone would refresh only a large conversation: it takes 15% as the chance that it goes on, and here that is far higher.
  pi.on("cache_warming_decision", async () => (warms ? { action: "warm" } : undefined));
}

/**
 * Names the session in every request of this pi and keeps the refreshes of its cache small.
 *
 * @param pi - what pi gives an extension
 */
// TEST:cache.test.ts[prepareRequests]
export function prepareRequests(pi: ExtensionAPI): void {
  pi.on("before_provider_request", (event, ctx) => {
    const small = withSmallRefresh(event.payload, ctx.model);
    return withSession(small ?? event.payload, ctx.sessionManager.getSessionId(), ctx.model) ?? small;
  });
}
