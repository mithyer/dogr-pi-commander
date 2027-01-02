// Runs the real start command in a real terminal and changes it to a newer version that was installed beside it.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { rig } from "./fixture.ts";

/** The folder of the program. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * Runs a program in a terminal of its own and passes its keys and its output on. Node.js has no way to open a terminal. It is one column too
 * narrow for the side with the agents, so that the texts that are looked for stand in one line.
 */
const TERMINAL = `
import fcntl, os, pty, select, struct, sys, termios
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 99, 0, 0))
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
  const check = fileURLToPath(new URL("fake-check.mjs", import.meta.url));
  const checked = `case "$PI_CODING_AGENT_DIR" in *dgrm-check-*) exec "${process.execPath}" "${check}" ;; esac`;
  writeFileSync(pi, `#!/bin/sh\n[ "$1" = --version ] && echo "\${FAKE_PI_VERSION:-1.11.0}" && exit\n${checked}\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 });
  writeFileSync(join(r.dir, "session-1.jsonl"), `${JSON.stringify({ type: "session", version: 3, id: "made-up", cwd: r.dir })}\n`);
  // GitHub is never asked by a test. `prepare` can put another stand-in for curl there.
  const tools = join(r.dir, "tools");
  mkdirSync(tools);
  writeFileSync(join(tools, "curl"), "#!/bin/sh\nexit 6\n", { mode: 0o755 });
  // Never the settings and the plugins of the person who runs the test.
  const own = { DOGR_COMMANDER_CONFIG: join(r.dir, "settings.json"), PI_CODING_AGENT_DIR: join(r.dir, "agent") };
  const env = { ...r.env, PATH: `${tools}:${r.env.PATH}`, DOGR_PI: pi, ...own, XDG_STATE_HOME: join(r.dir, "state"), TERM: "xterm-256color", ...prepare(r.dir) };
  const child = spawn("python3", ["-c", TERMINAL, process.execPath, join(home, "current/bin/dgrm.js"), ...options], { env: env as NodeJS.ProcessEnv });
  t.after(() => child.kill());
  let written = "";
  child.stdout.on("data", (data) => (written += data));
  child.stderr.on("data", (data) => (written += data));
  const ended = new Promise((resolve) => child.on("close", resolve));
  return {
    ...{ r, child, ended },
    /** What was written, with everything that is for the terminal. */
    raw: () => written,
    text: () => stripTerminalSequences(written),
    clear: () => void (written = ""),
    /** Comes back to the window after a break, with a key that changes nothing. */
    back: async () => {
      await sleep(5_200);
      child.stdin.write("\x1b[C");
    },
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
  const { r, child, ended, text, clear, back, holder, starts } = start(t, home, ["--thinking", "low"]);

  await until(() => text().includes("dgrm 0.2.0 · first"), "the older version runs", text);
  const { pid, folder, token } = holder();
  // The claim leads to the open question, and its token says whose it is.
  assert.equal(folder, join(realpathSync(r.dir), "state/dogr-pi-commander", /[^/]*$/.exec(folder)![0]));
  assert.match(folder, /\/[0-9a-f]{16}$/);
  const ask = () => JSON.parse(readFileSync(join(folder, "ask.json"), "utf8"));
  assert.deepEqual(ask(), { schema: "dogr-pi-commander.ask/1", token, version: "0.2.0", closed: [] });
  assert.deepEqual(readdirSync(join(home, "0.2.0", "users")), [String(pid)]);
  assert.ok(!text().includes("is installed"));
  child.stdin.write("half a text");

  use("0.2.1");
  await back();
  await until(() => text().includes("dgrm 0.2.1 is installed. This window still runs 0.2.0."), "the update is seen", text);
  child.stdin.write("\x12");
  await until(() => text().includes("dgrm 0.2.1 does not start, so 0.2.0 goes on here."), "a version that cannot start is not taken", text);
  assert.match(text(), /made-up damage/);
  assert.equal(starts().length, 1);

  use("0.3.0");
  await back();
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
  // Nobody uses the older ones any more. The last one that worked stays, and not the damaged one after it.
  await until(() => !existsSync(join(home, "0.2.1")), "the damaged one goes", text);
  assert.deepEqual(readdirSync(home).sort(), ["0.2.0", "0.3.0", "current"]);

  child.stdin.write("\x03\x04");
  assert.equal(await ended, 0, text());
  assert.equal(holder() ?? null, null);
  assert.equal(existsSync(join(folder, "ask.json")), false);
  assert.deepEqual(readdirSync(join(home, "0.3.0", "users")), []);
});

