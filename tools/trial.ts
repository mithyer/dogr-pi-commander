// Starts a trial of this checkout with real models, in a throw-away repository, for the user and by the user alone:
//
//   node tools/trial.ts             checks the space, makes the trial, says what to do, and starts dgrm after Enter
//   node tools/trial.ts --dry-run   the same without starting dgrm
//   node tools/trial.ts --remove FOLDER
//
// Everything lies in one new folder in the home folder. What cannot lie there has the unique name of that folder in its own: the worktrees,
// which dgrm puts into ~/.dogr/worktrees, and what pi keeps of the conversations of the agents. Removal takes these and nothing else.
// TEST:trial.test.ts

import { execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { constants, homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import type { Env } from "../src/backend.ts";
import { sessionsFolder, usualAgentDir } from "../src/conversation.ts";
import { processRuns } from "../src/crew.ts";
import { neighbors } from "../src/neighbors.ts";
import { settingsFile } from "../src/roles.ts";
import { openScope } from "../src/scope.ts";
import { TASK_VAR } from "../src/tasks.ts";

/** The checkout this script lies in; its dgrm is the one that is tried. */
const CHECKOUT = fileURLToPath(new URL("..", import.meta.url));

/** How the folder of a trial is named: this and six characters that `mkdtemp` makes up. */
const NAME = "dgrm-trial-";

/** The file that marks the folder of a trial. */
const MARK = "trial.json";

/** The settings that do not come along: nothing is allowed for good in a trial, and no question is answered without the user. */
const LEFT_OUT = ["allowed", "allowedCommands", "allowedFolders", "unattended"];

/** The files of the throw-away repository. Both goals have to change the one line with the list in `src/menu.js`. */
const FILES: Record<string, string> = {
  "README.md": "# Words\n\nA tiny program for trying dgrm. `node src/menu.js upper hello` prints HELLO.\n",
  "AGENTS.md": "# Rules\n\n- Every command has a file of its own in `src/`, stands in the list in `src/menu.js`, and has a test in `test/`.\n- Run `npm test` before you commit. No dependencies.\n",
  "package.json": `${JSON.stringify({ name: "words", version: "0.0.1", private: true, type: "module", scripts: { test: "node --test" } }, undefined, 2)}\n`,
  "src/upper.js": "/** Makes every letter a capital one. */\nexport const upper = (text) => text.toUpperCase();\n",
  "src/menu.js": [
    'import { upper } from "./upper.js";',
    "",
    "/** Every command by its name, in one line. */",
    "export const commands = { upper };",
    "",
    "const [name, ...words] = process.argv.slice(2);",
    'if (name) console.log(commands[name]?.(words.join(" ")) ?? `There is no command ${name}.`);',
    "",
  ].join("\n"),
  "test/upper.test.js": 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { commands } from "../src/menu.js";\n\ntest("upper", () => assert.equal(commands.upper("hello"), "HELLO"));\n',
};

/** The two goals, to be given one after the other. */
const GOALS = [
  "Add a command `reverse` that prints the text backwards, with a test. Do it on a branch of its own, have it checked by a debugger, and then bring it into main.",
  "Independent of that, and at the same time: add a command `count` that prints how many words the text has, with a test. Also on a branch of its own, checked by a debugger, and then into main.",
];

/** What this trial is to show. */
const WATCH = [
  "After the second goal the commander has two threads, t1 and t2 (ask it \"how do the threads stand?\"), and the first one goes on.",
  "Each thread writes in a place of its own. The second one gets a worktree, and you may be asked about it.",
  "Each branch is checked by a debugger before it lands.",
  'A question with the title "Landing, passed by a debugger" appears only when exactly these commits were checked. Otherwise the title is "Landing" and it says that it waits for you.',
  "Both goals change one line of src/menu.js. After the first landing the second thread has to bring main in, solve the conflict and be checked again.",
  "In the end main has both commands, `npm test` passes there, and no thread is open. Nothing is pushed; there is no remote.",
  "Write down with the time whatever is slow, asks twice, waits for nothing, or that you do not understand. With the default limit of three agents, one may be closed to make room.",
];

/** Where the parts of a trial are. */
interface Places {
  /** The folder with everything. */
  root: string;
  /** The repository. It has the name of the trial, because the folder of its worktrees is named after it. */
  repo: string;
  /** What dgrm uses as the state folder: tasks, notes, threads and the conversations. */
  state: string;
  /** The settings of dgrm. */
  settings: string;
  /** The text with the goals and the notes. */
  text: string;
  /** Where dgrm puts the worktrees of the repository. */
  trees: string;
}

/**
 * Names the places of a trial. They follow from the folder alone, so that no file can make a removal take something else.
 *
 * @param root - the folder of the trial
 * @param env - the environment
 * @returns the places
 */
const placesOf = (root: string, env: Env): Places => ({
  root,
  repo: join(root, basename(root)),
  state: join(root, "state"),
  settings: join(root, "settings.json"),
  text: join(root, "GOALS.txt"),
  // By its real name, as pi names the folders it works in.
  trees: join(realpathSync(env.HOME || homedir()), ".dogr", "worktrees", basename(root)),
});

/** Leaves out what could send git to another repository. */
const withoutGit = (env: Env): Env => Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("GIT_")));

