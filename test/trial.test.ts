// Runs tools/trial.ts with stand-ins for dgrs and pi, and with a scratch folder as the home folder.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Env } from "../src/backend.ts";
import { readSettings } from "../src/roles.ts";
import { type Rig, rig } from "./fixture.ts";

const PROGRAM = fileURLToPath(new URL("../tools/trial.ts", import.meta.url));

/** A terminal for a program: runs it in one, presses Enter once it asks, and hands on what it prints and its status. */
const TERMINAL = `
import os, pty, sys
said = b""
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
pressed = False
while True:
    try:
        part = os.read(fd, 65536)
    except OSError:
        break
    if not part:
        break
    said += part
    if not pressed and b"Enter starts it" in said:
        pressed = True
        os.write(fd, b"\\r")
sys.stdout.buffer.write(said)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;

/** Runs the script and returns what it said and its status. */
function trial(env: Env, args: string[], terminal = false): { code: number | null; said: string } {
  const words = [process.execPath, PROGRAM, ...args];
  const [program, ...rest] = terminal ? ["python3", "-c", TERMINAL, ...words] : words;
  const ran = spawnSync(program!, rest, { env: env as NodeJS.ProcessEnv, encoding: "utf8", timeout: 60_000 });
  return { code: ran.status, said: `${ran.stdout}${ran.stderr}` };
}

/** What a trial takes from the settings of the user. */
const TAKEN = {
  templates: [{ id: "m1", model: "made-up/one" }],
  roles: { coder: { main: "m1" } },
  presets: [{ id: "p1", name: "own" }, { id: "p2", name: "other", roles: { coder: { main: "m1" } } }],
  antigravity: true,
  plugins: { "npm:made-up": { agents: true } },
};

/** What it leaves out, because nothing it is meant to show would be reached with it. */
const LEFT = {
  limits: { agents: 30, rounds: 9, minutes: 90 },
  threads: { writing: 1 },
  allowAgentCalls: true,
  unattended: { confirmations: { on: true, seconds: 1 }, form: { on: true, seconds: 5 } },
  allowedCommands: ["made-up"],
  allowedFolders: ["/made-up"],
  allowed: { x: ["y"] },
  later: "a setting this version does not know",
};

/** Makes a rig in whose space the terminal is alone, with settings of the user. */
function alone(t: TestContext): Rig & { own: string } {
  const r = rig();
  t.after(() => r.remove());
  const file = join(r.dir, "world.json");
  const picture = JSON.parse(readFileSync(file, "utf8"));
  const space = picture.machines[1].workspaces[0];
  space.tabs = [{ ...space.tabs[0], panes: [space.tabs[0].panes[0]] }];
  writeFileSync(file, JSON.stringify(picture));
  mkdirSync(join(r.dir, ".config", "dogr-pi-commander"), { recursive: true });
  const own = join(r.dir, ".config", "dogr-pi-commander", "settings.json");
  writeFileSync(own, JSON.stringify({ ...TAKEN, ...LEFT }));
  return { ...r, own };
}

/** Names the folders of trials in the home folder of a rig. */
const trials = ({ dir }: Rig): string[] => readdirSync(dir).filter((name) => name.startsWith("dgrm-trial-")).map((name) => join(realpathSync(dir), name));

test("dry run: a repository, settings and records of its own, and nothing is started", (t) => {
  const r = alone(t);
  const before = readFileSync(r.own, "utf8");
  // What a hook or an alias sets must not lead git to another repository.
  const { code, said } = trial({ ...r.env, GIT_DIR: "/nowhere" }, ["--dry-run"]);
  assert.equal(code, 0, said);
  const [root] = trials(r) as [string];
  const repo = join(root, basename(root));
  assert.match(said, /The space "app" has only this pane/);
  assert.match(said, /What to do:[^]*What to look out for[^]*--remove [^]*- goal 1:.*-\n\n.*`reverse`.*\n\n-+\n[^]*- goal 2:.*-\n\n.*`count`.*\n\n-+\n[^]*Dry run: dgrm was not started/);
  assert.ok(said.includes(join(root, "state")));
  assert.equal(readFileSync(r.own, "utf8"), before);
  assert.deepEqual(JSON.parse(readFileSync(join(root, "settings.json"), "utf8")), TAKEN);
  const { limits, writing, allowAgentCalls, unattended, allowed } = readSettings(join(root, "settings.json"));
  assert.deepEqual([limits, writing, allowAgentCalls, unattended.confirmations.on, unattended.form.on], [{ agents: 3, rounds: 3, minutes: 30 }, undefined, false, false, false]);
  assert.ok(!JSON.stringify(allowed).includes("made-up"));
  // Whoever copies a file whole gives the commander one goal and nothing else.
  const guide = readFileSync(join(root, "GUIDE.txt"), "utf8");
  for (const [file, command, other] of [["goal-1.txt", "`reverse`", "`count`"], ["goal-2.txt", "`count`", "`reverse`"]] as const) {
    const goal = readFileSync(join(root, file), "utf8");
    assert.equal(goal.trim().split("\n").length, 1);
    assert.ok(goal.includes(command) && !goal.includes(other) && !goal.includes("look out"));
    assert.ok(guide.includes(join(root, file)) && !guide.includes(command));
  }
  assert.match(guide, /more than 30 seconds, or press Escape[^]*main must not move[^]*answer it with Yes[^]*exactly once[^]*reflog main/);
  assert.doesNotMatch(guide, /you may be asked about it/);
  const git = (...words: string[]) => execFileSync("git", ["-C", repo, ...words], { encoding: "utf8" }).trim();
  assert.equal(git("log", "--format=%an %s", "main"), "dgrm trial feat: a program with one command");
  assert.equal(git("status", "--short"), "");
  assert.equal(execFileSync(process.execPath, [join(repo, "src/menu.js"), "upper", "hello"], { encoding: "utf8" }), "HELLO\n");
  // Its test passes, whatever runner this one runs in.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  execFileSync(process.execPath, ["--test"], { cwd: repo, env, stdio: "pipe" });
  assert.ok(!existsSync(join(r.dir, "pi.json")));
  assert.ok(!existsSync(join(r.dir, "doc-dogr-pi-commander.json")), "no space was claimed");
});

test("space: refused beside another pane, outside of a backend and for an agent, and nothing is made", (t) => {
  const r = rig();
  t.after(() => r.remove());
  assert.match(trial(r.env, [], true).said, /has 2 other pane\(s\)\. Open a new space/);
  assert.match(trial({ ...r.env, HC_TERMINAL_ID: undefined }, [], true).said, /not a terminal of herdr-core/);
  assert.match(trial(r.env, []).said, /Run this in a terminal/);
  for (const name of ["DOGR_COMMANDER_TASK", "DOGR_COMMANDER_TOKEN"]) {
    const { code, said } = trial({ ...r.env, [name]: "x" }, ["--dry-run"]);
    assert.equal(code, 1);
    assert.match(said, /for the user alone/);
  }
  assert.deepEqual(trials(r), []);
  assert.match(trial(r.env, ["--dry-run"]).said, /A real start would be refused here: The space "app" has 2 other pane/);
});

test("start: after Enter dgrm runs with the places of the trial, and gives its space back", (t) => {
  const r = alone(t);
  writeFileSync(join(r.dir, "stop"), "0");
  // The window needs a pi that talks. This one only notes how it was started, which is enough here, and the folder of the program in front.
  const pi = join(r.dir, "pi.sh");
  writeFileSync(pi, `#!/bin/sh\nfront=$(ps -o tpgid= -p $$ | tr -d ' ')\n{ readlink "/proc/$front/cwd" || lsof -a -d cwd -p "$front" -Fn | sed -n 's/^n//p'; } > ${JSON.stringify(join(r.dir, "front"))} 2>/dev/null\nexec ${JSON.stringify(r.env.DOGR_PI)} "$@"\n`, { mode: 0o755 });
  const { said } = trial({ ...r.env, DOGR_PI: pi, TERM: "xterm", DOGR_COMMANDER_PRESET: "/made-up", XDG_STATE_HOME: join(r.dir, "real-state") }, [], true);
  const [root] = trials(r) as [string];
  const { args: words } = JSON.parse(readFileSync(join(r.dir, "pi.json"), "utf8"));
  assert.ok(words[words.indexOf("--session-dir") + 1].startsWith(join(root, "state")), said);
  assert.equal(readFileSync(join(r.dir, "front"), "utf8").trim(), join(root, basename(root)), "the backend shows this folder for the pane");
  assert.ok(words.includes(fileURLToPath(new URL("../extensions/commander.ts", import.meta.url))));
  assert.ok(!existsSync(join(r.dir, "real-state")));
  assert.deepEqual(JSON.parse(readFileSync(join(r.dir, "doc-dogr-pi-commander.json"), "utf8")).value.spaces, {});
  assert.match(said, /The records are in /);
  assert.equal(trial(r.env, ["--remove", root]).code, 0);
  assert.deepEqual(trials(r), []);
});

