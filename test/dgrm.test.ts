// Runs the real start command with stand-ins for dgrs and pi.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Env } from "../src/backend.ts";
import { conversationFile, conversationsPlace, rememberConversation } from "../src/resume.ts";
import { openScope } from "../src/scope.ts";
import { VERSION } from "../src/version.ts";
import { type Rig, rig } from "./fixture.ts";

/** Starts dgrm and collects what it says until it ends. */
function start(env: Env, args: string[] = []) {
  const program = fileURLToPath(new URL("../bin/dgrm.js", import.meta.url));
  // Without a file of its own a test would read the settings of the person who runs it.
  const child = spawn(process.execPath, [program, ...args], { env: { DOGR_COMMANDER_CONFIG: "/nowhere/settings.json", ...env } as NodeJS.ProcessEnv });
  let said = "";
  child.stdout.on("data", (data) => (said += data));
  child.stderr.on("data", (data) => (said += data));
  const ended = new Promise<{ code: number | null; said: string }>((resolve) =>
    child.on("close", (code) => resolve({ code, said })),
  );
  return { child, ended };
}

/** Waits until the stand-in for pi runs and returns what it noted. */
async function piOf({ dir }: Rig): Promise<any> {
  for (let i = 0; i < 500 && !existsSync(join(dir, "pi.json")); i++) await sleep(20);
  return JSON.parse(readFileSync(join(dir, "pi.json"), "utf8"));
}

/** Who holds the space according to the document. */
const holder = ({ dir }: Rig) =>
  JSON.parse(readFileSync(join(dir, "doc-dogr-pi-commander.json"), "utf8")).value.spaces["sp-home"] ?? null;

test("dgrm: claims the space, starts pi locked down, refuses a second one, and gives the space back", async () => {
  const r = rig();
  try {
    const first = start(r.env, ["--model", "made/up"]);
    const pi = await piOf(r);
    assert.deepEqual(pi.args.slice(0, 7), ["-ne", "-ns", "-nbt", "--no-mcp", "--no-approve", "--no-prompt-templates", "-e"]);
    assert.deepEqual(pi.args.slice(-2), ["--model", "made/up"]);
    // The commander's conversations stay out of pi's usual folder, where a plain `pi --continue` would pick them up.
    const { key } = await openScope(r.env);
    assert.equal(pi.args[pi.args.indexOf("--session-dir") + 1], conversationsPlace(r.env, key));
    assert.deepEqual([pi.machine, pi.space], ["local", "sp-home"]);
    assert.equal(holder(r).token, pi.token);
    assert.equal("folder" in holder(r), false, "without a window no question is written for the phone");
    assert.equal(pi.cache, "long", "its cache outlasts the time it waits for an agent");

    const second = await start({ ...r.env, HC_TERMINAL_ID: "t2" }).ended;
    assert.equal(second.code, 1);
    assert.match(second.said, /already has a commander, in terminal t1/);

    writeFileSync(join(r.dir, "stop"), "7");
    assert.equal((await first.ended).code, 7);
    assert.equal(holder(r), null);
  } finally {
    writeFileSync(join(r.dir, "stop"), "0");
    r.remove();
  }
});

test("dgrm: takes over after a commander that was killed", async () => {
  const r = rig();
  try {
    const settings = join(r.dir, "settings.json");
    writeFileSync(settings, JSON.stringify({ templates: [{ id: "m1", model: "a/first" }, { id: "m2", model: "a/second" }], roles: { commander: { main: "m1", backup: "m2" } } }));
    const first = start({ ...r.env, DOGR_COMMANDER_CONFIG: settings, PI_CACHE_RETENTION: "short" });
    const pi = await piOf(r);
    assert.deepEqual(pi.args.slice(-2), ["--model", "a/first"]);
    assert.equal(pi.cache, "short", "what the user set stays");
    first.child.kill("SIGKILL");
    writeFileSync(join(r.dir, "stop"), "0");
    await first.ended;
    assert.equal(holder(r).token, pi.token);
    assert.equal((await start({ ...r.env, HC_TERMINAL_ID: "t2" }).ended).code, 0);
    assert.equal(holder(r), null);
  } finally {
    r.remove();
  }
});