/** Runs git in a folder and returns what it printed. */
const git = (folder: string, env: Env, ...words: string[]): string =>
  execFileSync("git", ["-C", folder, ...words], { env: withoutGit(env) as NodeJS.ProcessEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/**
 * Makes sure that this terminal is alone in a space, so that no other commander, agent or work of the user is in reach.
 *
 * @param env - the environment
 * @returns the name of the space
 * @throws Error when it is not, or outside of a backend
 */
// TEST:trial.test.ts[space]
async function emptySpace(env: Env): Promise<string> {
  const { name, panes } = await (await openScope(env)).status();
  if (panes.length > 1) throw new Error(`The space "${name}" has ${panes.length - 1} other pane(s). Open a new space in Dogr Desktop and run this in its only pane.`);
  return name;
}

/**
 * Makes the folder of a trial with its repository and its settings.
 *
 * @param env - the environment
 * @returns its places
 */
// TEST:trial.test.ts[dry run]
function make(env: Env): Places {
  // Read first: when that fails nothing was made yet. The file names models and holds no login; those stay where pi has them.
  const own = settingsFile(env);
  const settings = existsSync(own) ? JSON.parse(readFileSync(own, "utf8")) : {};
  const at = placesOf(mkdtempSync(join(realpathSync(env.HOME || homedir()), NAME)), env);
  if (existsSync(at.trees)) throw new Error(`${at.trees} is there already. Run this again; it takes another name.`);
  writeFileSync(at.settings, `${JSON.stringify(Object.fromEntries(Object.entries(settings).filter(([key]) => !LEFT_OUT.includes(key))), undefined, 2)}\n`);
  mkdirSync(at.state, { mode: 0o700 });
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(at.repo, file)), { recursive: true });
    writeFileSync(join(at.repo, file), text);
  }
  git(at.repo, env, "init", "--quiet", "-b", "main");
  // A made-up person, no signing and no hooks of the user: nobody is asked for a key, and no name gets into the records.
  const config = { "user.name": "dgrm trial", "user.email": "trial@example.invalid", "commit.gpgsign": "false", "tag.gpgsign": "false", "core.hooksPath": ".git/hooks" };
  for (const [key, value] of Object.entries(config)) git(at.repo, env, "config", key, value);
  git(at.repo, env, "add", "-A");
  git(at.repo, env, "commit", "--quiet", "-m", "feat: a program with one command");
  note(at, { checkout: CHECKOUT, branch: git(CHECKOUT, env, "rev-parse", "--abbrev-ref", "HEAD"), commit: git(CHECKOUT, env, "rev-parse", "HEAD"), made: Date.now() });
  return at;
}