test("remove: only what a trial made, and not while somebody works there", (t) => {
  const r = alone(t);
  trial(r.env, ["--dry-run"]);
  trial(r.env, ["--dry-run"]);
  const [root, other] = trials(r) as [string, string];
  const home = realpathSync(r.dir);
  const sessions = (path: string) => join(home, ".pi/agent/sessions", `--${path.slice(1).replaceAll("/", "-")}--`);
  const trees = join(home, ".dogr/worktrees");
  const [mine, theirs] = [
    [join(trees, basename(root), "one"), sessions(join(root, basename(root))), sessions(join(trees, basename(root), "one"))],
    [join(trees, "app/one"), join(trees, basename(other), "one"), sessions(home), sessions(join(home, "app")), sessions(join(other, basename(other)))],
  ];
  for (const path of [...mine, ...theirs]) mkdirSync(path, { recursive: true });

  for (const wrong of [home, join(root, basename(root)), join(home, "dgrm-trial-abcdef")]) assert.match(trial(r.env, ["--remove", wrong]).said, /not the folder of a trial/);
  symlinkSync(root, join(home, "dgrm-trial-linked"));
  assert.match(trial(r.env, ["--remove", join(home, "dgrm-trial-linked")]).said, /not the folder of a trial/);

  const mark = join(root, "trial.json");
  const made = readFileSync(mark, "utf8");
  writeFileSync(mark, JSON.stringify({ ...JSON.parse(made), pid: process.pid, started: Date.now() }));
  assert.match(trial(r.env, ["--remove", root]).said, /still runs/);
  writeFileSync(mark, made);

  const task = join(root, "state/dogr-pi-commander/space/c1");
  mkdirSync(task, { recursive: true });
  writeFileSync(join(task, "task.json"), JSON.stringify({ id: "c1", role: "coder", title: "x", folder: root, models: [{ model: "a/b" }], since: Date.now() }));
  writeFileSync(join(task, "notes.jsonl"), `${JSON.stringify({ kind: "started", pid: process.pid, at: Date.now() })}\n`);
  assert.match(trial(r.env, ["--remove", root]).said, /still open: c1/);
  writeFileSync(join(task, "notes.jsonl"), `${JSON.stringify({ kind: "started", pid: process.pid, at: Date.now() })}\n${JSON.stringify({ kind: "ended" })}\n`);

  assert.match(trial(r.env, ["--remove", root]).said, /^Removed:/);
  assert.deepEqual([root, ...mine].filter(existsSync), []);
  assert.deepEqual([other, ...theirs].filter((path) => !existsSync(path)), []);
  assert.ok(existsSync(r.own));
});

