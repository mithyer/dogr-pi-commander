// The start command, loaded by dgrm.js: claims the space of this terminal, runs pi as its commander, and gives the space back afterwards.

import { execFile, spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { constants } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findBridge, isAntigravity } from "../src/antigravity.ts";
import { CHOOSE_VAR, RETENTION_VAR } from "../src/cache.ts";
import { type Claim, claimSpace, releaseSpace } from "../src/claim.ts";
import { processRuns } from "../src/crew.ts";
import { CRASHED_VAR, OLDEST_PI, RENEWED_VAR, handOver, isSupportedPi, piArguments, toldUntested, untestedPi, withPreferred } from "../src/launch.ts";
import {
  comesBack,
  conversationFile,
  conversationsPlace,
  handoverFile,
  lastConversation,
  leaveHandover,
  rememberConversation,
  restartCommand,
  takeHandover,
  takeNew,
  withConversation,
} from "../src/resume.ts";
import { loadExtensions } from "../src/probe.ts";
import { PRESET_VAR, chosenPreset, presetFile } from "../src/preset.ts";
import { readSettings, settingsFile } from "../src/roles.ts";
import { pluginsFor } from "../src/plugins.ts";
import { openScope } from "../src/scope.ts";
import { tasksPlace } from "../src/tasks.ts";
import type { Resume, runUi } from "../src/ui/run.ts";
import { installNewest, newerPublished, update } from "../src/update.ts";
import { VERSION, newerInstalled, noteWorks, removeUnused, startProgram, useVersion, versionBefore } from "../src/version.ts";

/** Holds what pi said when it did not start with the extensions of the user, for the start without them. */
const FAILURE_VAR = "DOGR_COMMANDER_PLUGIN_FAILURE";

/** Hold, for the start after a crash of pi, why it ended, and for every later start of this process when that was, in milliseconds. */
const [CRASH_VAR, CRASHED_AT_VAR] = ["DOGR_COMMANDER_CRASH", "DOGR_COMMANDER_CRASHED_AT"];

/** How much of either reason is handed on, in characters. */
const LONGEST_FAILURE = 600;

/** How long `--check` may take from the start of this process, in milliseconds. The windows of older versions wait 30 seconds for it. */
const CHECK_WITHIN = 20_000;

/** Printed for `--help`. */
const HELP = `Usage: dgrm [--provider NAME] [--model PATTERN] [--thinking LEVEL] [--new | --session ID | --continue]
       dgrm update
       dgrm --version | --check

Starts the commander of the space this terminal is in. A space has at most one. It goes on with the last conversation it had in this
space; --new begins another one. Without a model, --session or --continue among the options it takes the first model that was set for
the commander.

In a terminal it shows a window of its own: the conversation, buttons and a box for plain text. A slash in the empty box lists its
commands: /setting has the models, the limits and the plugins of your pi that come along, and /preset switches to another
combination of models. When a newer version is out or installed, a red button there goes on with it.

update installs the newest version when there is one. A commander that runs is not touched and offers the restart itself.
--version prints the version. --check says whether everything is there to start. It has pi load the
extensions in a folder of their own, calls no model and starts no commander.

Environment:
  DOGR_DGRS               path of dgrs, when it is not found by itself
  DOGR_PI                 path of pi (default: pi)
  DOGR_COMMANDER_BACKEND  herdr or dogr-backend, when a terminal belongs to both
`;

/**
 * Runs pi with the streams of this process until it ends. This is what happens without a terminal to draw in.
 *
 * @param program - the path of pi
 * @param args - its arguments
 * @param env - variables to add to the environment
 * @returns the exit status
 */
function runPi(program: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: "inherit", env: { ...process.env, ...env } });
    // Ctrl-C goes to both processes. pi decides what it means; this one has to stay to give the space back.
    process.on("SIGINT", () => {});
    for (const signal of ["SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(code ?? 128 + (signal ? constants.signals[signal] : 0)));
  });
}

/**
 * Loads the window of the commander. Only here its packages are needed: `settings` and `--help` work without them.
 *
 * @returns the function that runs pi behind the window
 * @throws Error when the packages are not installed
 */
async function ownWindow(): Promise<typeof runUi> {
  try {
    return (await import("../src/ui/run.ts")).runUi;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
    const folder = fileURLToPath(new URL("..", import.meta.url));
    throw new Error(`The packages of the window are not installed. Run "npm install --omit=dev --ignore-scripts" in ${folder}`);
  }
}

