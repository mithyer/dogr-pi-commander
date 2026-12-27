// Runs the real start command in a real terminal and changes it to a newer version that was installed beside it.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { rig } from "./fixture.ts";

/** The folder of the program. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Runs a program in a terminal of its own and passes its keys and its output on. Node.js has no way to open a terminal. */
const TERMINAL = `
import fcntl, os, pty, select, struct, sys, termios
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 100, 0, 0))
reading = [fd, 0]
while True:
    for one in select.select(reading, [], [])[0]:
        try:
            data = os.read(one, 65536)
        except OSError:
            data = b""
        if one == 0 and not data:
            reading.remove(0)
        elif one == 0:
            os.write(fd, data)
        elif data:
            os.write(1, data)
        else:
            sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;

/** Installs copies of this program under other versions, as install.sh lays them out, and points `current` at the first. */
function install(t: TestContext, versions: string[]) {
  const home = mkdtempSync(join(tmpdir(), "dgrm-renew-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const version of versions) {
    for (const name of ["bin", "src", "extensions", "prompts"]) cpSync(join(ROOT, name), join(home, version, name), { recursive: true });
    const about = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    writeFileSync(join(home, version, "package.json"), JSON.stringify({ ...about, version }));
    symlinkSync(join(ROOT, "node_modules"), join(home, version, "node_modules"));
  }
  /** Makes one of them the installed version. */
  const use = (version: string) => {
    rmSync(join(home, "current"), { force: true });
    symlinkSync(version, join(home, "current"));
  };
  use(versions[0]!);
  return { home, use };
}

/** Waits until something is true. */
async function until(true_: () => boolean, what: string, said: () => string): Promise<void> {
  for (let i = 0; i < 1000 && !true_(); i++) await sleep(20);
  assert.ok(true_(), `${what}\n${said().slice(-3000)}`);
}

/**
 * Starts the installed version in a terminal, over a stand-in for pi.
 *
 * @param home - the folder of the installed versions
 * @param options - the options of the start command
 * @param prepare - gets the folder of this start before it begins and returns more variables
 * @returns what a test needs to watch and to type
 */
function start(t: TestContext, home: string, options: string[], prepare: (dir: string) => object = () => ({})) {
  const r = rig();
  t.after(() => r.remove());
  const pi = join(r.dir, "pi");
  const fake = fileURLToPath(new URL("fake-rpc-pi.mjs", import.meta.url));
  writeFileSync(pi, `#!/bin/sh\n[ "$1" = --version ] && echo 1.11.0 && exit\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 });
  writeFileSync(join(r.dir, "session-1.jsonl"), `${JSON.stringify({ type: "session", version: 3, id: "made-up", cwd: r.dir })}\n`);
  // Never the settings and the plugins of the person who runs the test.
  const own = { DOGR_COMMANDER_CONFIG: join(r.dir, "settings.json"), PI_CODING_AGENT_DIR: join(r.dir, "agent") };
  const env = { ...r.env, DOGR_PI: pi, ...own, XDG_STATE_HOME: join(r.dir, "state"), TERM: "xterm-256color", ...prepare(r.dir) };
  const child = spawn("python3", ["-c", TERMINAL, process.execPath, join(home, "current/bin/dgrm.js"), ...options], { env: env as NodeJS.ProcessEnv });
  t.after(() => child.kill());
  let written = "";
  child.stdout.on("data", (data) => (written += data));
  child.stderr.on("data", (data) => (written += data));
  const ended = new Promise((resolve) => child.on("close", resolve));
  return {
    ...{ r, child, ended },
    text: () => stripTerminalSequences(written),
    clear: () => void (written = ""),
    holder: () => JSON.parse(readFileSync(join(r.dir, "doc-dogr-pi-commander.json"), "utf8")).value.spaces["sp-home"],
    /** How pi was started each time. */
    starts: (): any[] =>
      readFileSync(join(r.dir, "rpc.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter((record) => record.args),
  };
}

test("renew: the newer version goes on in the same terminal, with the conversation and the text that was not sent", async (t) => {
  const { home, use } = install(t, ["0.2.0", "0.2.1", "0.3.0"]);
  // It cannot start, as after a damaged download.
  writeFileSync(join(home, "0.2.1", "src", "ui", "run.ts"), 'throw new Error("made-up damage");\n');
  const { r, child, ended, text, clear, holder, starts } = start(t, home, ["--thinking", "low"]);

  await until(() => text().includes("dgrm 0.2.0 · first"), "the older version runs", text);
  const { pid, folder, token } = holder();
  // The claim leads to the open question, and its token says whose it is.
  assert.equal(folder, join(realpathSync(r.dir), "state/dogr-pi-commander", /[^/]*$/.exec(folder)![0]));
  assert.match(folder, /\/[0-9a-f]{16}$/);
  const ask = () => JSON.parse(readFileSync(join(folder, "ask.json"), "utf8"));
  assert.deepEqual(ask(), { schema: "dogr-pi-commander.ask/1", token, closed: [] });
  assert.deepEqual(readdirSync(join(home, "0.2.0", "users")), [String(pid)]);
  assert.ok(!text().includes("is installed"));
  child.stdin.write("half a text");

  use("0.2.1");
  await until(() => text().includes("dgrm 0.2.1 is installed. This window still runs 0.2.0."), "the update is seen", text);
  child.stdin.write("\x12");
  await until(() => text().includes("dgrm 0.2.1 does not start, so 0.2.0 goes on here."), "a version that cannot start is not taken", text);
  assert.match(text(), /made-up damage/);
  assert.equal(starts().length, 1);

  use("0.3.0");
  await until(() => text().includes("dgrm 0.3.0 is installed. This window still runs 0.2.0."), "the next update is seen", text);
  clear();
  child.stdin.write("\x12");
  await until(() => text().includes("dgrm 0.3.0 · first"), "the newer version runs", text);
  await until(() => text().includes("half a text"), "the text is in the box again", text);
  assert.equal(holder().pid, pid, "it is the same process");
  assert.notEqual(holder().token, token);
  assert.deepEqual([holder().folder, ask().token], [folder, holder().token]);
  const [before, after] = starts();
  assert.deepEqual([before.renewed, after.renewed], [undefined, "1"]);
  assert.ok(!before.args.includes("--session"));
  assert.equal(after.args[after.args.indexOf("--session") + 1], join(r.dir, "session-1.jsonl"));
  assert.equal(after.args[after.args.indexOf("--thinking") + 1], "low");
  // Nobody uses the older ones any more.
  assert.deepEqual(readdirSync(home).sort(), ["0.3.0", "current"]);

  child.stdin.write("\x03\x04");
  assert.equal(await ended, 0, text());
  assert.equal(holder() ?? null, null);
  assert.equal(existsSync(join(folder, "ask.json")), false);
  assert.deepEqual(readdirSync(join(home, "0.3.0", "users")), []);
});

test("plugins: a broken one does not keep the commander from starting, and the window says so", async (t) => {
  const { home } = install(t, ["0.2.0"]);
  const { r, child, ended, text, holder, starts } = start(t, home, [], (dir) => {
    const plugin = join(dir, "agent/npm/node_modules/made-up");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(dir, "agent/settings.json"), JSON.stringify({ packages: ["npm:made-up"] }));
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ plugins: { "npm:made-up": { commander: true } } }));
    return { FAKE_BROKEN: plugin };
  });
  await until(() => /pi did not start with your plugins[^]*made-up failure/.test(text().replace(/\s+/g, " ")), "the reason is shown", text);
  await until(() => text().includes("dgrm 0.2.0 · first"), "the commander runs", text);
  const [only, ...others] = starts();
  assert.deepEqual(others, []);
  assert.ok(!only.args.join(" ").includes("made-up"));
  // Nothing was under way, so no work is taken up again.
  assert.equal(only.renewed, undefined);
  // The switch stays as the user left it, and the page offers another try.
  assert.ok(readFileSync(join(r.dir, "settings.json"), "utf8").includes('"commander":true'));
  // The settings, and there the third tab.
  for (const key of ["\x0f", "\t", "\t"]) {
    child.stdin.write(key);
    await sleep(100);
  }
  await until(() => text().includes("Restart the commander to apply this"), "another try is offered", text);
  assert.ok(holder().pid);
  child.stdin.write("\x1b");
  await sleep(300);
  child.stdin.write("\x04");
  assert.equal(await ended, 0, text());
  assert.equal(holder() ?? null, null);
});