test("half made: hooks of a template do not run, and when making it fails nothing stays behind", (t) => {
  const r = alone(t);
  const template = join(r.dir, "template");
  mkdirSync(join(template, "hooks"), { recursive: true });
  writeFileSync(join(template, "hooks", "post-commit"), `#!/bin/sh\ntouch ${JSON.stringify(join(r.dir, "ran"))}\n`, { mode: 0o755 });
  writeFileSync(join(r.dir, ".gitconfig"), `[init]\n\ttemplateDir = ${template}\n`);
  const { code, said } = trial(r.env, ["--dry-run"]);
  assert.equal(code, 0, said);
  const [root] = trials(r) as [string];
  assert.ok(!existsSync(join(r.dir, "ran")));
  assert.ok(!existsSync(join(root, basename(root), ".git/hooks/post-commit")), "nor later, when an agent commits");

  // A git that fails at the commit, when most of the folder is there.
  const bin = join(r.dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), '#!/bin/sh\nfor word in "$@"; do [ "$word" = commit ] && exit 1; done\nexit 0\n', { mode: 0o755 });
  const failed = trial({ ...r.env, PATH: `${bin}:${r.env.PATH}` }, ["--dry-run"]);
  assert.equal(failed.code, 1, failed.said);
  assert.match(failed.said, /git[^]*commit/);
  assert.deepEqual(trials(r), [root]);
});