/**
 * Makes sure that pi can be started and is new enough.
 *
 * @param within - how long it may take to tell its version, in milliseconds
 * @returns the program and what it said about its version
 * @throws Error when it is not
 */
function supportedPi(within = 20_000): { program: string; said: string } {
  const named = process.env.DOGR_PI || "pi";
  // A path counts from the present folder, but pi is also started in others. A mere name is looked for on the PATH.
  const program = named.includes("/") ? resolve(named) : named;
  const asked = spawnSync(program, ["--version"], { encoding: "utf8", timeout: within });
  if (asked.error) throw new Error(`pi cannot be started: ${asked.error.message}`);
  const said = `${asked.stdout}${asked.stderr}`;
  if (!isSupportedPi(said)) throw new Error(`pi ${OLDEST_PI} or newer is needed.`);
  return { program, said };
}

/**
 * Finds out whether the installed version would start here, with this very Node.js.
 *
 * @returns what stands against it, or undefined
 */
// TEST:renew.test.ts
function tryInstalled(): Promise<string | undefined> {
  return new Promise((resolve) =>
    execFile(process.execPath, [startProgram(), "--check"], { timeout: 30_000 }, (error, _stdout, stderr) =>
      resolve(error ? stderr.trim() || error.message : undefined),
    ),
  );
}

/**
 * Does the whole job.
 *
 * @param extra - the options from the command line
 * @returns the exit status
 */
