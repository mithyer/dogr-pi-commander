// Starts a trial of this checkout with real models, in a throw-away repository, for the user and by the user alone:
//
//   node tools/trial.ts             checks the space, makes the trial, says what to do, and starts dgrm after Enter
//   node tools/trial.ts --dry-run   the same without starting dgrm
//   node tools/trial.ts --remove FOLDER
//
// Everything lies in one new folder in the home folder. Two things cannot lie there: the worktrees, which dgrm puts into ~/.dogr/worktrees,
// and what pi keeps of the conversations of the agents. A name does not prove whose those are, so removal takes only the worktrees that git
// ties to the repository of the trial, and only the conversations that a task of the trial noted.
// TEST:trial.test.ts

import { execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { constants, homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import type { Env } from "../src/backend.ts";
import { sessionsFolder, usualAgentDir } from "../src/conversation.ts";
import { processRuns } from "../src/crew.ts";
import { within } from "../src/guard.ts";
import { neighbors } from "../src/neighbors.ts";
import { settingsFile } from "../src/roles.ts";
import { openScope } from "../src/scope.ts";
import { TASK_VAR, TaskFolder, tasksPlace } from "../src/tasks.ts";

/** The checkout this script lies in; its dgrm is the one that is tried. */
const CHECKOUT = fileURLToPath(new URL("..", import.meta.url));

/** How the folder of a trial is named: this and six characters that `mkdtemp` makes up. */
const NAME = "dgrm-trial-";

/** The file that marks the folder of a trial. */
const MARK = "trial.json";

/**
 * The settings that come along: which models there are, who uses them, and the plugins. Everything else has its default, also what a later
 * version adds: a trial has to reach the questions of the agents, the questions that wait for the user, the limit of agents that closes one
 * to make room, and two threads that write at once, whatever the user allowed or set for the daily work.
 */
const TAKEN = ["templates", "roles", "presets", "antigravity", "plugins"];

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

/** What the user does, one after the other. */
const stepsOf = ({ repo, goals }: Places): string[] => [
  `Give the commander goal 1 and nothing else. It stands alone in ${goals[0]}.`,
  `As soon as an agent works on it, give it goal 2, from ${goals[1]}.`,
  "When the first landing is asked about, do not answer: leave the question open for more than 30 seconds, or press Escape, which puts it aside. " +
    "The commander must go on meanwhile: it takes the news of the other goal, and an answer to \"how do the threads stand?\" comes at once. " +
    "main must not move, and the same question must not come a second time.",
  "After a few minutes answer it with Yes (Ctrl+G brings back what was put aside). The commander wakes, looks at everything once more, and lands. " +
    "When the branch or its check changed meanwhile, it asks anew instead; that is right.",
  `See that it landed exactly once: "Landed" comes once for this goal, and \`git -C ${JSON.stringify(repo)} reflog main\` has one new line for each landing, above the one of the first commit.`,
  "Answer everything else as you would in your own work.",
];

/** What this trial is to show. */
const WATCH = [
  "After the second goal the commander has two threads, t1 and t2 (ask it \"how do the threads stand?\"), and the first one goes on.",
  "Each thread writes in a place of its own. The second one gets a worktree, and nobody asks you about that.",
  "A call of an agent that is not simply allowed, such as the merge of main into its branch, waits for the commander, which decides it or asks you.",
  "Each branch is checked by a debugger before it lands.",
  'A question with the title "Landing, passed by a debugger" appears only when exactly these commits were checked. Otherwise the title is "Landing" and it says that it waits for you.',
  "Both goals change one line of src/menu.js. After the first landing the second thread has to bring main in, solve the conflict and be checked again.",
  "In the end main has both commands, `npm test` passes there, and no thread is open. Nothing is pushed; there is no remote.",
  "Write down with the time whatever is slow, asks twice, waits for nothing, or that you do not understand. The trial has the default limit of three agents, so one that is done is closed to make room, and may be opened again later.",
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
  /** The text for the user: the steps and what to look out for. The goals are not in it, so that nobody gives the commander both. */
  text: string;
  /** A file for each goal, with nothing but the goal. */
  goals: string[];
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
  text: join(root, "GUIDE.txt"),
  goals: GOALS.map((_, i) => join(root, `goal-${i + 1}.txt`)),
  // By its real name, as pi names the folders it works in.
  trees: join(realpathSync(env.HOME || homedir()), ".dogr", "worktrees", basename(root)),
});

/** Leaves out what could send git to another repository. */
const withoutGit = (env: Env): Env => Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("GIT_")));