test("remove: a copy under another name is refused, and a note takes only a file in a folder of the trial", (t) => {
  const r = alone(t);
  trial(r.env, ["--dry-run"]);
  const [root] = trials(r) as [string];
  const home = realpathSync(r.dir);
  const copy = join(home, "dgrm-trial-777777");
  cpSync(root, copy, { recursive: true });
  assert.match(trial(r.env, ["--remove", copy]).said, /not the folder of a trial/);
  assert.ok(existsSync(copy));

  const repo = join(root, basename(root));
  // The home folder of the rig goes through a link on macOS, and pi may name a file either way.
  const place = (base: string, cwd: string) => join(base, ".pi/agent/sessions", `--${cwd.slice(1).replaceAll("/", "-")}--`);
  const elsewhere = [join(place(home, join(home, "app")), "theirs.jsonl"), join(home, "notes.txt")];
  const ours = join(place(r.dir, repo), "ours.jsonl");
  for (const file of [...elsewhere, ours]) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "made up");
  }
  const task = join(root, "state/dogr-pi-commander/space/c1");
  mkdirSync(task, { recursive: true });
  // A task that names a folder outside of the trial does not make that one a folder of it.
  writeFileSync(join(task, "task.json"), JSON.stringify({ id: "c1", role: "coder", title: "x", folder: join(home, "app"), models: [{ model: "a/b" }], since: 1 }));
  const notes = [...[...elsewhere, ours].map((session) => ({ kind: "started", pid: 1, at: 1, session })), { kind: "ended" }];
  writeFileSync(join(task, "notes.jsonl"), notes.map((note) => `${JSON.stringify(note)}\n`).join(""));

  const { code, said } = trial(r.env, ["--remove", root]);
  assert.equal(code, 0, said);
  assert.deepEqual(elsewhere.filter((file) => !existsSync(file)), []);
  assert.ok(!existsSync(dirname(ours)), "its folder is empty then and goes as well");
  assert.ok(existsSync(copy));
});

test("worktrees: only those of the trial's own repository are removed", (t) => {
  const r = alone(t);
  trial(r.env, ["--dry-run"]);
  const [root] = trials(r) as [string];
  const name = basename(root);
  const trees = join(realpathSync(r.dir), ".dogr/worktrees", name);
  const copy = join(realpathSync(r.dir), "elsewhere", name);
  cpSync(join(root, name), copy, { recursive: true });
  const add = (repo: string, branch: string) => {
    execFileSync("git", ["-C", repo, "worktree", "add", "--quiet", "-b", branch, join(trees, branch)], { env: r.env as NodeJS.ProcessEnv, stdio: "pipe" });
    writeFileSync(join(trees, branch, "rest.txt"), "not committed");
  };
  add(join(root, name), "ours");
  add(copy, "theirs");
  const { code, said } = trial(r.env, ["--remove", root]);
  assert.equal(code, 0, said);
  assert.ok(!existsSync(root));
  assert.deepEqual(readdirSync(trees), ["theirs"]);
  assert.ok(existsSync(join(trees, "theirs", "rest.txt")));
  assert.match(said, /Left alone, because it is no worktree of this trial:\n.*theirs/);
});