async function main(extra: string[]): Promise<number> {
  if (extra.includes("--help") || extra.includes("-h")) {
    process.stdout.write(HELP);
    return 0;
  }
  if (extra[0] === "update") {
    if (extra.length > 1) throw new Error("update takes no options.");
    return update(process.env);
  }
  if (extra[0] === "--check") {
    const { program } = supportedPi(CHECK_WITHIN - 2_000);
    await ownWindow();
    await loadExtensions(program, process.env, CHECK_WITHIN - performance.now());
    return 0;
  }
  // Set by the start before this one when pi did not come up with the extensions of the user. It counts once.
  const failure = process.env[FAILURE_VAR];
  delete process.env[FAILURE_VAR];
  const crash = process.env[CRASH_VAR];
  const crashedAt = Number(process.env[CRASHED_AT_VAR]) || undefined;
  delete process.env[CRASH_VAR];
  delete process.env[CRASHED_AT_VAR];
  // The window takes the token of the terminal out of the environment. A newer version that takes over needs it again.
  const environment = { ...process.env };
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const settings = readSettings(settingsFile(process.env));
  // Without the extension the commander starts all the same: the switch is in the settings of its window.
  const bridge = settings.antigravity && failure === undefined ? findBridge(process.env) : undefined;
  const plugins = failure === undefined ? pluginsFor("commander", process.env).map(({ folder }) => folder) : [];
  const { fresh, options } = takeNew(extra);
  const build = (sessions: string, more: string[]) =>
    piArguments(at("../extensions/commander.ts"), at("../prompts/commander.md"), sessions, more, bridge, plugins);
  // Options that are not allowed are refused here, before anything is claimed. Where the conversations go depends on the space.
  build("", options);

  // Everything that can be refused is checked before the claim, so that a refusal leaves nothing behind.
  const { program, said } = supportedPi();
  // Without a terminal pi runs with its own streams: there is nothing to tell the terminal and no way to ask pi for its session.
  const run: typeof runUi = process.stdin.isTTY && process.stdout.isTTY ? await ownWindow() : runPi;

  const scope = await openScope(process.env);
  const tasks = tasksPlace(process.env, scope.key);
  // Which preset of models counts depends on the space.
  const preset = presetFile(tasks);
  const { roles } = readSettings(settingsFile(process.env), chosenPreset(preset));
  // The preferred model is added before the last conversation: going on with that one does not mean to keep its model.
  const chosen = withPreferred(options, roles.commander.find((choice) => bridge || !isAntigravity(choice)));
  // Only the window writes its open question. The claim tells where, so the folder has to be there before.
  // Like the window it needs the package that draws, which may be missing, so it is not loaded before.
  const folder = run === runPi ? undefined : (await import("../src/phone.ts")).askFolder(tasks);
  const mine: Claim = { terminal: scope.terminal, pid: process.pid, token: randomUUID(), since: Date.now(), ...(folder ? { folder } : {}) };
  // Both must be gone before a claim counts as left behind: a terminal id can be used again, and so can a process id.
  await claimSpace(
    scope.claimDoc(),
    mine,
    // The time tells a commander from a later program with the same process id, as after a restart of the computer.
    async (holder) => processRuns(holder.pid, holder.since) && (await scope.terminalExists(holder.terminal)),
  );
  const leave = useVersion();
  let renewing = false;
  /** What is added to the environment of the process that takes over. */
  const added: NodeJS.ProcessEnv = crashedAt ? { [CRASHED_AT_VAR]: String(crashedAt) } : {};
  let status: number;
  try {
    // The older versions stay until pi has answered: when this one does not start, they are all that is left to work with.
    const untested = run === runPi ? undefined : untestedPi(said, tasks);
    const works = () => {
      if (untested) toldUntested(untested, tasks);
      noteWorks();
      removeUnused(processRuns);
    };
    const file = conversationFile(process.env, scope.key);
    const handover = handoverFile(process.env, scope.key);
    const left = takeHandover(handover);
    const sessions = conversationsPlace(process.env, scope.key);
    // Made here, because what was said is for this user alone and pi would make the folder readable for everybody.
    mkdirSync(sessions, { recursive: true, mode: 0o700 });
    const args = build(sessions, withConversation(chosen, fresh ? undefined : lastConversation(file)));
    const resume: Resume = {
      argv: restartCommand(startProgram(), options),
      remember: (session) => rememberConversation(file, session),
      conversations: sessions,
      draft: left?.draft,
      newer: newerInstalled,
      published: () => newerPublished(process.env),
      install: () => installNewest(process.env),
      tryNewer: tryInstalled,
      renew: (draft) => {
        leaveHandover(handover, draft);
        renewing = true;
      },
      works,
      unstarted: () => {
        const before = versionBefore();
        if (before) process.stderr.write(`dgrm ${VERSION} did not start. The version before is still there: ${join(before, "bin", "dgrm.js")}\n`);
      },
      crashed: (why, draft) => {
        if (!comesBack(crashedAt)) {
          process.stderr.write(`pi ended unexpectedly twice within ten minutes, so the commander stays closed. Start it again with dgrm.\n${why}\n`);
          return;
        }
        try {
          leaveHandover(handover, draft);
        } catch (error) {
          // Without that file the next one would not go on with the work.
          process.stderr.write(`pi ended unexpectedly, and the commander could not be started again: ${(error as Error).message}\n${why}\n`);
          return;
        }
        added[CRASH_VAR] = why.slice(0, LONGEST_FAILURE);
        added[CRASHED_AT_VAR] = String(Date.now());
        renewing = true;
      },
      crash,
      failure,
      untested,
      ...(bridge || plugins.length
        ? {
            without: (why, draft) => {
              // Without a text there is nothing to hand over, and this start stays what it was: one that begins no work.
              if (left || draft) leaveHandover(handover, draft);
              added[FAILURE_VAR] = why.slice(0, LONGEST_FAILURE);
              if (crash !== undefined) added[CRASH_VAR] = crash;
              renewing = true;
            },
          }
        : {}),
    };
    const env = {
      ...handOver(scope.home, mine.token),
      ...bridge?.env,
      [PRESET_VAR]: preset,
      ...(left?.renewed ? { [RENEWED_VAR]: "1", ...(crash === undefined ? {} : { [CRASHED_VAR]: "1" }) } : {}),
      // The commander waits for its agents and for the user, mostly longer than the five minutes that are usual. An hour is the safe
      // choice; its extension takes five minutes where pi can refresh the cache (see `keepCache`). An agent works without such breaks,
      // and for it the higher price of writing would not pay; these variables do not reach it.
      ...(process.env[RETENTION_VAR] ? {} : { [RETENTION_VAR]: "long", [CHOOSE_VAR]: "1" }),
    };
    status = await run(program, args, env, undefined, resume, tasks, folder ? { folder, token: mine.token } : undefined);
    // Without the window nobody sees the first answer.
    if (run === runPi && status === 0) works();
  } finally {
    leave();
    await releaseSpace(scope.claimDoc(), mine.token).catch((error: Error) => {
      // Not fatal: the next commander sees that this process is gone and takes the space over.
      process.stderr.write(`dgrm: the space was not given back: ${error.message}\n`);
    });
  }
  // The process stays and becomes the newer version, so the terminal and whoever started this command notice nothing.
  if (renewing) process.execve!(process.execPath, [process.execPath, ...restartCommand(startProgram(), options)], { ...environment, ...added });
  return status;
}

main(process.argv.slice(2)).then(
  (status) => {
    process.exitCode = status;
  },
  (error: Error) => {
    process.stderr.write(`dgrm: ${error.message}\n`);
    process.exitCode = 1;
  },
);
