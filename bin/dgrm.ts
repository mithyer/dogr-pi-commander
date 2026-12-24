// The start command, loaded by dgrm.js: claims the space of this terminal, runs pi as its commander, and gives the space back afterwards.

import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { constants } from "node:os";
import { fileURLToPath } from "node:url";
import { type Claim, claimSpace, releaseSpace } from "../src/claim.ts";
import { processRuns } from "../src/crew.ts";
import { OLDEST_PI, handOver, isSupportedPi, piArguments, withPreferred } from "../src/launch.ts";
import { LEVELS, labelOf, listedModels, readSettings, settingsFile, writeSettings } from "../src/roles.ts";
import { openScope } from "../src/scope.ts";

/** Printed for `--help`. */
const HELP = `Usage: dgrm [--provider NAME] [--model PATTERN] [--thinking LEVEL] [--session ID | --continue]
       dgrm settings
       dgrm settings set

Starts the commander of the space this terminal is in. A space has at most one. Without a model or a session among the options it takes
the first model that was set for the commander in the settings of Dogr Desktop.

In a terminal it shows a window of its own: the conversation, buttons and a box for plain text. There are no commands in it.

"settings" prints the templates, the places of each role, the limits and the models to choose from, as JSON for other programs;
"settings set" reads a change from its input: "template" (a new or changed one), "removeTemplate", "roles" or "limits". Dogr Desktop
uses both. They work outside of a space, too.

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
async function ownWindow(): Promise<typeof runPi> {
  try {
    return (await import("../src/ui/run.ts")).runUi;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
    const folder = fileURLToPath(new URL("..", import.meta.url));
    throw new Error(`The packages of the window are not installed. Run "npm install --omit=dev --ignore-scripts" in ${folder}`);
  }
}

/**
 * Prints the settings as JSON, after it changed them when that is wanted.
 *
 * @param words - what follows `settings` on the command line
 */
// TEST:settings.test.ts
function settings(words: string[]): void {
  if (words.length > 1 || (words[0] !== undefined && words[0] !== "set")) throw new Error('After "settings" only "set" may follow.');
  const file = settingsFile(process.env);
  const found = words[0] ? writeSettings(file, JSON.parse(readFileSync(0, "utf8"))) : readSettings(file);
  // Without the extensions of the user, like the commander and its agents: a model that only an extension brings would fail there.
  const asked = spawnSync(process.env.DOGR_PI || "pi", ["-ne", "--list-models"], { encoding: "utf8", timeout: 20_000 });
  const models = listedModels(asked.stdout ?? "");
  // Without a list the page of Dogr Desktop could not say why nothing can be chosen.
  const modelsProblem = models.length ? undefined : whyNoModels(asked);
  // The shape of the file, plus the names that are shown: Dogr Desktop does not make them up itself.
  const templates = found.templates.map((template) => ({ ...template, label: labelOf(template, found.templates) }));
  const answer = { templates, roles: found.slots, limits: found.limits, levels: LEVELS, models, modelsProblem };
  process.stdout.write(`${JSON.stringify({ schema: "dogr-pi-commander.settings/2", ...answer })}\n`);
}

/**
 * Says why `pi --list-models` gave no list.
 *
 * @param asked - how pi ran
 * @returns that pi did not start or ran out of time, else the last line it wrote, else how it ended
 */
// TEST:settings.test.ts[print: says why there is no list of models]
function whyNoModels(asked: SpawnSyncReturns<string>): string {
  const lastLine = (text: string | null) => text?.trim().split("\n").at(-1)?.trim();
  return asked.error?.message || lastLine(asked.stderr) || lastLine(asked.stdout) || `pi ended with status ${asked.status ?? asked.signal}`;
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
  if (extra[0] === "settings") {
    settings(extra.slice(1));
    return 0;
  }
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const [preferred] = readSettings(settingsFile(process.env)).roles.commander;
  const args = piArguments(at("../extensions/commander.ts"), at("../prompts/commander.md"), withPreferred(extra, preferred));

  // Everything that can be refused is checked before the claim, so that a refusal leaves nothing behind.
  const program = process.env.DOGR_PI || "pi";
  const asked = spawnSync(program, ["--version"], { encoding: "utf8", timeout: 20_000 });
  if (asked.error) throw new Error(`pi cannot be started: ${asked.error.message}`);
  if (!isSupportedPi(`${asked.stdout}${asked.stderr}`)) throw new Error(`pi ${OLDEST_PI} or newer is needed.`);
  const run = process.stdin.isTTY && process.stdout.isTTY ? await ownWindow() : runPi;

  const scope = await openScope(process.env);
  const mine: Claim = { terminal: scope.terminal, pid: process.pid, token: randomUUID(), since: Date.now() };
  // Both must be gone before a claim counts as left behind: a terminal id can be used again, and so can a process id.
  await claimSpace(
    scope.claimDoc(),
    mine,
    async (holder) => processRuns(holder.pid) && (await scope.terminalExists(holder.terminal)),
  );
  try {
    return await run(program, args, handOver(scope.home, mine.token));
  } finally {
    await releaseSpace(scope.claimDoc(), mine.token).catch((error: Error) => {
      // Not fatal: the next commander sees that this process is gone and takes the space over.
      process.stderr.write(`dgrm: the space was not given back: ${error.message}\n`);
    });
  }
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
