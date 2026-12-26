// What keeps the prompt cache of a session usable: a name for the session that a gateway in front of the model can read.

import { createHash } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** The variable of pi that says how long a provider keeps the prompt cache. */
export const RETENTION_VAR = "PI_CACHE_RETENTION";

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

/**
 * Names the session in every request of this pi.
 *
 * @param pi - what pi gives an extension
 */
// TEST:cache.test.ts[nameSession]
export function nameSession(pi: ExtensionAPI): void {
  pi.on("before_provider_request", (event, ctx) => withSession(event.payload, ctx.sessionManager.getSessionId(), ctx.model));
}