test("remove: never deletes a folder not directly in the home folder, a symlinked or foreign mark, or a conversation of the user", async (t) => {
  await t.test("not directly in the home folder", (sub) => {
    const r = alone(sub);
    assert.equal(trial(r.env, ["--dry-run"]).code, 0);
    const [root] = trials(r) as [string];
    const home = realpathSync(r.dir);
    const name = basename(root);
    const liveTree = join(home, ".dogr/worktrees", name, "feat");
    mkdirSync(liveTree, { recursive: true });
    // Uses the real mark of `root`, so only the place of the folder distinguishes this copy.
    const copy = join(home, "backups", name);
    mkdirSync(copy, { recursive: true });
    writeFileSync(join(copy, "trial.json"), readFileSync(join(root, "trial.json")));
    assert.equal(trial(r.env, ["--remove", copy]).code, 1);
    assert.ok(existsSync(copy), "a folder not directly in the home folder is not removed");
    assert.ok(existsSync(liveTree), "the worktree of the trial in home is untouched");
  });

  await t.test("symlinked mark", (sub) => {
    const r = alone(sub);
    assert.equal(trial(r.env, ["--dry-run"]).code, 0);
    const [root] = trials(r) as [string];
    const home = realpathSync(r.dir);
    // Points to the real mark of `root`, so only the symlink check refuses it.
    const linked = join(home, "dgrm-trial-999999");
    mkdirSync(linked);
    symlinkSync(join(root, "trial.json"), join(linked, "trial.json"));
    assert.equal(trial(r.env, ["--remove", linked]).code, 1);
    assert.ok(existsSync(linked), "a folder with a symlinked trial.json is not removed");
  });

  await t.test("foreign mark", (sub) => {
    const r = alone(sub);
    const home = realpathSync(r.dir);
    const foreign = join(home, "dgrm-trial-888888");
    mkdirSync(foreign);
    writeFileSync(join(foreign, "trial.json"), "{}");
    assert.equal(trial(r.env, ["--remove", foreign]).code, 1);
    assert.ok(existsSync(foreign), "a folder with a foreign trial.json is not removed");
  });

  await t.test("conversations of the user", (sub) => {
    const r = alone(sub);
    assert.equal(trial(r.env, ["--dry-run"]).code, 0);
    const [root] = trials(r) as [string];
    const home = realpathSync(r.dir);
    const name = basename(root);
    const id = name.slice("dgrm-trial-".length);
    const repo = join(root, name);
    const writeSession = (cwd: string, file = "conv.jsonl") => {
      const dir = join(home, ".pi/agent/sessions", `--${cwd.slice(1).replaceAll("/", "-")}--`);
      mkdirSync(dir, { recursive: true });
      const full = join(dir, file);
      writeFileSync(full, `${JSON.stringify({ type: "session", version: 3, id: "u1", cwd })}\n`);
      return full;
    };

    const ownSession = writeSession(repo, "agent.jsonl");
    const ownUserSession = writeSession(repo, "user.jsonl");
    const task = join(root, "state/dogr-pi-commander/space/c1");
    mkdirSync(task, { recursive: true });
    writeFileSync(join(task, "task.json"), JSON.stringify({ id: "c1", role: "coder", title: "x", folder: repo, models: [{ model: "a/b" }], since: Date.now() }));
    writeFileSync(
      join(task, "notes.jsonl"),
      `${JSON.stringify({ kind: "started", pid: process.pid, at: Date.now(), session: ownSession })}\n${JSON.stringify({ kind: "ended" })}\n`,
    );

    const kept: [string, string][] = [
      ["unnoted user conversation in the trial folder", ownUserSession],
      ["folder that only shares a prefix", writeSession(join(home, `${name}-notes`))],
      ["folder with slashes in place of hyphens", writeSession(join(home, "dgrm", "trial", id))],
      ["worktree of another repository sharing a prefix", writeSession(join(home, ".dogr/worktrees", `${name}-app`, "main"))],
    ];
    assert.equal(trial(r.env, ["--remove", root]).code, 0);
    assert.ok(!existsSync(root));
    assert.ok(!existsSync(ownSession), "the conversation noted by an agent of the trial is removed");
    assert.deepEqual(
      kept.filter(([, file]) => !existsSync(file)).map(([why]) => why),
      [],
      "conversations of the user stay",
    );
  });
});