test("phone: the restart asked from there keeps the process, the conversation and the draft, but not while a form is open", async (t) => {
  const { home, use } = install(t, ["0.2.0", "0.2.1", "0.3.0"]);
  writeFileSync(join(home, "0.2.1", "src", "ui", "run.ts"), 'throw new Error("made-up damage");\n');
  const { r, child, ended, text, holder, starts } = start(t, home, []);
  await until(() => text().includes("dgrm 0.2.0 · first"), "the older version runs", text);
  const { pid, folder, token } = holder();
  /** What the phone is told; empty while the file is not there, as during the change. */
  const ask = (): any => {
    try {
      return JSON.parse(readFileSync(join(folder, "ask.json"), "utf8"));
    } catch {
      return {};
    }
  };
  /** Sends a request as Collie does and waits for what became of it. */
  const send = async (wish: object) => {
    const request = randomUUID();
    const file = join(folder, "replies", request);
    writeFileSync(`${file}.tmp`, JSON.stringify({ schema: "dogr-pi-commander.reply/1", at: Date.now(), token, ...wish }));
    renameSync(`${file}.tmp`, `${file}.json`);
    const result = () => ask().replies?.find((one: any) => one.request === request);
    await until(() => result() !== undefined, "the phone is told what became of it", text);
    return result().why ?? result().outcome;
  };

  // The window looks at the start, and once more when the question on the network is answered.
  await sleep(1_000);
  use("0.2.1");
  await until(() => ask().renewal?.version === "0.2.1", "the phone is told, although nobody is at the computer", text);
  assert.ok(!text().includes("is installed."));
  assert.equal(await send({ renew: "0.2.1" }), "taken");
  await until(() => ask().renewal?.failed === "check", "a version that cannot start is not taken", text);
  assert.deepEqual([ask().version, holder().token, starts().length], ["0.2.0", token, 1]);
  assert.ok(!JSON.stringify(ask()).includes("made-up damage"));

  use("0.3.0");
  await until(() => ask().renewal?.version === "0.3.0", "the next one is offered", text);
  assert.deepEqual(ask().renewal, { version: "0.3.0", step: "offered" });
  child.stdin.write("ask me\r");
  await until(() => ask().open?.kind === "form", "a form is open", text);
  assert.equal(await send({ renew: "0.3.0" }), "open");
  const { id, questions } = ask().open;
  assert.equal(await send({ ask: id, answers: [{ question: questions[0].id, chosen: [0] }] }), "taken");
  await sleep(600);
  child.stdin.write("half a text");
  await until(() => text().includes("half a text"), "a draft is in the box", text);
  assert.equal(await send({ renew: "0.3.0" }), "taken");
  await until(() => ask().version === "0.3.0", "the newer version runs", text);
  assert.equal(holder().pid, pid, "it is the same process");
  assert.notEqual(holder().token, token);
  assert.equal(ask().renewal, undefined);
  await until(() => starts().length === 2, "pi runs again", text);
  const { args } = starts()[1];
  assert.equal(args[args.indexOf("--session") + 1], join(r.dir, "session-1.jsonl"));
  await until(() => text().split("Commander · dgrm 0.3.0")[1]?.includes("half a text") === true, "the draft is in the box again", text);
  child.stdin.write("\x03\x04");
  assert.equal(await ended, 0, text());
});

test("published: the button installs the newest version and goes on with it in the same terminal", async (t) => {
  const { home } = install(t, ["0.2.0"]);
  const { r, child, ended, text, holder } = start(t, home, [], (dir) => {
    const files = join(dir, "files/dogr-pi-commander-made-up");
    for (const name of ["bin", "src", "extensions", "prompts", "package-lock.json"]) cpSync(join(ROOT, name), join(files, name), { recursive: true });
    writeFileSync(join(files, "package.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")), version: "0.3.0" }));
    const archive = join(dir, "download.tar.gz");
    assert.equal(spawnSync("tar", ["-czf", archive, "-C", join(dir, "files"), "dogr-pi-commander-made-up"]).status, 0);
    const answers = `*info/refs*) echo "0 refs/tags/v0.3.0" ;;\n*/v0.3.0/install.sh) cat "${ROOT}/install.sh" ;;\n*) exec /usr/bin/curl "$@" ;;`;
    writeFileSync(join(dir, "tools/curl"), `#!/bin/sh\ncase "$*" in\n${answers}\nesac\n`, { mode: 0o755 });
    // The packages are those of this folder.
    writeFileSync(join(dir, "tools/npm"), `#!/bin/sh\nln -s "${join(ROOT, "node_modules")}" node_modules\n`, { mode: 0o755 });
    return { DGRM_ARCHIVE: `file://${archive}`, DGRM_BIN: join(dir, "own-bin") };
  });
  await until(() => text().includes("dgrm 0.3.0 is out. This window still runs 0.2.0."), "it is found at the start", text);
  const { pid } = holder();
  child.stdin.write("half a text");
  assert.deepEqual(readdirSync(home).sort(), ["0.2.0", "current"], "nothing comes by itself");
  child.stdin.write("\x12");
  await until(() => text().includes("Installing dgrm 0.3.0..."), "it is installed", text);
  await until(() => text().includes("dgrm 0.3.0 · first"), "the newer version runs", text);
  assert.equal(holder().pid, pid, "it is the same process");
  assert.deepEqual(readdirSync(home).sort(), ["0.2.0", "0.3.0", "current"], "the one before stays");
  assert.deepEqual(readdirSync(join(r.dir, "own-bin")), ["dgrm"]);
  // The text that was not sent came along, so the first key only empties the box.
  child.stdin.write("\x03\x04");
  assert.equal(await ended, 0, text());
});