/** Adds to what the marking file of a trial says. */
function note({ root }: Places, more: object): void {
  const file = join(root, MARK);
  writeFileSync(file, `${JSON.stringify({ ...(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}), ...more }, undefined, 2)}\n`);
}

/** Writes the command that removes a trial. */
const removal = ({ root }: Places): string => `node ${JSON.stringify(fileURLToPath(import.meta.url))} --remove ${JSON.stringify(root)}`;

/** Writes everything the user has to know. */
const guide = (at: Places): string =>
  [
    `The trial is in ${at.root}`,
    `  repository: ${at.repo}`,
    `  settings of dgrm, a copy of yours without what you allowed for good and without automatic answers: ${at.settings}`,
    `  records, for a debugger to read afterwards: ${at.state}`,
    `  this text: ${at.text}`,
    "",
    "It uses your real models and logins, so it costs quota. Leave this checkout on its branch and unchanged until the trial is over.",
    "",
    ...GOALS.flatMap((goal, i) => [`Goal ${i + 1}${i ? ", as soon as an agent works on the first one" : ""}:`, "", goal, ""]),
    "What to look out for:",
    ...WATCH.map((line) => `- ${line}`),
    "",
    "To remove everything, once nobody has to read the records any more: /stop interrupts the agents and Ctrl+D leaves dgrm; close the panes of its agents, then",
    "",
    `  ${removal(at)}`,
    "",
  ].join("\n");

/**
 * Builds the environment of the dgrm that is tried: its own settings and state folder, and nothing of another commander.
 *
 * @param at - the places of the trial
 * @param env - the environment of the user
 * @returns the variables
 */
// TEST:trial.test.ts[start]
function environment(at: Places, env: Env): Env {
  const kept = Object.entries(withoutGit(env)).filter(([name]) => !name.startsWith("DOGR_COMMANDER_") || name === "DOGR_COMMANDER_BACKEND");
  // Without the look for versions nothing offers an update.
  return { ...Object.fromEntries(kept), XDG_STATE_HOME: at.state, DOGR_COMMANDER_CONFIG: at.settings, PI_SKIP_VERSION_CHECK: "1" };
}

/**
 * Runs the dgrm of this checkout until it ends.
 *
 * @param at - the places of the trial
 * @param env - the environment of the user
 * @returns its exit status
 */
function run(at: Places, env: Env): Promise<number> {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, [join(CHECKOUT, "bin", "dgrm.js")], { cwd: at.repo, env: environment(at, env) as NodeJS.ProcessEnv, stdio: "inherit" });
    // dgrm decides what Ctrl-C means.
    process.on("SIGINT", () => {});
    for (const signal of ["SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
    if (child.pid) note(at, { pid: child.pid, started: Date.now() });
    child.on("error", failed);
    child.on("exit", (code, signal) => done(code ?? 128 + (signal ? constants.signals[signal] : 0)));
  });
}

/**
 * Removes a trial: its folder, its worktrees, and what pi kept of the conversations of its agents.
 *
 * @param folder - the folder of the trial
 * @param env - the environment
 * @returns what was removed
 * @throws Error when this script did not make the folder, or while somebody works there
 */
