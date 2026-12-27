import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import worker from "../extensions/worker.ts";
import { CHOOSE_VAR, RETENTION_VAR, canWarm, isDirect, keepCache, prepareRequests, withSession, withSmallRefresh } from "../src/cache.ts";
import { TASK_VAR, TaskFolder } from "../src/tasks.ts";
import { load } from "./space.ts";

const SESSION = "019b0000-1111-7222-8333-444455556666";
const GATEWAY = { api: "anthropic-messages", baseUrl: "http://gateway.example.com" };

/** The name in a request, or undefined when nothing was added. */
const nameIn = (request: object | undefined) => (request as { metadata?: { user_id?: string } } | undefined)?.metadata?.user_id;

test("withSession: a request to a gateway names its session, always in the same way", () => {
  const payload = { model: "m", messages: [{ role: "user", content: "a" }] };
  const request = withSession(payload, SESSION, GATEWAY);
  // What sub2api looks for (`legacyUserIDRegex`). Letters, digits, `-` and `_` only, which stricter services ask for.
  assert.match(nameIn(request)!, new RegExp(`^user_[a-f0-9]{64}_account__session_${SESSION}$`));
  assert.deepEqual({ ...request, metadata: undefined }, { ...payload, metadata: undefined }, "the rest is as it was");
  assert.equal("metadata" in payload, false, "pi's own request is not changed");
  const later = withSession({ ...payload, messages: [...payload.messages, { role: "user", content: "b" }] }, SESSION, GATEWAY);
  assert.equal(nameIn(later), nameIn(request));
  assert.notEqual(nameIn(withSession(payload, SESSION.replace("6666", "7777"), GATEWAY)), nameIn(request));
});

test("isDirect: the address decides, not the name of the provider", () => {
  for (const address of ["https://api.anthropic.com", "https://api.anthropic.com/v1", "https://anthropic.com", "https://api.individual.githubcopilot.com"]) {
    assert.equal(isDirect(address), true, address);
  }
  // A host that only looks alike, and an address that cannot be read, are treated as a gateway.
  for (const address of ["http://gateway.example.com", "https://anthropic.com.example.com", "https://notanthropic.com", "http://127.0.0.1:8080/anthropic.com", ""]) {
    assert.equal(isDirect(address), false, address);
  }
});

test("withSession: any other request stays as it is", () => {
  for (const model of [undefined, { ...GATEWAY, api: "openai-responses" }, { ...GATEWAY, baseUrl: "https://api.anthropic.com" }]) {
    assert.equal(withSession({}, SESSION, model), undefined);
  }
  assert.equal(withSession({ metadata: { user_id: "own" } }, SESSION, GATEWAY), undefined);
  assert.equal(withSession({}, "made up", GATEWAY), undefined);
  for (const payload of [undefined, null, "text"]) assert.equal(withSession(payload, SESSION, GATEWAY), undefined);
  assert.ok(nameIn(withSession({ metadata: {} }, SESSION, GATEWAY)));
  assert.ok(nameIn(withSession({ metadata: null }, SESSION, GATEWAY)));
  // pi's own provider, pointed at a gateway in `models.json`.
  assert.ok(nameIn(withSession({}, SESSION, { ...GATEWAY, provider: "anthropic" } as typeof GATEWAY)));
});

test("withSmallRefresh: only the one token of a refresh is raised, to the least that billion-context leaves alone", () => {
  const payload = { max_tokens: 1, tools: [{ name: "read" }], messages: [] };
  assert.deepEqual(withSmallRefresh(payload, GATEWAY), { ...payload, max_tokens: 201 });
  assert.equal(payload.max_tokens, 1, "pi's own request is not changed");
  // The service itself needs no name, but its refreshes are raised as well.
  assert.ok(withSmallRefresh(payload, { ...GATEWAY, baseUrl: "https://api.anthropic.com" } as { api: string }));
  for (const other of [{ ...payload, max_tokens: 2 }, { ...payload, max_tokens: 32_000 }, { ...payload, tools: [] }, { max_tokens: 1 }, null, "text"]) {
    assert.equal(withSmallRefresh(other, GATEWAY), undefined);
  }
  assert.equal(withSmallRefresh(payload, { api: "openai-completions" }), undefined);
  assert.equal(withSmallRefresh(payload, undefined), undefined);
});