test("unstarted: when the pi of a newer version ends at once, the older versions are still there and the last one is named", async (t) => {
  const { home, use } = install(t, ["0.1.0", "0.2.0", "0.3.0"]);
  use("0.2.0");
  const { child, ended, text, back, holder } = start(t, home, [], () => ({ FAKE_BROKEN: join(realpathSync(home), "0.3.0/extensions/commander.ts") }));
  await until(() => text().includes("dgrm 0.2.0 · first"), "the older version runs", text);
  use("0.3.0");
  await back();
  await until(() => text().includes("dgrm 0.3.0 is installed."), "the update is seen", text);
  child.stdin.write("\x12");
  assert.equal(await ended, 1, text());
  assert.match(text(), /made-up failure/);
  assert.ok(text().includes(`The version before is still there: ${join(realpathSync(home), "0.2.0/bin/dgrm.js")}`), text().slice(-600));
  assert.ok(existsSync(join(home, "0.2.0/bin/dgrm.js")));
  assert.equal(holder() ?? null, null);
});

test("crash: a pi that ends with an error comes back once, with the conversation and the text that was not sent, and not a second time", async (t) => {
  const { home } = install(t, ["0.2.0"]);
  const { r, child, ended, text, clear, holder, starts, raw } = start(t, home, ["--thinking", "low"]);
  await until(() => text().includes("dgrm 0.2.0 · first"), "the commander runs", text);
  const { pid } = holder();
  child.stdin.write("crash later\r");
  await sleep(200);
  clear();
  child.stdin.write("half a text");
  await until(() => /pi ended unexpectedly[^]*ended by SIGKILL/.test(text().replace(/\s+/g, " ")), "the window says why it was started again", text);
  await until(() => text().includes("half a text"), "the text is in the box again", text);
  await until(() => starts().length === 2, "pi runs again", text);
  assert.equal(holder().pid, pid, "it is the same process");
  const [before, after] = starts();
  assert.deepEqual([before.renewed, before.crashed, after.renewed, after.crashed], [undefined, undefined, "1", "1"]);
  assert.equal(after.args[after.args.indexOf("--session") + 1], join(r.dir, "session-1.jsonl"));
  assert.equal(after.args[after.args.indexOf("--thinking") + 1], "low");

  await sleep(300);
  child.stdin.write("\x03");
  await sleep(100);
  child.stdin.write("crash\r");
  assert.equal(await ended, 1, text());
  // Read as it was written: what strips the colours takes the beginning of this line for one.
  assert.match(raw(), /pi ended unexpectedly twice within ten minutes, so the commander stays closed[^]*exit status was 1\. made-up crash/);
  assert.equal(starts().length, 2);
  assert.equal(holder() ?? null, null);
});

test("crash: a pi that a signal asked to end does not come back", async (t) => {
  const { home } = install(t, ["0.2.0"]);
  const { child, ended, text, holder, starts } = start(t, home, []);
  await until(() => text().includes("dgrm 0.2.0 · first"), "the commander runs", text);
  child.stdin.write("end by signal\r");
  assert.equal(await ended, 143, text());
  assert.equal(starts().length, 1);
  assert.equal(holder() ?? null, null);
});

test("untested: a pi that is newer than the tested ones starts all the same, and the window says so", async (t) => {
  const { home } = install(t, ["0.2.0"]);
  const { child, ended, text } = start(t, home, [], () => ({ FAKE_PI_VERSION: "99.0.0" }));
  await until(() => text().includes("pi 99.0.0 is newer than"), "the window says it", text);
  await until(() => text().includes("dgrm 0.2.0 · first"), "the commander runs", text);
  child.stdin.write("\x04");
  assert.equal(await ended, 0, text());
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