test("dgrm: a refusal leaves no claim behind", async () => {
  const r = rig();
  try {
    const old = await start({ ...r.env, FAKE_PI_VERSION: "1.10.0" }).ended;
    assert.match(old.said, /1\.11\.0 or newer/);
    assert.match((await start({ ...r.env, FAKE_PI_VERSION: "1.10.0" }, ["--check"]).ended).said, /1\.11\.0 or newer/);
    assert.deepEqual(await start(r.env, ["--check"]).ended, { code: 0, said: "" });
    assert.match((await start(r.env, ["--tools", "bash"]).ended).said, /not allowed/);
    assert.match((await start({ ...r.env, HC_TERMINAL_ID: "t5" }).ended).said, /no space/);
    assert.equal(existsSync(join(r.dir, "doc-dogr-pi-commander.json")), false);
  } finally {
    r.remove();
  }
});

test("old Node.js: one line says what is needed and which program was found", () => {
  const program = fileURLToPath(new URL("../bin/dgrm.js", import.meta.url));
  for (const [version, works] of [["v18.12.1", false], ["v22.18.9", false], ["v22.19.0", true], ["v30.0.0", true]] as const) {
    const pretend = `data:text/javascript,Object.defineProperty(process, "version", { value: "${version}" })`;
    const { status, stdout, stderr } = spawnSync(process.execPath, ["--import", pretend, program, "--help"], { encoding: "utf8" });
    assert.equal(status, works ? 0 : 1, version);
    // The version is told in any case: Dogr Desktop compares it.
    const asked = spawnSync(process.execPath, ["--import", pretend, program, "--version"], { encoding: "utf8" });
    assert.deepEqual([asked.status, asked.stdout], [0, `dgrm ${VERSION}\n`]);
    if (works) assert.match(stdout, /^Usage: dgrm/);
    else assert.equal(stderr, `dgrm: Node.js 22.19.0 or newer is needed, but ${process.execPath} is ${version}.\n`);
  }
});

test("old Node.js: the last part of the version counts too", (t) => {
  // A copy whose package.json asks for a patch release, which the real one does not do yet.
  const dir = mkdtempSync(join(tmpdir(), "dgrm-version-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "bin"));
  copyFileSync(fileURLToPath(new URL("../bin/dgrm.js", import.meta.url)), join(dir, "bin", "dgrm.js"));
  writeFileSync(join(dir, "bin", "dgrm.ts"), 'console.log("ran");\n');
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module", engines: { node: ">=22.19.2" } }));
  for (const [version, works] of [["v22.19.1", false], ["v22.19.2", true], ["v22.20.0", true], ["v21.99.99", false]] as const) {
    const pretend = `data:text/javascript,Object.defineProperty(process, "version", { value: "${version}" })`;
    const { status } = spawnSync(process.execPath, ["--import", pretend, join(dir, "bin", "dgrm.js")], { encoding: "utf8" });
    assert.equal(status, works ? 0 : 1, version);
  }
});

test("dgrm: goes on with the last conversation of the space, unless a new one is wanted", async () => {
  const r = rig();
  const env = { ...r.env, XDG_STATE_HOME: join(r.dir, "state") };
  try {
    writeFileSync(join(r.dir, "stop"), "0");
    const run = async (args: string[] = []) => {
      rmSync(join(r.dir, "pi.json"), { force: true });
      assert.equal((await start(env, args).ended).code, 0);
      return (await piOf(r)).args as string[];
    };
    assert.ok(!(await run()).includes("--session"), "nothing to go on with yet");

    // The window remembers the session; without a terminal the test does it in its place.
    const { key } = await openScope(env);
    const session = join(r.dir, "one.jsonl");
    writeFileSync(session, `${JSON.stringify({ type: "session", version: 3, id: "made-up", cwd: r.dir })}\n`);
    rememberConversation(conversationFile(env, key), session);

    assert.deepEqual((await run()).slice(-2), ["--session", session]);
    const fresh = await run(["--new"]);
    assert.ok(!fresh.includes("--session") && !fresh.includes("--new"));

    const refused = await start(env, ["--new", "--continue"]).ended;
    assert.equal(refused.code, 1);
    assert.match(refused.said, /--new and --continue cannot be used together/);
  } finally {
    r.remove();
  }
});