/** A model whose cache pi can refresh. */
const WARMABLE = { api: "anthropic-messages", reasoning: true, promptCache: { short: 300 }, compat: { forceAdaptiveThinking: true } };

test("canWarm: only where pi knows how long the cache lives and can repeat a request as it was", () => {
  assert.equal(canWarm(WARMABLE), true);
  assert.equal(canWarm({ ...WARMABLE, reasoning: false, compat: undefined }), true);
  assert.equal(canWarm({ ...WARMABLE, compat: {} }), false, "a fixed budget for thinking would change");
  assert.equal(canWarm({ ...WARMABLE, promptCache: undefined }), false);
  assert.equal(canWarm({ ...WARMABLE, api: "openai-responses" }), false);
  assert.equal(canWarm(undefined), false);
});

test("keepCache: five minutes with a refresh where pi can do that, an hour elsewhere, and never against the user", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-keep-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  /** Loads it with an environment and returns what runs one of its handlers. */
  const load = (env: Record<string, string | undefined>) => {
    const handlers = new Map<string, any>();
    keepCache({ on: (event: string, run: any) => handlers.set(event, run) } as any, env);
    return { handlers, run: (event: string, model?: object) => handlers.get(event)({}, { model }) };
  };
  const env: Record<string, string | undefined> = { [CHOOSE_VAR]: "1", [RETENTION_VAR]: "long", PI_CODING_AGENT_DIR: dir };
  const { run } = load(env);
  await run("session_start", WARMABLE);
  assert.equal(env[RETENTION_VAR], "short");
  assert.deepEqual(await run("cache_warming_decision"), { action: "warm" });
  // Another model took over.
  await run("turn_start", { ...WARMABLE, promptCache: undefined });
  assert.equal(env[RETENTION_VAR], "long");
  assert.equal(await run("cache_warming_decision"), undefined, "pi judges by itself");
  // The user switched the refresh off in pi.
  for (const [mode, kept] of [["off", "long"], ["streaming", "long"], ["idle", "short"]] as const) {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ cacheWarming: mode }));
    await run("turn_start", WARMABLE);
    assert.equal(env[RETENTION_VAR], kept, mode);
  }
  assert.equal(load({ [RETENTION_VAR]: "short" }).handlers.size, 0, "the user chose");
});

test("prepareRequests: the commander and its agents name their session and keep a refresh small", async (t) => {
  // The extension of an agent asks for its task as soon as it is loaded.
  const dir = mkdtempSync(join(tmpdir(), "dgrm-cache-"));
  const before = process.env[TASK_VAR];
  process.env[TASK_VAR] = TaskFolder.create(dir, { role: "coder", title: "made-up task", folder: dir, models: [{ model: "made/up", thinking: "off" }], since: 1 }).path;
  t.after(() => {
    if (before === undefined) delete process.env[TASK_VAR];
    else process.env[TASK_VAR] = before;
    rmSync(dir, { recursive: true, force: true });
  });
  const ctx = { model: GATEWAY, sessionManager: { getSessionId: () => SESSION } };
  /** Collects the handlers of an extension, which may only listen while it is loaded. */
  const listen = (extension: (pi: any) => void) => {
    const handlers = new Map<string, any>();
    extension(new Proxy({}, { get: (_pi, name) => (name === "on" ? (event: string, run: any) => handlers.set(event, run) : () => undefined) }));
    return handlers;
  };
  const refresh = { max_tokens: 1, tools: [{ name: "read" }] };
  for (const handlers of [listen(prepareRequests), listen(worker), load().handlers]) {
    const ask = (payload: object, model = GATEWAY) => handlers.get("before_provider_request")({ payload }, { ...ctx, model });
    assert.ok(nameIn(await ask({})));
    const small = await ask(refresh);
    assert.ok(nameIn(small));
    assert.equal(small.max_tokens, 201);
    // No name is needed there.
    assert.deepEqual(await ask(refresh, { ...GATEWAY, baseUrl: "https://api.anthropic.com" }), { ...refresh, max_tokens: 201 });
  }
  // An agent that rests and that nobody works for lets its cache go, whatever pi thinks.
  assert.deepEqual(await listen(worker).get("cache_warming_decision")({ action: "warm" }), { action: "stop" });
});