/** What keeps the settings of the user and of the computer away from git, and with them their hooks and templates. */
const PLAIN_GIT = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

/** Runs git in a folder, without the settings of the user, and returns what it printed. */
const git = (folder: string, env: Env, ...words: string[]): string =>
  execFileSync("git", ["-C", folder, ...words], { env: { ...withoutGit(env), ...PLAIN_GIT } as NodeJS.ProcessEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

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
 * Makes the folder of a trial with its repository, its settings and the text for the user.
 *
 * @param env - the environment
 * @returns its places
 * @throws Error when something of it fails; the new folder is gone again then
 */
// TEST:trial.test.ts[dry run, half made]
function make(env: Env): Places {
  // Read first: when that fails nothing was made yet. The file names models and holds no login; those stay where pi has them.
  const own = settingsFile(env);
  const settings = existsSync(own) ? JSON.parse(readFileSync(own, "utf8")) : {};
  const at = placesOf(mkdtempSync(join(realpathSync(env.HOME || homedir()), NAME)), env);
  try {
    fill(at, env, settings);
  } catch (error) {
    // Nobody but this function knows the folder yet, so all of it was made here.
    rmSync(at.root, { recursive: true, force: true });
    throw error;
  }
  return at;
}

/**
 * Writes what lies in the folder of a new trial.
 *
 * @param at - its places
 * @param env - the environment
 * @param settings - the settings of the user
 */
// TEST:trial.test.ts[dry run, half made]
function fill(at: Places, env: Env, settings: object): void {
  if (existsSync(at.trees)) throw new Error(`${at.trees} is there already. Run this again; it takes another name.`);
  writeFileSync(at.settings, `${JSON.stringify(Object.fromEntries(Object.entries(settings).filter(([key]) => TAKEN.includes(key))), undefined, 2)}\n`);
  mkdirSync(at.state, { mode: 0o700 });
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(at.repo, file)), { recursive: true });
    writeFileSync(join(at.repo, file), text);
  }
  // Without a template: that of the user or of the computer can bring hooks along.
  git(at.repo, env, "init", "--quiet", "--template=", "-b", "main");
  // A made-up person, no signing and no hooks of the user: nobody is asked for a key, and no name gets into the records.
  const config = { "user.name": "dgrm trial", "user.email": "trial@example.invalid", "commit.gpgsign": "false", "tag.gpgsign": "false", "core.hooksPath": ".git/hooks" };
  for (const [key, value] of Object.entries(config)) git(at.repo, env, "config", key, value);
  git(at.repo, env, "add", "-A");
  git(at.repo, env, "commit", "--quiet", "-m", "feat: a program with one command");
  note(at, { root: at.root, checkout: CHECKOUT, branch: git(CHECKOUT, env, "rev-parse", "--abbrev-ref", "HEAD"), commit: git(CHECKOUT, env, "rev-parse", "HEAD"), made: Date.now() });
  writeFileSync(at.text, guide(at));
  GOALS.forEach((goal, i) => writeFileSync(at.goals[i]!, `${goal}\n`));
}

/** Adds to what the marking file of a trial says. */
function note({ root }: Places, more: object): void {
  const file = join(root, MARK);
  writeFileSync(file, `${JSON.stringify({ ...(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}), ...more }, undefined, 2)}\n`);
}

