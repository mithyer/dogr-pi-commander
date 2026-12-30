// Runs tools/trial.ts with stand-ins for dgrs and pi, and with a scratch folder as the home folder.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Env } from "../src/backend.ts";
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
  writeFileSync(own, JSON.stringify({ limits: { agents: 4 }, allowedCommands: ["made-up"], allowedFolders: ["/made-up"], allowed: { x: ["y"] }, unattended: { form: { on: true, seconds: 5 } } }));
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
  assert.match(said, /Goal 1:[^]*`reverse`[^]*Goal 2, [^]*`count`[^]*What to look out for:[^]*--remove [^]*Dry run: dgrm was not started/);
  assert.ok(said.includes(join(root, "state")));
  assert.equal(readFileSync(r.own, "utf8"), before);
  assert.deepEqual(JSON.parse(readFileSync(join(root, "settings.json"), "utf8")), { limits: { agents: 4 } });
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
  // The window needs a pi that talks. This one only notes how it was started, which is enough here.
  const { said } = trial({ ...r.env, TERM: "xterm", DOGR_COMMANDER_PRESET: "/made-up", XDG_STATE_HOME: join(r.dir, "real-state") }, [], true);
  const [root] = trials(r) as [string];
  const pi = JSON.parse(readFileSync(join(r.dir, "pi.json"), "utf8"));
  assert.ok(pi.args[pi.args.indexOf("--session-dir") + 1].startsWith(join(root, "state")), said);
  assert.ok(pi.args.includes(fileURLToPath(new URL("../extensions/commander.ts", import.meta.url))));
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
