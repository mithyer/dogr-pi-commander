#!/usr/bin/env node
// Stand-in for dgrs: answers `shell world` and `shell doc` from files in FAKE_DIR, in the form dgrs 0.2.5 uses. `shell run` really starts
// the program, without a terminal, and `shell exec` really runs it. The flag says which backend is asked, and so which socket is noted.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.FAKE_DIR;
const args = process.argv.slice(2);
/** The backend the flag names; the words behind `--` belong to another program. */
const backend = args.slice(0, args.indexOf("--") + 1 || args.length).includes("--dogr-backend") ? "dogr-backend" : "herdr";
const socket = backend === "herdr" ? process.env.HC_SOCKET : process.env.DGRN_SOCKET;
appendFileSync(join(dir, "calls.jsonl"), `${JSON.stringify({ args, socket })}\n`);

/** Prints an answer in the envelope of dgrs. */
const say = (body) => process.stdout.write(`${JSON.stringify({ schema: "dogr-shell.cmd/1", ...body })}\n`);
/** The value that follows an option. */
const option = (name) => args[args.indexOf(name) + 1];

/** What stands behind `--`. */
const argv = args.slice(args.indexOf("--") + 1);
/** The programs `run` started: { terminal: { pid, pane } }. */
const file = join(dir, "started.json");
const started = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
/** Tells whether a program still runs. */
const runs = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

if (args[1] === "world") {
  const world = JSON.parse(readFileSync(join(dir, "world.json"), "utf8"));
  const spaces = world.machines.find((machine) => machine.origin === "host").workspaces;
  for (const { pid, pane } of Object.values(started)) {
    // Like a real backend: a terminal goes away with its program.
    if (!runs(pid)) continue;
    const native = pane.labels["herdr.space"];
    // A label with a new id makes a new space.
    if (!spaces.some((space) => space.id.native === native)) spaces.push({ id: { native }, tabs: [] });
    spaces.find((space) => space.id.native === native).tabs.push({ label: "new", panes: [pane] });
  }
  process.stdout.write(JSON.stringify(world));
} else if (args[1] === "run" && argv.includes("made-up/norun")) {
  say({ ok: false, error: { kind: "failed", message: "made-up: no terminal" } });
  process.exitCode = 1;
} else if (args[1] === "run") {
  const native = `t${20 + Object.keys(started).length}`;
  const out = openSync(join(dir, `screen-${native}`), "a");
  // The backend's own environment, not the one of the caller.
  const env = { HOME: process.env.HOME, FAKE_DIR: dir, PATH: "/usr/bin:/bin" };
  const child = spawn(argv[0], argv.slice(1), { cwd: option("--cwd"), env, detached: true, stdio: ["ignore", out, out] });
  child.unref();
  const labels = Object.fromEntries(args.flatMap((word, i) => (args[i - 1] === "--label" ? [word.split("=")] : [])));
  const pane = { id: { native }, cwd: option("--cwd"), foreground: { name: "node" }, activity: { state: "unknown" }, labels };
  writeFileSync(file, JSON.stringify({ ...started, [native]: { pid: child.pid, pane } }));
  say({ ok: true, result: { [backend]: { machine: {}, native } } });
} else if (args[1] === "resume-args") {
  // Without the file it is a backend that keeps no resume command.
  const file = join(dir, `resume-${args[2]}`);
  if (existsSync(file)) say({ ok: true, result: { resume: JSON.parse(readFileSync(file, "utf8")) } });
  else say({ ok: false, error: { kind: "unsupported", message: "made-up: not kept" } });
} else if (args[1] === "read") {
  say({ ok: true, result: { text: readFileSync(join(dir, `screen-${args[2]}`), "utf8") } });
} else if (args[1] === "kill") {
  process.kill(started[args[2]].pid, "SIGKILL");
  say({ ok: true });
} else if (args[1] === "exec") {
  const { status, stdout, stderr } = spawnSync(argv[0], argv.slice(1), { cwd: option("--cwd"), encoding: "utf8" });
  say({ ok: true, result: { code: status, stdout, stderr } });
  // Like the real one: a program that fails ends the tool with 5, although the command itself worked.
  if (status !== 0) process.exitCode = 5;
} else if (args[1] === "doc") {
  const doc = join(dir, `doc-${args[3]}.json`);
  const now = existsSync(doc) ? JSON.parse(readFileSync(doc, "utf8")) : { version: 0, value: null };
  if (args[2] === "get") {
    say({ ok: true, result: now });
  } else if (Number(option("--version")) !== now.version) {
    say({ ok: false, error: { kind: "conflict", message: "the document has another version" } });
    process.exitCode = 1;
  } else {
    const next = { version: now.version + 1, value: JSON.parse(option("--value")) };
    writeFileSync(doc, JSON.stringify(next));
    say({ ok: true, result: next });
  }
} else {
  process.stderr.write("fake-dgrs: unknown command\n");
  process.exitCode = 2;
}