/** Writes the command that removes a trial. */
const removal = ({ root }: Places): string => `node ${JSON.stringify(fileURLToPath(import.meta.url))} --remove ${JSON.stringify(root)}`;

/** Writes everything the user has to know, without the words of the goals. */
const guide = (at: Places): string =>
  [
    `The trial is in ${at.root}`,
    `  repository: ${at.repo}`,
    `  settings of dgrm, with the models and plugins of yours and the defaults for everything else: ${at.settings}`,
    `  records, for a debugger to read afterwards: ${at.state}`,
    `  this text: ${at.text}`,
    ...at.goals.map((file, i) => `  goal ${i + 1}, to copy: ${file}`),
    "",
    "It uses your real models and logins, so it costs quota. Leave this checkout on its branch and unchanged until the trial is over.",
    "",
    "What to do:",
    ...stepsOf(at).map((line, i) => `${i + 1}. ${line}`),
    "",
    "What to look out for (for you, not for the commander):",
    ...WATCH.map((line) => `- ${line}`),
    "",
    "To remove everything, once nobody has to read the records any more: /stop interrupts the agents and Ctrl+D leaves dgrm; close the panes of its agents, then",
    "",
    `  ${removal(at)}`,
    "",
  ].join("\n");

/** Writes the goals for the terminal, each between two lines, so that one is copied without the other and without the guide. */
const goalsText = (): string => GOALS.flatMap((goal, i) => [`-------- goal ${i + 1}: copy only what is between the lines --------`, "", goal, "", "-".repeat(64), ""]).join("\n");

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
  // The backend takes the folder of a pane from the program that the shell started, and that is this one and not the dgrm below it.
  process.chdir(at.repo);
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

/** Tells whether a path is a folder itself and no link to one. */
const isFolder = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** Names the real place of a path; nothing when there is none. */
const realOf = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

/**
 * Reads the mark of a trial.
 *
 * @param folder - the folder that is said to be one
 * @param env - the environment
 * @returns the real path of the folder and, once dgrm was started, its process; nothing when this script did not make the folder: it lies
 *   directly in the home folder and is no link, and its mark is a file of its own that names this very folder, which a copy does not
 */