// TEST:trial.test.ts[remove]
function remove(folder: string, env: Env): string[] {
  const root = resolve(folder);
  const isTrial = /^dgrm-trial-[A-Za-z0-9]{6}$/.test(basename(root)) && existsSync(join(root, MARK)) && realpathSync(root) === root;
  if (!isTrial) throw new Error(`${root} is not the folder of a trial. Name it as it was printed.`);
  const at = placesOf(root, env);
  const { pid, started } = JSON.parse(readFileSync(join(root, MARK), "utf8"));
  if (typeof pid === "number" && processRuns(pid, started)) throw new Error("The commander of this trial still runs. Leave it first.");
  const open = neighbors({ XDG_STATE_HOME: at.state }, "none");
  if (open.length) throw new Error(`Agents of this trial are still open: ${open.map(({ agent }) => agent.task).join(", ")}. Close their panes first.`);

  /** The folder in which pi keeps the conversations of a folder, without the two strokes at its end. */
  const sessions = (of: string) => sessionsFolder(env.PI_CODING_AGENT_DIR || usualAgentDir(env.HOME || homedir()), of).slice(0, -2);
  const all = dirname(sessions(root));
  // The name of the trial is in each of them, followed by a stroke: the end of the path, or what lies below it.
  const ours = [basename(sessions(root)), basename(sessions(at.trees))];
  const kept = existsSync(all) ? readdirSync(all).filter((name) => ours.some((one) => name.startsWith(`${one}-`))) : [];
  const gone = [...kept.map((name) => join(all, name)), at.trees, root].filter((path) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory());
  for (const path of gone) rmSync(path, { recursive: true, force: true });
  return gone;
}

/**
 * Does the whole job.
 *
 * @param args - the words of the command line
 * @param env - the environment
 * @returns the exit status
 */
async function main(args: string[], env: Env): Promise<number> {
  // Agents may not start a commander, and one inside of another commander would be the second in its space.
  if (env[TASK_VAR] || env.DOGR_COMMANDER_TOKEN) throw new Error("This is for the user alone. An agent or a commander does not start a trial.");
  const say = (text: string) => process.stdout.write(`${text}\n`);
  if (args[0] === "--remove" && args.length === 2) {
    say(["Removed:", ...remove(args[1]!, env)].join("\n"));
    return 0;
  }
  const dry = args[0] === "--dry-run";
  if (args.length > (dry ? 1 : 0)) throw new Error("Usage: node tools/trial.ts [--dry-run | --remove FOLDER]");
  if (!existsSync(join(CHECKOUT, "node_modules", "@earendil-works", "pi-tui"))) throw new Error(`Run "npm install --ignore-scripts" in ${CHECKOUT} first.`);
  // Beside such a link dgrm takes the checkout for an installed version, and would go on with another one or tidy up.
  if (existsSync(join(dirname(resolve(CHECKOUT)), "current"))) throw new Error(`There is an installed dgrm beside ${CHECKOUT}. Use a checkout in another place.`);
  if (!dry && !(process.stdin.isTTY && process.stdout.isTTY)) throw new Error("Run this in a terminal.");
  try {
    say(`The space "${await emptySpace(env)}" has only this pane. The commander works in this space and its own worktrees, and in no other space.\n`);
  } catch (error) {
    if (!dry) throw error;
    say(`A real start would be refused here: ${(error as Error).message}\n`);
  }
  const at = make(env);
  writeFileSync(at.text, guide(at));
  say(guide(at));
  if (dry) {
    say("Dry run: dgrm was not started.");
    return 0;
  }
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  // Ctrl-C and the end of the input leave the question without an answer.
  const go = await new Promise<boolean>((answer) => {
    lines.on("close", () => answer(false));
    lines.question("Copy the goals now, the window of dgrm covers them. Enter starts it, Ctrl-C does not. ").then(() => answer(true), () => answer(false));
  });
  lines.close();
  if (!go) {
    say(`\nNot started. To remove what was made: ${removal(at)}`);
    return 1;
  }
  // The question may have stood for long.
  await emptySpace(env);
  const status = await run(at, env);
  say(`\nThe records are in ${at.state}\nTo remove everything, once nobody needs them: ${removal(at)}`);
  return status;
}

main(process.argv.slice(2), process.env).then(
  (status) => {
    process.exitCode = status;
  },
  (error: Error) => {
    process.stderr.write(`trial: ${error.message}\n`);
    process.exitCode = 1;
  },
);
