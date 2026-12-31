// Whether pi loads our two extensions here. `dgrm --check` asks this before a newer version takes over and before one is released.

import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Env } from "./backend.ts";
import { STOP_ALL, agentCommand, piArguments } from "./launch.ts";
import { TaskFolder, tasksPlace } from "./tasks.ts";
import { forgetUser } from "./version.ts";

/** The time between two looks for the note of the worker extension, in milliseconds. */
const LOOK_EVERY = 50;

/** How long a pi gets to end by itself, in milliseconds. */
const END_WITHIN = 1000;

/** How many of the last lines of a pi that failed are told. */
const TOLD_LINES = 3;

/** The model that both are started with. Nothing is said to them, so it is never called; the address leads nowhere. */
const MODEL = { provider: "check", id: "none" };

/** A pi on trial. */
interface Trial {
  /** What it is called when it fails. */
  name: string;
  /** The program and its arguments. */
  command: string[];
  /** Tells from a line that pi wrote, or from its files when there is none, whether the extension is there. */
  works(line?: string): boolean;
}

/**
 * Ends a pi and waits until it is gone, so that nothing is written into its folder any more.
 *
 * @param child - the process
 */
async function end(child: ChildProcess): Promise<void> {
  // A `pi` that is a script may have started the real one beside it. That one ends when nobody can tell it anything any more.
  child.stdin?.end();
  if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    await new Promise<void>((resolve) => {
      const late = setTimeout(() => (child.kill("SIGKILL"), resolve()), END_WITHIN);
      child.once("exit", () => (clearTimeout(late), resolve()));
      child.kill();
    });
  }
  for (const pipe of [child.stdout, child.stderr]) pipe?.destroy();
  child.unref();
}

/**
 * Starts one pi and waits until its extension shows that it works.
 *
 * @param trial - what to start
 * @param cwd - the folder it works in
 * @param env - its whole environment
 * @param within - how long it may take, in milliseconds
 * @throws Error when it ends, takes too long or lacks the extension
 */
async function attempt(trial: Trial, cwd: string, env: NodeJS.ProcessEnv, within: number): Promise<void> {
  const [program, ...args] = trial.command;
  const child = spawn(program!, [...args, "--mode", "rpc"], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  let [written, said] = ["", ""];
  let look: NodeJS.Timeout | undefined;
  let limit: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = (why: string) => reject(new Error([`pi did not load the ${trial.name}: ${why}`, ...said.trim().split("\n").slice(-TOLD_LINES)].join("\n").trim()));
      const check = (line?: string) => {
        try {
          if (trial.works(line)) resolve();
        } catch (error) {
          fail((error as Error).message);
        }
      };
      child.on("error", (error) => fail(error.message));
      child.on("close", (code, signal) => fail(`it ended with ${code ?? signal}.`));
      child.stdin.on("error", () => {});
      child.stderr.on("data", (part) => (said += part));
      child.stdout.on("data", (part) => {
        const lines = (written + part).split("\n");
        written = lines.pop()!;
        lines.forEach((line) => check(line));
      });
      child.stdin.write(`${JSON.stringify({ type: "get_commands" })}\n`);
      look = setInterval(check, LOOK_EVERY);
      limit = setTimeout(() => fail("it took too long."), Math.max(within, 0));
    });
  } finally {
    clearInterval(look);
    clearTimeout(limit);
    await end(child);
  }
}

/**
 * Has the real pi load the extension of the commander and that of its agents, each in a process of its own and both at once. pi does it
 * and not this program, because only pi has the packages that they import. No model is called, no space is opened, and everything pi
 * writes goes into a folder that is removed afterwards. Nothing of the user comes along: a broken plugin is no fault of this version.
 *
 * @param pi - the program pi
 * @param env - the environment
 * @param within - how long it may take, in milliseconds
 * @throws Error when one of the two is not loaded, with what pi said about it
 */
// TEST:probe.test.ts
export async function loadExtensions(pi: string, env: Env, within: number): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-check-"));
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  try {
    const agentDir = join(dir, "pi");
    mkdirSync(agentDir);
    const provider = { baseUrl: "http://127.0.0.1:9", api: "openai-completions", apiKey: "none", models: [{ id: MODEL.id }] };
    writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { [MODEL.provider]: provider } }));
    // Without what a start of the commander hands over, its extension opens no space and so asks no backend.
    const kept = Object.entries(env).filter(([name]) => !name.startsWith("DOGR_COMMANDER_") && name !== "OSC7577_TOKEN");
    const places = { PI_CODING_AGENT_DIR: agentDir, XDG_STATE_HOME: join(dir, "state"), DOGR_COMMANDER_CONFIG: join(dir, "settings.json") };
    const own = { ...Object.fromEntries(kept), ...places, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" };
    const choice = { model: `${MODEL.provider}/${MODEL.id}` };
    const folder = TaskFolder.create(tasksPlace(own, "check"), { role: "coder", title: "check", folder: dir, models: [choice], since: Date.now() });
    const started = () => folder.notes().find((note) => note.kind === "started");
    const commander: Trial = {
      name: "extension of the commander",
      command: [pi, ...piArguments(at("../extensions/commander.ts"), at("../prompts/commander.md"), join(dir, "sessions"), ["--model", choice.model])],
      works: (line) => {
        if (!line?.includes('"get_commands"')) return false;
        const { command, data } = JSON.parse(line);
        if (command !== "get_commands") return false;
        if (!data?.commands?.some(({ name }: { name: string }) => name === STOP_ALL)) throw new Error(`its command ${STOP_ALL} is missing.`);
        return true;
      },
    };
    const worker: Trial = {
      name: "extension of the agents",
      command: agentCommand({ pi, extension: at("../extensions/worker.ts"), prompts: [at("../prompts/agent.md")], role: "coder", task: folder.path, choice }, own),
      works: () => started() !== undefined,
    };
    const results = await Promise.allSettled([commander, worker].map((trial) => attempt(trial, dir, own, within)));
    // The agent noted that it uses this version; it could not take that back when it was ended.
    const note = started();
    if (note?.kind === "started" && note.pid) forgetUser(note.pid);
    const failures = results.flatMap((result) => (result.status === "rejected" ? [(result.reason as Error).message] : []));
    if (failures.length) throw new Error(failures.join("\n"));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