// TEST:trial.test.ts[remove]
function markOf(folder: string, env: Env): { root: string; pid?: number; started?: number } | undefined {
  const given = resolve(folder);
  if (!/^dgrm-trial-[A-Za-z0-9]{6}$/.test(basename(given)) || !isFolder(given)) return undefined;
  const root = realpathSync(given);
  const file = join(root, MARK);
  if (dirname(root) !== realpathSync(env.HOME || homedir()) || !lstatSync(file, { throwIfNoEntry: false })?.isFile()) return undefined;
  let mark: Record<string, unknown> | null;
  try {
    mark = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
  const { pid, started } = mark ?? {};
  const texts = [mark?.checkout, mark?.branch, mark?.commit].every((each) => typeof each === "string");
  if (!mark || mark.root !== root || !texts || typeof mark.made !== "number") return undefined;
  if (pid === undefined && started === undefined) return { root };
  return typeof pid === "number" && typeof started === "number" ? { root, pid, started } : undefined;
}

/**
 * Tells whether a folder is a worktree of the trial's own repository. The folder of the worktrees has only the name of a repository, so a
 * copy of it elsewhere, or another one of that name, has its worktrees there as well.
 *
 * @param tree - the folder
 * @param repo - the repository of the trial
 * @returns true when git's notes on both sides name each other, and for an empty folder, in which nothing can be lost
 */
// TEST:trial.test.ts[worktrees]
function isOwnTree(tree: string, repo: string): boolean {
  try {
    if (!readdirSync(tree).length) return true;
    const file = join(tree, ".git");
    const data = realpathSync(resolve(tree, /^gitdir: (.+)$/m.exec(readFileSync(file, "utf8"))![1]!));
    const back = resolve(data, readFileSync(join(data, "gitdir"), "utf8").trim());
    return dirname(data) === realpathSync(join(repo, ".git", "worktrees")) && realpathSync(back) === realpathSync(file);
  } catch {
    return false;
  }
}

/**
 * Removes a trial: its folder, its worktrees, and what pi kept of the conversations of its agents.
 *
 * @param folder - the folder of the trial
 * @param env - the environment
 * @returns what was removed, and what stays in the folder of its worktrees because it is not of this trial
 * @throws Error when this script did not make the folder, or while somebody works there
 */
// TEST:trial.test.ts[remove, worktrees]
function remove(folder: string, env: Env): { gone: string[]; left: string[] } {
  const mark = markOf(folder, env);
  if (!mark) throw new Error(`${resolve(folder)} is not the folder of a trial. Name it as it was printed.`);
  const { root, pid, started } = mark;
  const at = placesOf(root, env);
  if (pid !== undefined && processRuns(pid, started)) throw new Error("The commander of this trial still runs. Leave it first.");
  const open = neighbors({ XDG_STATE_HOME: at.state }, "none");
  if (open.length) throw new Error(`Agents of this trial are still open: ${open.map(({ agent }) => agent.task).join(", ")}. Close their panes first.`);

  // Everything is found before the first removal.
  const trees = isFolder(at.trees) ? readdirSync(at.trees).map((name) => join(at.trees, name)) : [];
  const own = trees.filter((tree) => isFolder(tree) && isOwnTree(tree, at.repo));
  const records = dirname(tasksPlace({ XDG_STATE_HOME: at.state }, "none"));
  const spaces = isFolder(records) ? readdirSync(records).map((name) => join(records, name)).filter(isFolder) : [];
  const tasks = spaces.flatMap((space) => TaskFolder.all(space));
  // A worktree that dgrm removed already is known from the tasks alone.
  const worked = tasks.map((task) => task.task().folder).filter((each) => within(each, root) || within(each, at.trees));
  /** Where pi keeps the conversations of these folders. Other folders can have the same name there, so it does not tell whose a file is. */
  const places = new Set([root, at.repo, ...own, ...worked].map((each) => sessionsFolder(env.PI_CODING_AGENT_DIR || usualAgentDir(env.HOME || homedir()), realOf(each) ?? each)));
  const real = new Set([...places].flatMap((place) => realOf(place) ?? []));
  // A note is written by an agent, so it is believed only for a file in one of these places.
  const noted = [...new Set(tasks.flatMap((task) => task.sessions()))];
  const sessions = noted.filter((file) => lstatSync(file, { throwIfNoEntry: false })?.isFile() && real.has(realOf(dirname(file)) ?? ""));

  for (const file of sessions) rmSync(file);
  for (const tree of own) rmSync(tree, { recursive: true, force: true });
  // Whatever still holds something is not only of this trial.
  const empty = [...places, at.trees].filter((place) => isFolder(place) && !readdirSync(place).length);
  for (const place of empty) rmdirSync(place);
  // The records come last: with them a removal that failed in between can be done again.
  rmSync(root, { recursive: true, force: true });
  return { gone: [...sessions, ...own, ...empty, root], left: trees.filter((tree) => !own.includes(tree)) };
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
    const { gone, left } = remove(args[1]!, env);
    say(["Removed:", ...gone, ...(left.length ? ["Left alone, because it is no worktree of this trial:", ...left] : [])].join("\n"));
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
  say(guide(at));
  say(goalsText());
  if (dry) {
    say("Dry run: dgrm was not started.");
    return 0;
  }
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  // Ctrl-C and the end of the input leave the question without an answer.
  const go = await new Promise<boolean>((answer) => {
    lines.on("close", () => answer(false));
    lines.question("The window of dgrm covers this text; open the files above in another space. Enter starts it, Ctrl-C does not. ").then(() => answer(true), () => answer(false));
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
