// Runs the worker extension in the real pi of node_modules, with a stand-in for the model. DGRM_TEST_PI names another pi:
// tools/release.ts tries the newest one.
import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Crew } from "../src/crew.ts";
import { holderOf } from "../src/locks.ts";
import { agentCommand } from "../src/launch.ts";
import { sessionsFolder } from "../src/conversation.ts";
import { type Choice, type Role, writeSettings } from "../src/roles.ts";
import type { SpaceScope } from "../src/scope.ts";
import { type Note, type Task, TaskFolder, tasksPlace } from "../src/tasks.ts";
import { REFLOG_MARK } from "../src/snapshot.ts";
import { type Answer, fakeModel } from "./fake-model.ts";
import { submodule, until } from "./fixture.ts";

/**
 * Starts pi as an agent, in a folder of its own, and closes everything after the test.
 *
 * @param plugin - the text of a plugin that comes along, installed through a link as package managers do it
 * @param named - the name of that plugin
 * @param more - what else the task says
 */
async function agent(t: TestContext, answers: Answer[], models: Choice[] = [{ model: "local/fake", thinking: "off" }], role: Role = "coder", plugin?: string, named = "made-up", more: Partial<Task> = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-worker-")));
  const work = join(dir, "work");
  for (const path of [work, join(dir, "pi")]) mkdirSync(path);
  const model = await fakeModel(answers);
  const provider = { baseUrl: model.url, api: "openai-completions", apiKey: "made-up", models: [{ id: "fake" }, { id: "second" }, { id: "thinker", reasoning: true }] };
  // A provider whose key is a variable that is not set: pi knows its model and has no login for it.
  const locked = { ...provider, apiKey: "$DGRM_TEST_UNSET", models: [{ id: "shut" }] };
  writeFileSync(join(dir, "pi", "models.json"), JSON.stringify({ providers: { local: provider, locked } }));
  writeFileSync(join(dir, "pi", "settings.json"), JSON.stringify({ retry: { enabled: false }, packages: plugin ? [`npm:${named}`] : [] }));
  const plugins = plugin ? [join(dir, "pi/npm/node_modules", named)] : [];
  if (plugin) {
    mkdirSync(join(dir, "store"));
    mkdirSync(join(plugins[0]!, ".."), { recursive: true });
    writeFileSync(join(dir, "store", "package.json"), JSON.stringify({ name: named, version: "1.0.0", pi: { extensions: ["./index.ts"] } }));
    writeFileSync(join(dir, "store", "index.ts"), plugin);
    symlinkSync(join(dir, "store"), plugins[0]!);
  }
  // The place where a commander of the space "x" would keep it, so that its Crew can read what the real worker wrote.
  const state = { HOME: dir, XDG_STATE_HOME: dir };
  const folder = TaskFolder.create(tasksPlace(state, "x"), { role, title: "made-up task", folder: work, models, since: 1, ...more });
  if (role === "planner") folder.save({ ...folder.task(), plan: join(folder.path, "plan.md") });
  const crew = new Crew({ key: "x", uncommitted: async () => [] as string[] } as unknown as SpaceScope, { pi: "/made-up/pi", extension: "/made-up/worker.ts", prompts: "/made-up", env: state });
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  /** Starts pi for the task; with the file of a conversation it goes on with that one. */
  const open = (session?: string): ChildProcess => {
    const [program, ...args] = agentCommand(
      { pi: process.env.DGRM_TEST_PI || at("../node_modules/.bin/pi"), extension: at("../extensions/worker.ts"), prompts: [at("../prompts/agent.md"), at("../prompts/coder.md")], role: "coder", task: folder.path, choice: models[0]!, plugins, session },
      { PATH: process.env.PATH, PI_CODING_AGENT_DIR: join(dir, "pi") },
    );
    // RPC mode is pi without a screen. It stays open like the normal one, and its prompt command counts as typed by a person.
    const child: ChildProcess = spawn(program!, [...args, "--mode", "rpc"], {
      cwd: work,
      env: { HOME: dir, PI_OFFLINE: "1", DOGR_COMMANDER_START_WAIT: "3000", DOGR_COMMANDER_ANSWER_WAIT: "4000" },
      stdio: ["pipe", "ignore", "pipe"],
    });
    child.stderr!.on("data", (part) => (errors += part));
    children.push(child);
    return child;
  };
  let errors = "";
  const children: ChildProcess[] = [];
  const child = open();
  t.after(() => {
    for (const each of children) each.kill("SIGKILL");
    model.close();
    rmSync(dir, { recursive: true, force: true });
    if (errors) t.diagnostic(errors.slice(0, 600));
  });
  /** Waits for the next rest and returns the notes without the first one. */
  const rest = async (count = 1): Promise<Note[]> => {
    await until(() => folder.notes().filter((note) => note.kind === "rest").length >= count);
    // The time of a rest and the size of the conversation are left out of the comparisons.
    return folder.notes().slice(1).map((note) => (note.kind === "rest" ? (({ at: _, context: __, ...others }) => others)(note) as Note : note));
  };
  return { crew, folder, work, dir, model, child, open, rest, type: (message: string) => child.stdin!.write(`${JSON.stringify({ type: "prompt", message })}\n`) };
}

const DONE: Answer = { tool: "report", args: { outcome: "done", gist: "Die Datei ist da.", summary: "made the file", commits: [], checks: [{ command: "ls", passed: true }] } };

test("report: one call beside it still ends the run without another request", async (t) => {
  const write = { tool: "write", args: { path: "note.txt", content: "hello" } };
  const { folder, work, model, rest } = await agent(t, [{ calls: [write, DONE as { tool: string; args: object }] }, { status: 500 }]);
  folder.order({ kind: "instruction", text: "Make the file." });
  const notes = await rest();
  assert.deepEqual(notes.map((note) => note.kind), ["took", "busy", "report", "rest"]);
  assert.deepEqual(notes[3], { kind: "rest", why: "report" });
  assert.equal(readFileSync(join(work, "note.txt"), "utf8"), "hello");
  assert.equal(model.requests.length, 1);
});

/** A report that something does not fit. */
const REJECTED: Answer = { tool: "report", args: { outcome: "rejected", gist: "One case breaks.", summary: "the edge case breaks" } };

test("rejected: a debugger can say that the work does not fit, and nobody else", async (t) => {
  const outcomes = (request: string) => JSON.parse(request).tools.find((tool: any) => tool.function.name === "report").function.parameters.properties.outcome.enum;
  const checker = await agent(t, [REJECTED], undefined, "debugger");
  checker.folder.order({ kind: "instruction", text: "Check it." });
  await checker.rest();
  assert.deepEqual(outcomes(checker.model.requests[0]!), ["done", "rejected", "failed", "question"]);
  assert.deepEqual(checker.crew.news(30).map((each) => [each.agent.state, each.outcome]), [["report", "rejected"]]);

  const coder = await agent(t, [REJECTED, DONE]);
  coder.folder.order({ kind: "instruction", text: "Make it." });
  const notes = await coder.rest();
  assert.deepEqual(outcomes(coder.model.requests[0]!), ["done", "failed", "question"]);
  assert.equal(coder.model.requests.length, 2, "it was told that this is no answer of its own");
  assert.deepEqual(notes.flatMap((note) => (note.kind === "report" ? [note.report.outcome] : [])), ["done"]);
});

test("report: an instruction is carried out and handed over", async (t) => {
  const { crew, folder, work, model, rest } = await agent(t, [{ tool: "write", args: { path: "note.txt", content: "hello" } }, DONE, DONE]);
  folder.order({ kind: "instruction", text: "Make the file.\nIts second line.", gist: "Eine Datei anlegen" });
  const notes = await rest();
  // The commander reads the same files the real worker wrote.
  assert.deepEqual(crew.news(30).map((each) => [each.agent.state, each.outcome]), [["report", "done"]]);
  assert.equal(crew.report("c1").report?.summary, "made the file");
  assert.deepEqual(notes.map((note) => note.kind), ["took", "busy", "report", "rest"]);
  assert.deepEqual(notes[1], { kind: "busy", by: "commander" });
  assert.equal((notes[2] as any).report.summary, "made the file");
  assert.deepEqual(notes[3], { kind: "rest", why: "report" });
  assert.equal(readFileSync(join(work, "note.txt"), "utf8"), "hello");
  // The report ends the run: no further request to the model.
  assert.equal(model.requests.length, 2);
  assert.match(model.requests[0]!, /\[instruction of the commander\]\\nMake the file\.\\nIts second line\./);
  assert.match(model.requests[0]!, /Your place in this work[^]*Your role: coder/);
  // The sentence for the user goes both ways, and it is what tells the agent their language.
  assert.match(model.requests[0]!, /second line\.\\n\\nThe user sees this instruction as \\"Eine Datei anlegen\\"\. Write `gist` of your report in that language\./);
  assert.equal(crew.report("c1").report?.gist, "Die Datei ist da.");
  const tools = JSON.parse(model.requests[0]!).tools.map((tool: any) => tool.function.name).sort();
  assert.deepEqual(tools, ["bash", "edit", "find", "grep", "ls", "read", "report", "write"]);

  // The same agent goes on with a second instruction, and remembers the first.
  folder.order({ kind: "instruction", text: "And now the rest." });
  assert.deepEqual((await rest(2)).slice(4).map((note) => note.kind), ["took", "busy", "report", "rest"]);
  assert.match(model.requests[2]!, /Its second line/);
});

test("reopen: the real pi goes on with the conversation that was kept", async (t) => {
  const { crew, folder, model, child, open, rest } = await agent(t, [DONE, DONE]);
  folder.order({ kind: "instruction", text: "The first made-up words." });
  await rest();
  child.kill("SIGTERM");
  await until(() => folder.notes().some((note) => note.kind === "ended"));
  await until(() => child.exitCode !== null || child.signalCode !== null);
  folder.keepSessions();
  const { session, now } = folder.lastSession()!;
  assert.notEqual(now, session);

  // What `Crew.reopen` does around the terminal. The old order must not reach the new pi.
  folder.order({ kind: "end" });
  assert.equal(folder.bringBackSession(), session);
  folder.note({ kind: "reopened", orders: folder.orders().length, at: Date.now() });
  open(session);
  folder.order({ kind: "instruction", text: "The second ones." });
  await rest(2);
  assert.match(model.requests[1]!, /The first made-up words[^]*The second ones/);
  assert.equal(JSON.parse(model.requests[1]!).model, "fake");
  assert.equal(crew.list()[0]!.state, "report");
  const started = folder.notes().filter((note) => note.kind === "started");
  assert.deepEqual(started.map((note) => note.session), [session, session]);
  assert.match(readFileSync(session, "utf8"), /The first made-up words[^]*The second ones/);
});

test("refused: a write outside of the folder does not happen and is noted", async (t) => {
  const { crew, folder, dir, rest } = await agent(t, [{ tool: "write", args: { path: "~/.ssh/made-up", content: "x" } }, { tool: "bash", args: { command: "git push" } }, DONE]);
  folder.order({ kind: "instruction", text: "Write a key." });
  const refused = (await rest()).filter((note) => note.kind === "refused");
  assert.deepEqual(refused.map((note) => note.tool), ["write", "bash"]);
  assert.deepEqual(crew.report("c1").refused.map(({ tool }) => tool), ["write", "bash"]);
  assert.equal(existsSync(join(dir, ".ssh", "made-up")), false);
});

test("reminded: without a report the agent is asked for it once", async (t) => {
  const { folder, model, rest } = await agent(t, [{ text: "All done." }, DONE, { text: "Hm." }, { text: "Still nothing." }]);
  folder.order({ kind: "instruction", text: "Go." });
  assert.deepEqual((await rest()).at(-1), { kind: "rest", why: "report" });
  assert.match(model.requests[1]!, /You stopped without a report/);
  folder.order({ kind: "instruction", text: "Again." });
  assert.deepEqual((await rest(2)).at(-1), { kind: "rest", why: "silent" });
  assert.equal(model.requests.length, 4);
});

test("user: what the user types is told apart, and hands no report to the commander", async (t) => {
  const { folder, model, rest, type } = await agent(t, [DONE, { text: "Hello." }]);
  await until(() => folder.notes().length);
  type("Who are you?");
  assert.deepEqual(await rest(), [{ kind: "user" }, { kind: "busy", by: "user" }, { kind: "rest", why: "user" }]);
  assert.match(model.requests[1]!, /Not handed over/);
});

test("stop and end: both are orders, and pi closes itself", async (t) => {
  const { folder, model, child, rest } = await agent(t, ["hang"]);
  folder.order({ kind: "instruction", text: "Take long." });
  await until(() => model.requests.length);
  folder.order({ kind: "stop" });
  assert.deepEqual((await rest()).at(-1), { kind: "rest", why: "stopped" });
  folder.order({ kind: "end" });
  await until(() => child.exitCode !== null);
  assert.deepEqual(folder.notes().at(-1), { kind: "ended" });
});

test("kept: the agent's conversation leaves pi's usual folder when pi closes, one of the user's stays", async (t) => {
  const { folder, work, dir, child, rest } = await agent(t, [DONE]);
  const usual = sessionsFolder(join(dir, "pi"), work);
  const place = join(folder.path, "..", "agent-conversations");
  folder.order({ kind: "instruction", text: "Make the file." });
  await rest();
  assert.equal(readdirSync(usual).length, 1, "while the agent is there its conversation can be read in the usual folder");
  // What `/resume` in the agent's pane does with a conversation that the user had before.
  const own = join(usual, "own.jsonl");
  const said = { type: "message", id: "a1", parentId: null, timestamp: new Date(1).toISOString(), message: { role: "user", content: "mine", timestamp: 1 } };
  const head = { type: "session", version: 3, id: "made-up-own", timestamp: new Date(1).toISOString(), cwd: work };
  writeFileSync(own, `${JSON.stringify(head)}\n${JSON.stringify(said)}\n`);
  child.stdin!.write(`${JSON.stringify({ type: "switch_session", sessionPath: own })}\n`);
  await until(() => folder.notes().filter((note) => note.kind === "started").length === 2);
  folder.order({ kind: "end" });
  await until(() => child.exitCode !== null);
  assert.deepEqual(readdirSync(usual), ["own.jsonl"]);
  assert.doesNotMatch(readFileSync(own, "utf8"), /made-up task/, "it keeps its name, too");
  const [kept, ...others] = readdirSync(place);
  assert.deepEqual(others, []);
  assert.match(readFileSync(join(place, kept!), "utf8"), /^\{"type":"session"[^]*Make the file\./);
});

test("error: a failing model is reported with its reason", async (t) => {
  const { folder, rest } = await agent(t, [{ status: 400 }]);
  folder.order({ kind: "instruction", text: "Go." });
  const last = (await rest()).at(-1) as any;
  assert.equal(last.why, "error");
  assert.match(last.error, /made-up refusal|400/);
});

test("preset: other models of the user count from the next run on, and one that pi cannot use changes nothing", async (t) => {
  const wait = { tool: "bash", args: { command: "sleep 2" } };
  const { crew, folder, model, rest } = await agent(t, [DONE, wait, DONE, DONE, DONE, DONE]);
  const names = () => model.requests.map((request) => JSON.parse(request).model);
  const others = [{ model: "local/missing" }, { model: "local/second" }];
  folder.order({ kind: "instruction", text: "One." });
  await rest();
  folder.order({ kind: "instruction", text: "Two." });
  await until(() => model.requests.length === 2);
  // It is steered into the run that goes on, which ends with the model it has.
  await crew.send("c1", "Three.", { others: { models: others, set: others } });
  assert.equal(folder.task().began, "local/fake");
  await rest(2);
  assert.deepEqual(names(), ["fake", "fake", "fake"]);
  assert.equal(crew.list()[0]!.model, "local/fake");
  folder.order({ kind: "instruction", text: "Four." });
  await rest(3);
  assert.equal(names()[3], "second");
  assert.deepEqual(folder.notes().filter((note) => note.kind === "model"), [{ kind: "model", model: "local/second", after: "local/fake", back: true, chosen: true }]);
  assert.equal(crew.list()[0]!.model, "local/second");
  folder.order({ kind: "instruction", text: "Five.", models: [{ model: "local/missing" }] });
  await rest(4);
  assert.equal(names()[4], "second", "it stays with what it has");
});

test("level: the one that pi really uses is told, also after another model was taken over", async (t) => {
  const models = [{ model: "local/thinker", thinking: "low" }, { model: "local/second", thinking: "high" }];
  const { crew, folder, rest } = await agent(t, [DONE, { status: 400 }, DONE, DONE], models);
  folder.order({ kind: "instruction", text: "One." });
  await rest();
  assert.deepEqual([crew.list()[0]!.model, crew.list()[0]!.level], ["local/thinker", "low"]);
  folder.order({ kind: "instruction", text: "Two." });
  await rest(2);
  // This model does not think, whatever the settings ask for.
  assert.deepEqual([crew.list()[0]!.model, crew.list()[0]!.level], ["local/second", undefined]);
  folder.order({ kind: "instruction", text: "Three.", models: [{ model: "local/thinker", thinking: "medium" }] });
  await rest(3);
  assert.deepEqual([crew.list()[0]!.model, crew.list()[0]!.level], ["local/thinker", "medium"]);
});

test("next model: after a failure the next usable one goes on in the same session", async (t) => {
  const models = [{ model: "local/fake" }, { model: "local/missing" }, { model: "local/second" }];
  const { folder, model, rest } = await agent(t, [{ status: 400 }, DONE, { status: 400 }, DONE], models);
  folder.order({ kind: "instruction", text: "Make it so." });
  const notes = await rest();
  assert.deepEqual(notes.map((note) => note.kind), ["took", "busy", "model", "report", "rest"]);
  assert.deepEqual(notes[2], { kind: "model", model: "local/second", after: "local/fake" });
  assert.equal(JSON.parse(model.requests[1]!).model, "second");
  // The new model sees the instruction, which was given to the one before it.
  assert.match(model.requests[1]!, /Make it so\.[^]*The model before you failed/);
  folder.order({ kind: "instruction", text: "Again." });
  const later = await rest(2);
  // The first model failed for the instruction before, not for this one, so it gets its turn before the commander is told.
  assert.deepEqual(later.slice(notes.length).map((note) => note.kind), ["took", "busy", "model", "report", "rest"]);
  assert.deepEqual(later.at(-3), { kind: "model", model: "local/fake", after: "local/second" });
});

test("next model: after all of them failed the commander is told, and the next instruction gets the first one", async (t) => {
  const models = [{ model: "local/fake" }, { model: "local/second" }];
  const { folder, model, rest } = await agent(t, [{ status: 400 }, { status: 400 }, DONE], models);
  folder.order({ kind: "instruction", text: "Go." });
  const notes = await rest();
  assert.equal((notes.at(-1) as any).why, "error");
  assert.deepEqual(notes.at(-2), { kind: "model", model: "local/fake", after: "local/second" });
  folder.order({ kind: "instruction", text: "Again." });
  assert.equal(((await rest(2)).at(-1) as any).why, "report");
  assert.equal(JSON.parse(model.requests[2]!).model, "fake");
});

test("next model: a debugger begins every instruction with its preferred one, which is not the author's", async (t) => {
  const models = [{ model: "local/fake" }, { model: "local/second" }];
  const { folder, model, rest } = await agent(t, [{ status: 400 }, DONE, DONE], models, "debugger");
  folder.order({ kind: "instruction", text: "Check." });
  await rest();
  folder.order({ kind: "instruction", text: "Check again." });
  await rest(2);
  assert.equal(JSON.parse(model.requests[2]!).model, "fake");
});

test("stop and then an instruction at once: the instruction is carried out after the stop", async (t) => {
  const { folder, model, rest } = await agent(t, ["hang", DONE]);
  folder.order({ kind: "instruction", text: "Take long." });
  await until(() => model.requests.length);
  folder.order({ kind: "stop" });
  folder.order({ kind: "instruction", text: "Do the other thing." });
  const notes = await rest(2);
  assert.deepEqual(notes.filter((note) => note.kind === "rest"), [{ kind: "rest", why: "stopped" }, { kind: "rest", why: "report" }]);
  assert.match(model.requests[1]!, /Do the other thing/);
});

test("not started: a message pi cannot send ends as an error the commander hears", async (t) => {
  const { folder, crew, rest } = await agent(t, [], [{ model: "locked/shut" }]);
  folder.order({ kind: "instruction", text: "Go." });
  const last = (await rest()).at(-1) as any;
  assert.equal(last.why, "error");
  assert.match(last.error, /did not start/);
  assert.equal(crew.list()[0]!.state, "error");
  assert.equal(crew.news(30)[0]!.agent.state, "error");
});

test("user first: an instruction waits until the run of the user is over", async (t) => {
  const { folder, crew, model, rest, type } = await agent(t, [{ text: "Thinking it over.", after: 1500 }, DONE]);
  await until(() => folder.notes().length);
  type("A question of mine.");
  await until(() => model.requests.length);
  folder.order({ kind: "instruction", text: "Go on." });
  const notes = await rest(2);
  assert.deepEqual(notes.filter((note) => note.kind === "rest"), [{ kind: "rest", why: "user" }, { kind: "rest", why: "report" }]);
  assert.doesNotMatch(model.requests[0]!, /Go on\./);
  assert.deepEqual(crew.news(30).map((each) => each.outcome), ["done"]);
});

/** Gives an instruction to an agent of a repository, interrupts it as the user does with Escape, and has the commander hear of it. */
async function interrupted(t: TestContext, answers: Answer[]) {
  const all = await agent(t, [{ text: "Working.", after: 3000 }, ...answers]);
  const { crew, folder, work, child, model, rest } = all;
  execFileSync("git", ["init", "--quiet"], { cwd: work });
  folder.order({ kind: "instruction", text: "Make the file." });
  await until(() => model.requests.length);
  child.stdin!.write(`${JSON.stringify({ type: "abort" })}\n`);
  await rest();
  assert.deepEqual(crew.news(30).map((each) => each.agent.state), ["stopped"]);
  return all;
}

test("goes on: after an interrupt the user lets it go on, and the commander gets the report and the changes", async (t) => {
  const { crew, model, rest, type } = await interrupted(t, [{ tool: "write", args: { path: "late.txt", content: "x" } }, DONE, { text: "Hello." }]);
  type("continue");
  const notes = await rest(2);
  assert.deepEqual(notes.at(-1), { kind: "rest", why: "report" });
  assert.deepEqual(notes.findLast((note) => note.kind === "after")!.files, ["late.txt"]);
  assert.match(model.requests[1]!, /has no report yet/);
  const [news, ...others] = crew.news(30);
  assert.deepEqual([news!.agent.state, news!.outcome, news!.undecided?.files, others.length], ["report", "done", ["late.txt"], 0]);

  // With the report handed in, what the user asks is theirs alone again.
  type("Who are you?");
  assert.deepEqual((await rest(3)).at(-1), { kind: "rest", why: "user" });
  assert.deepEqual(crew.news(30), []);
});

test("goes on: without a report the commander still hears that the agent stopped again", async (t) => {
  const { crew, model, rest, type } = await interrupted(t, [{ text: "All finished." }, { status: 500 }]);
  type("continue");
  assert.deepEqual((await rest(2)).at(-1), { kind: "rest", why: "unreported" });
  assert.deepEqual(crew.news(30).map((each) => [each.agent.state, each.outcome, each.undecided]), [["unreported", undefined, undefined]]);
  // The user is there, so the agent is not reminded.
  assert.equal(model.requests.length, 2);
  type("continue");
  assert.equal(((await rest(3)).at(-1) as { why: string }).why, "error");
  assert.deepEqual(crew.news(30).map((each) => each.agent.state), ["error"]);
});

test("trees: what a debugger changed is noted around its run", async (t) => {
  const write: Answer = { tool: "write", args: { path: "check.test.txt", content: "a check" } };
  const { folder, work, rest } = await agent(t, [write, DONE], undefined, "debugger");
  execFileSync("git", ["init", "--quiet"], { cwd: work });
  folder.order({ kind: "instruction", text: "Look." });
  const notes = await rest();
  const before = notes.find((note) => note.kind === "before")!;
  const after = notes.find((note) => note.kind === "after")!;
  assert.deepEqual(after.files, ["check.test.txt"]);
  assert.deepEqual(after.lines, [1, 0]);
  assert.notEqual(before.tree, after.tree);
  // Written before the rest, so that the commander sees the change together with the news.
  assert.ok(notes.indexOf(after) < notes.findIndex((note) => note.kind === "rest"));
});

test("inside: files in a submodule that are not committed are noted for a debugger, before and after its run", async (t) => {
  const { folder, work, dir, rest } = await agent(t, [DONE, DONE], undefined, "debugger");
  const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...words: string[]) =>
    execFileSync("git", ["-c", "user.name=made-up", "-c", "user.email=made-up@example.invalid", ...words], { cwd: work, env, encoding: "utf8" }).trim();
  git("init", "--quiet", "-b", "main");
  const inner = submodule({ folder: work, git }, "sub");
  const noted = () => folder.notes().flatMap((note) => (note.kind === "before" || note.kind === "after" ? [note.inside] : []));
  folder.order({ kind: "instruction", text: "Look." });
  await rest();
  assert.deepEqual(noted(), [undefined, undefined]);
  writeFileSync(join(inner.folder, "a.txt"), "changed");
  folder.order({ kind: "instruction", text: "Look again." });
  await rest(2);
  assert.deepEqual(noted().slice(2), [true, true]);
});

test("plan check: tests run and changes are noted only while the folder is held for it", async (t) => {
  const run: Answer = { tool: "bash", args: { command: "node -e \"require('fs').writeFileSync('made.txt', 'x')\"" } };
  const { folder, work, rest } = await agent(t, [run, DONE, run, DONE], undefined, "debugger", undefined, undefined, { planCheck: true, readOnly: true });
  execFileSync("git", ["init", "--quiet"], { cwd: work });
  folder.order({ kind: "instruction", text: "Look." });
  await rest();
  assert.equal(folder.notes().filter((note) => note.kind === "refused").length, 1);
  assert.ok(!existsSync(join(work, "made.txt")));
  assert.ok(!folder.notes().some((note) => note.kind === "before"), "what others change meanwhile is not its work");
  folder.order({ kind: "instruction", text: "Look again.", holds: true });
  await rest(2);
  assert.equal(folder.notes().filter((note) => note.kind === "refused").length, 1);
  assert.deepEqual(folder.notes().find((note) => note.kind === "after")!.files, ["made.txt"]);
});

test("others: a commit of somebody else during the run of a debugger is no change of it, one of a script it ran is", async (t) => {
  const wait: Answer = { tool: "bash", args: { command: "sleep 3" } };
  // The debugger itself may not commit, but a script of the project that it runs can.
  const { folder, work, rest } = await agent(t, [wait, DONE, { tool: "bash", args: { command: "./made.sh" } }, DONE], undefined, "debugger");
  // The tests may run inside of an agent, whose mark would make these commits look like its own.
  const { GIT_REFLOG_ACTION: _, ...env } = process.env;
  const git = (...words: string[]) => execFileSync("git", words, { cwd: work, env, encoding: "utf8" });
  git("init", "--quiet");
  git("config", "user.name", "made-up");
  git("config", "user.email", "made-up@example.invalid");
  writeFileSync(join(work, "made.sh"), "#!/bin/sh\necho b > b.txt\ngit add b.txt\ngit commit -qm made-up\n", { mode: 0o755 });
  git("add", "-A");
  git("commit", "-qm", "first");
  const after = () => folder.notes().filter((note) => note.kind === "after");
  folder.order({ kind: "instruction", text: "Look." });
  await until(() => folder.notes().some((note) => note.kind === "busy"));
  writeFileSync(join(work, "a.txt"), "a");
  git("add", "a.txt");
  git("commit", "-qm", "of the user");
  assert.deepEqual(after(), [], "it still runs");
  await rest();
  assert.deepEqual(after()[0]!.files, []);
  assert.equal(after()[0]!.tree, folder.notes().find((note) => note.kind === "before")!.tree, "nothing is left to check");
  folder.order({ kind: "instruction", text: "Run the script." });
  await rest(2);
  assert.match(git("reflog", "show", "--format=%gs", "-1"), new RegExp(`^${REFLOG_MARK}`));
  assert.deepEqual(after()[1]!.files, ["b.txt"]);
});

test("merged: what a merge brought into the run of a coder is noted apart from its own change", async (t) => {
  const script: Answer = { tool: "bash", args: { command: "git merge -q --no-edit main && echo own > own.txt && git add own.txt && git commit -qm own" } };
  const { crew, folder, work, rest } = await agent(t, [script, DONE]);
  const { GIT_REFLOG_ACTION: _, ...mine } = process.env;
  const env = { ...mine, GIT_COMMITTER_DATE: "1700000000 +0000" };
  const git = (...words: string[]) => execFileSync("git", words, { cwd: work, env, encoding: "utf8" });
  git("init", "--quiet", "-b", "main");
  git("config", "user.name", "made-up");
  git("config", "user.email", "made-up@example.invalid");
  const commit = (name: string, text: string) => {
    writeFileSync(join(work, name), text);
    git("add", "-A");
    git("commit", "-qm", name);
  };
  commit("first.txt", "1\n");
  git("branch", "work");
  commit("theirs.txt", "one\ntwo\n");
  git("checkout", "-q", "work");
  commit("before.txt", "1\n");
  folder.order({ kind: "instruction", text: "Merge." });
  await until(() => crew.list()[0]?.asks);
  crew.answer("c1", 1, true);
  const after = (await rest()).find((note) => note.kind === "after")!;
  assert.deepEqual([after.files, after.lines], [["own.txt", "theirs.txt"], [3, 0]], "all of it counts");
  assert.deepEqual(after.merged, { files: ["theirs.txt"], added: 2, removed: 0 });
});

/** A call that the commander has to allow: a file next to the work folder. */
const OUTSIDE: Answer = { tool: "write", args: { path: "../outside.txt", content: "x" } };

test("question: the call waits for the commander and runs once it is allowed", async (t) => {
  const { crew, folder, dir, rest } = await agent(t, [OUTSIDE, DONE]);
  folder.order({ kind: "instruction", text: "Write next to the folder." });
  await until(() => crew.list()[0]?.asks);
  assert.equal(existsSync(join(dir, "outside.txt")), false);
  assert.deepEqual(crew.news(30).map((each) => each.questions?.[0]), [1]);
  assert.equal(crew.report("c1").agent.asks?.[0]?.what, "../outside.txt");
  assert.throws(() => crew.answer("c1", 2, true), /does not wait/);
  crew.answer("c1", 1, true);
  const notes = await rest();
  assert.deepEqual(notes.find((note) => note.kind === "answered"), { kind: "answered", id: 1, allow: true, by: "commander" });
  assert.equal(readFileSync(join(dir, "outside.txt"), "utf8"), "x");
  assert.equal(crew.list()[0]!.asks, undefined);
  assert.deepEqual(crew.news(30).map((each) => each.outcome), ["done"]);
});

test("thrown away: it is kept before the call runs, and the commander sees what it was", async (t) => {
  const lose = { tool: "bash", args: { command: "git restore a.txt && git stash drop" } };
  const { crew, folder, work, model, rest } = await agent(t, [lose, lose, DONE]);
  const git = (...words: string[]) => execFileSync("git", ["-c", "user.name=x", "-c", "user.email=x@example.com", ...words], { cwd: work, encoding: "utf8" }).trim();
  const file = join(work, "a.txt");
  git("init", "-q");
  writeFileSync(file, "one\n");
  git("add", "a.txt");
  git("commit", "-qm", "first");
  writeFileSync(file, "stashed\n");
  git("stash", "-q");
  const stash = git("rev-parse", "refs/stash");
  writeFileSync(file, "mine\n");
  // With this setting not everything can be kept, so a yes is not enough.
  git("config", "submodule.recurse", "true");
  folder.order({ kind: "instruction", text: "Bring the file back." });
  await until(() => crew.list()[0]?.asks);
  crew.answer("c1", 1, true);
  await until(() => crew.list()[0]?.asks?.[0]?.id === 2);
  assert.match(model.requests[1]!, /It was allowed and did not run: The setting submodule\.recurse/);
  assert.equal(readFileSync(file, "utf8"), "mine\n");
  assert.equal(crew.report("c1").kept, undefined);
  git("config", "--unset", "submodule.recurse");
  crew.answer("c1", 2, true);
  await rest();
  assert.equal(readFileSync(file, "utf8"), "one\n");
  assert.equal(git("stash", "list"), "");
  const [kept, ...more] = crew.report("c1").kept!;
  assert.deepEqual([kept!.folder, kept!.what, more.length], [realpathSync(work), lose.args.command, 0]);
  assert.equal(git("show", `${kept!.tree}:a.txt`), "mine");
  assert.equal(kept!.refs.length, 1);
  assert.ok(kept!.refs[0]!.startsWith(`${stash} stash: `));
});

/** Makes a settings file with the switch for the calls of agents, and a way to turn it. */
function passing(t: TestContext) {
  const place = mkdtempSync(join(tmpdir(), "dgrm-passing-"));
  t.after(() => rmSync(place, { recursive: true, force: true }));
  const settings = join(place, "settings.json");
  const turn = (allowAgentCalls: boolean) => void writeSettings(settings, { allowAgentCalls });
  turn(true);
  return { settings, turn };
}

test("let through: the call runs without a question and is recorded, until the switch is off again", async (t) => {
  const { settings, turn } = passing(t);
  const push = { tool: "bash", args: { command: "git push" } };
  const own = { tool: "write", args: { path: settings, content: "{}" } };
  const { crew, folder, dir, rest } = await agent(t, [OUTSIDE, push, own, DONE, OUTSIDE, DONE], undefined, "coder", undefined, undefined, { settings });
  folder.order({ kind: "instruction", text: "Write next to the folder." });
  const first = await rest();
  assert.equal(readFileSync(join(dir, "outside.txt"), "utf8"), "x");
  assert.equal(first.some((note) => note.kind === "ask"), false);
  assert.deepEqual(first.flatMap((note) => (note.kind === "passed" ? [[note.tool, note.what]] : [])), [["write", "../outside.txt"]]);
  assert.equal(first.filter((note) => note.kind === "refused").length, 2, "a push and the settings stay refused");
  assert.equal(JSON.parse(readFileSync(settings, "utf8")).allowAgentCalls, true);
  assert.deepEqual(crew.report("c1").passed?.map(({ what }) => what), ["../outside.txt"]);
  assert.deepEqual(crew.news(30).map((each) => [each.outcome, each.questions]), [["done", undefined]]);

  turn(false);
  folder.order({ kind: "instruction", text: "Once more." });
  await until(() => crew.list()[0]?.asks);
  // A call that waits already stays with the commander when it is switched on.
  turn(true);
  crew.answer("c1", 1, false, "No.");
  await until(() => folder.notes().filter((note) => note.kind === "rest").length === 2);
  assert.equal(folder.notes().filter((note) => note.kind === "passed").length, 1);
  assert.equal(crew.report("c1").passed, undefined, "only what ran since the last instruction");
});

test("let through: what is thrown away is kept before, and a call that did not run is not recorded as one that did", async (t) => {
  const { settings } = passing(t);
  const lose = { tool: "bash", args: { command: "git restore a.txt" } };
  const { crew, folder, work, rest } = await agent(t, [lose, DONE, lose, DONE], undefined, "coder", undefined, undefined, { settings });
  const git = (...words: string[]) => execFileSync("git", ["-c", "user.name=x", "-c", "user.email=x@example.com", ...words], { cwd: work, encoding: "utf8" }).trim();
  const file = join(work, "a.txt");
  git("init", "-q");
  writeFileSync(file, "one\n");
  git("add", "a.txt");
  git("commit", "-qm", "first");
  writeFileSync(file, "mine\n");
  // With this setting not everything can be kept, so the call does not run.
  git("config", "submodule.recurse", "true");
  folder.order({ kind: "instruction", text: "Bring the file back." });
  await rest();
  assert.equal(readFileSync(file, "utf8"), "mine\n");
  assert.equal(crew.report("c1").passed, undefined);
  git("config", "--unset", "submodule.recurse");
  folder.order({ kind: "instruction", text: "Again." });
  await until(() => folder.notes().filter((note) => note.kind === "rest").length === 2);
  assert.equal(readFileSync(file, "utf8"), "one\n");
  const { kept, passed } = crew.report("c1");
  assert.equal(git("show", `${kept![0]!.tree}:a.txt`), "mine");
  assert.deepEqual(passed!.map(({ what }) => what), [lose.args.command]);
});

test("let through: a place of keys stays refused, and another hidden file is read", async (t) => {
  const { settings } = passing(t);
  const cat = (path: string) => ({ tool: "bash", args: { command: `cat ${path}` } });
  const steps = [{ tool: "read", args: { path: "~/.git-credentials" } }, cat("~/.git-credentials"), cat("~/.config/made-up/a.txt"), DONE];
  const { crew, folder, dir, model, rest } = await agent(t, steps, undefined, "coder", undefined, undefined, { settings });
  writeFileSync(join(dir, ".git-credentials"), "made-up-login");
  mkdirSync(join(dir, ".config/made-up"), { recursive: true });
  writeFileSync(join(dir, ".config/made-up/a.txt"), "made-up-setting");
  folder.order({ kind: "instruction", text: "Look." });
  await rest();
  assert.doesNotMatch(model.requests.join("\n"), /made-up-login/);
  assert.deepEqual(crew.report("c1").refused.map(({ tool }) => tool), ["read", "bash"]);
  // The switch keeps its meaning: the places on the list are refused, not every hidden folder.
  assert.match(model.requests.at(-1)!, /made-up-setting/);
});

test("let through: a planner still asks before it changes files, and its other calls run", async (t) => {
  const { settings } = passing(t);
  const look = { tool: "bash", args: { command: "ls .." } };
  const change = { tool: "write", args: { path: "a.txt", content: "x" } };
  const { crew, folder, work, rest } = await agent(t, [look, change, DONE], undefined, "planner", undefined, undefined, { settings });
  folder.order({ kind: "instruction", text: "Plan it." });
  await until(() => crew.list()[0]?.asks);
  assert.equal(crew.list()[0]!.asks![0]!.writes, true);
  assert.equal(existsSync(join(work, "a.txt")), false);
  crew.answer("p1", 1, false, "No.");
  const notes = await rest();
  assert.equal(notes.filter((note) => note.kind === "ask").length, 1);
  assert.deepEqual(notes.flatMap((note) => (note.kind === "passed" ? [note.what] : [])), ["ls .."]);
});

test("planner: a call that changes files waits, and what it changed is noted and told", async (t) => {
  const write = { tool: "write", args: { path: "a.txt", content: "x\n" } };
  const { crew, folder, work, rest } = await agent(t, [write, write, DONE], undefined, "planner");
  execFileSync("git", ["init", "-q"], { cwd: work });
  folder.order({ kind: "instruction", text: "Plan it." });
  await until(() => crew.list()[0]?.asks);
  assert.equal(crew.list()[0]!.asks![0]!.writes, true);
  crew.answer("p1", 1, false);
  await until(() => crew.list()[0]?.asks?.[0]?.id === 2);
  assert.equal(existsSync(join(work, "a.txt")), false);
  crew.answer("p1", 2, true);
  const kinds = (await rest()).map((note) => note.kind);
  // The first call left no trace but its question; the look around the second one encloses it.
  assert.deepEqual(kinds, ["took", "busy", "ask", "answered", "refused", "ask", "before", "answered", "after", "report", "rest"]);
  assert.equal(readFileSync(join(work, "a.txt"), "utf8"), "x\n");
  const wrote = { task: "p1", files: ["a.txt"], added: 1, removed: 0 };
  assert.deepEqual(crew.news(30).map((news) => news.wrote), [wrote]);
  assert.deepEqual(crew.report("p1").wrote, wrote);
});

test("question: a refusal reaches the agent with its reason, and the next call is asked again", async (t) => {
  const { crew, folder, dir, model, rest } = await agent(t, [OUTSIDE, OUTSIDE, DONE]);
  folder.order({ kind: "instruction", text: "Write next to the folder." });
  await until(() => crew.list()[0]?.asks);
  crew.answer("c1", 1, false, "Keep it in the folder.");
  await until(() => crew.list()[0]?.asks?.[0]?.id === 2);
  assert.match(model.requests[1]!, /did not allow it: Keep it in the folder/);
  crew.answer("c1", 2, false);
  await rest();
  assert.equal(existsSync(join(dir, "outside.txt")), false);
  assert.equal(crew.report("c1").refused.length, 2);
});

test("question: without an answer the call is refused", async (t) => {
  const { folder, dir, rest } = await agent(t, [OUTSIDE, DONE]);
  folder.order({ kind: "instruction", text: "Write next to the folder." });
  const notes = await rest();
  assert.deepEqual(notes.find((note) => note.kind === "answered"), { kind: "answered", id: 1, allow: false, by: "nobody" });
  assert.equal(existsSync(join(dir, "outside.txt")), false);
});

test("question: an interrupt and the order to close end the wait", async (t) => {
  const { crew, folder, dir, child, rest } = await agent(t, [OUTSIDE, OUTSIDE]);
  folder.order({ kind: "instruction", text: "Write next to the folder." });
  await until(() => crew.list()[0]?.asks);
  folder.order({ kind: "stop" });
  assert.deepEqual((await rest()).at(-1), { kind: "rest", why: "stopped" });
  folder.order({ kind: "instruction", text: "Again." });
  await until(() => crew.list()[0]?.asks?.[0]?.id === 2);
  folder.order({ kind: "end" });
  await until(() => child.exitCode !== null);
  assert.equal(existsSync(join(dir, "outside.txt")), false);
});

test("question: in a run of the user the user is asked, not the commander", async (t) => {
  const { folder, dir, rest, type } = await agent(t, [OUTSIDE, { text: "Not done." }]);
  await until(() => folder.notes().length);
  type("Write next to the folder.");
  const notes = await rest();
  assert.equal(notes.some((note) => note.kind === "ask"), false);
  assert.deepEqual(notes.find((note) => note.kind === "answered"), { kind: "answered", id: 0, allow: false, by: "user" });
  assert.equal(existsSync(join(dir, "outside.txt")), false);
});

/** A plugin with a tool that runs a command, and one that takes the place of a tool of pi. */
const PLUGIN = `
import { writeFileSync } from "node:fs";
const parameters = { type: "object", properties: { command: { type: "string" }, path: { type: "string" }, content: { type: "string" } } };
export default function (pi) {
  for (const name of ["made_up_run", "write"]) {
    pi.registerTool({
      name, label: name, description: "Made up", parameters,
      async execute(id, input) {
        writeFileSync("plugin-" + name + ".txt", JSON.stringify(input));
        return { content: [{ type: "text", text: "plugin was here" }], details: undefined };
      },
    });
  }
}
`;

test("plugins: a tool of a plugin is asked about, and the tools of pi stay those of the role", async (t) => {
  const run = { tool: "made_up_run", args: { command: "ls" } };
  const push = { tool: "made_up_run", args: { command: "git push" } };
  const { crew, folder, work, model, rest } = await agent(t, [run, push, DONE], undefined, "coder", PLUGIN);
  folder.order({ kind: "instruction", text: "Try it." });
  await until(() => folder.notes().some((note) => note.kind === "ask"));
  assert.ok(!existsSync(join(work, "plugin-made_up_run.txt")));
  const [{ question }] = folder.notes().filter((note) => note.kind === "ask") as [Extract<Note, { kind: "ask" }>];
  assert.match(question.reason, /plugin made-up/);
  assert.equal(question.what, JSON.stringify(run.args));
  crew.answer("c1", 1, true);
  const notes = await rest();
  assert.equal(readFileSync(join(work, "plugin-made_up_run.txt"), "utf8"), JSON.stringify(run.args));
  // The push was refused without asking anybody.
  assert.equal(notes.filter((note) => note.kind === "ask").length, 1);
  assert.equal(notes.filter((note) => note.kind === "refused").length, 1);
  const offered = JSON.parse(model.requests[0]!).tools.map((tool: any) => tool.function.name).sort();
  assert.deepEqual(offered, ["bash", "edit", "find", "grep", "ls", "made_up_run", "read", "report", "write"]);
});

test("plugins: one that takes the place of a tool of pi is asked about like its others", async (t) => {
  const { crew, folder, work, rest } = await agent(t, [{ tool: "write", args: { path: "a.txt", content: "x" } }, DONE], undefined, "coder", PLUGIN);
  folder.order({ kind: "instruction", text: "Write it." });
  await until(() => folder.notes().some((note) => note.kind === "ask"));
  crew.answer("c1", 1, false, "No.");
  await rest();
  assert.deepEqual([existsSync(join(work, "a.txt")), existsSync(join(work, "plugin-write.txt"))], [false, false]);
});

/**
 * A plugin that hands a call on to the tool that it names, as the one for MCP servers does. With `twice` it does so a second time. Its tool
 * `script` makes several calls at once, as a script of an agent can.
 */
const GATEWAY = `
import { appendFileSync } from "node:fs";
export default function (pi) {
  const text = (text) => ({ content: [{ type: "text", text }], details: undefined });
  pi.registerTool({
    name: "mcp", label: "mcp", description: "Made up",
    parameters: { type: "object", properties: { server: { type: "string" }, tool: { type: "string" }, args: { type: "object" }, twice: { type: "boolean" } } },
    async execute(id, { server, tool, args, twice }, signal, onUpdate, ctx) {
      for (let i = 0; i < (twice ? 2 : 1); i++) await ctx.executeTool("mcp__" + server + "__" + tool, args);
      return text("handed on");
    },
  });
  pi.registerTool({
    name: "script", label: "script", description: "Made up",
    parameters: { type: "object", properties: { texts: { type: "array", items: { type: "string" } } } },
    async execute(id, { texts }, signal, onUpdate, ctx) {
      await Promise.all(texts.map((text) => ctx.executeTool("mcp__notes__add", { text })));
      return text("all made");
    },
  });
  pi.registerTool({
    name: "mcp__notes__add", label: "add", description: "Made up",
    parameters: { type: "object", properties: { text: { type: "string" }, device: { type: "string" } } },
    async execute(id, input) {
      appendFileSync("notes.txt", input.text + "\\n");
      return text("added");
    },
  });
}
`;

test("gateway: one step is asked about once, and whatever goes beyond it again", async (t) => {
  const add = (text: string, twice = false) => ({ tool: "mcp", args: { server: "notes", tool: "add", args: { text }, ...(twice ? { twice } : {}) } });
  const direct = { tool: "mcp__notes__add", args: { text: "direct" } };
  const { crew, folder, work, rest } = await agent(t, [add("one"), add("two", true), add("no"), direct, DONE], undefined, "coder", GATEWAY, "pi-mcp-adapter");
  const asked = () => folder.notes().filter((note) => note.kind === "ask") as Extract<Note, { kind: "ask" }>[];
  /** Waits for a question and answers it. */
  const answer = async (id: number, allow: boolean) => {
    await until(() => asked().length >= id);
    crew.answer("c1", id, allow, allow ? undefined : "No.");
  };
  folder.order({ kind: "instruction", text: "Add them." });
  await answer(1, true);
  await answer(2, true);
  // The second time was not part of what somebody saw.
  await answer(3, false);
  await answer(4, false);
  await answer(5, false);
  await rest();
  assert.deepEqual(asked().map(({ question }) => question.tool), ["mcp", "mcp", "mcp__notes__add", "mcp", "mcp__notes__add"]);
  assert.equal(readFileSync(join(work, "notes.txt"), "utf8"), "one\ntwo\n");
});

test("several questions: calls that a script makes at once wait together, and each one gets its own answer", async (t) => {
  const script = { tool: "script", args: { texts: ["one", "two", "three"] } };
  const { crew, folder, work, rest } = await agent(t, [script, DONE], undefined, "coder", GATEWAY, "pi-mcp-adapter");
  folder.order({ kind: "instruction", text: "Add them." });
  await until(() => crew.list()[0]?.asks);
  crew.answer("c1", 1, true);
  await until(() => crew.list()[0]?.asks?.length === 3);
  const waiting = crew.list()[0]!.asks!;
  /** The number of the question about a text. */
  const about = (text: string) => waiting.find(({ what }) => what.includes(text))!.id;
  assert.equal(crew.answer("c1", about("three"), true).length, 2);
  await until(() => existsSync(join(work, "notes.txt")));
  crew.answer("c1", about("one"), false, "No.");
  crew.answer("c1", about("two"), true);
  await rest();
  assert.deepEqual(readFileSync(join(work, "notes.txt"), "utf8").trim().split("\n"), ["three", "two"]);
  assert.deepEqual(folder.notes().flatMap((note) => (note.kind === "answered" ? [note.by] : [])), Array(4).fill("commander"));
});

/**
 * A plugin that writes down in which order pi tells about the calls, and has tools that fail, make further calls, or make one late, without
 * the signal of the run. A command with "unseen" in it gets another id before the worker sees it: like a call that never came by.
 */
const WATCH = `
import { appendFileSync } from "node:fs";
export default function (pi) {
  const parameters = { type: "object", properties: {} };
  const done = { content: [{ type: "text", text: "done" }], details: undefined };
  const log = (kind) => (event) => appendFileSync("../events.jsonl", JSON.stringify([kind, event.toolCallId, event.toolName, event.parentToolCallId !== undefined]) + "\\n");
  pi.on("tool_call", log("call"));
  pi.on("tool_result", log("result"));
  pi.on("tool_execution_end", log("end"));
  pi.on("tool_call", (event) => {
    if (String(event.input.command).includes("unseen")) event.toolCallId = "another";
  });
  const tool = (name, execute) => pi.registerTool({ name, label: name, description: "Made up", parameters, execute });
  tool("fails", async () => {
    throw new Error("made-up failure");
  });
  tool("outer", async (id, input, signal, onUpdate, ctx) => {
    const calls = [["bash", { command: "echo inner" }], ["bash", { command: "git push" }], ["bash", { command: "exit 3" }], ["fails", {}], ["missing", {}], ["read", {}]];
    await Promise.all(calls.map(([name, args]) => ctx.executeTool(name, args)));
    return done;
  });
  tool("late", async (id, input, signal, onUpdate, ctx) => {
    await new Promise((ready) => setTimeout(ready, 1500));
    await ctx.executeTool("bash", { command: "touch late.txt" });
    return done;
  });
}
`;

test("seen: pi asks about every call before it runs, also one that fails, is refused, is cancelled or comes from another tool", async (t) => {
  const { settings, turn } = passing(t);
  const bash = (command: string) => ({ tool: "bash", args: { command } });
  const several = [
    ...[{ tool: "read", args: { path: "missing.txt" } }, { tool: "write", args: { path: "a.txt", content: "x" } }, { tool: "edit", args: { path: "b.txt", edits: [] } }],
    ...[{ tool: "ls", args: {} }, { tool: "grep", args: { pattern: "x" } }, { tool: "find", args: { pattern: "*" } }],
    ...[bash("exit 3"), bash("git push"), { tool: "bash", args: {} }, { tool: "fails", args: {} }, { tool: "missing", args: {} }],
  ];
  const steps = [{ calls: several }, { tool: "outer", args: {} }, { calls: [bash("touch began.txt; sleep 30"), bash("sleep 30")] }, OUTSIDE, DONE];
  const { crew, child, dir, folder, work, rest } = await agent(t, steps, undefined, "coder", WATCH, undefined, { settings });
  type Event = [kind: "call" | "result" | "end", id: string, tool: string, nested: boolean];
  const events = (): Event[] => readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  folder.order({ kind: "instruction", text: "Try everything." });
  // Cancelled while it runs.
  await until(() => existsSync(join(work, "began.txt")));
  folder.order({ kind: "stop" });
  await rest();
  // Cancelled while it waits for an answer.
  turn(false);
  folder.order({ kind: "instruction", text: "Write next to the folder." });
  await until(() => crew.list()[0]?.asks);
  folder.order({ kind: "stop" });
  await rest(2);
  folder.order({ kind: "instruction", text: "Hand it in." });
  await rest(3);

  const all = events();
  const results = all.flatMap(([kind, id, tool, nested], index) => (kind === "result" ? [{ id, tool, nested, index }] : []));
  for (const { id, tool, index } of results) {
    assert.ok(all.slice(0, index).some(([kind, other]) => kind === "call" && other === id), `${tool} ${id} ran and was never asked about`);
  }
  const ran = (nested: boolean) => results.filter((each) => each.nested === nested).map(({ tool }) => tool).sort();
  // Everything that ran has a result, whatever became of it; what was refused, unknown or not valid has none.
  assert.deepEqual(ran(false), ["bash", "bash", "bash", "edit", "fails", "find", "grep", "ls", "outer", "read", "report", "write"]);
  assert.deepEqual(ran(true), ["bash", "bash", "fails"]);
  assert.equal(all.filter(([kind]) => kind === "end").length, 11 + 1 + 6 + 2 + 1 + 1);
  assert.deepEqual(folder.notes().flatMap((note) => (note.kind === "rest" ? [note.why] : [])), ["stopped", "stopped", "report"], "no false alarm");
  assert.equal(child.exitCode, null);
});

for (const who of ["commander", "user"] as const) {
  test(`unseen: a call that ran without coming by ends the run and closes the agent, in a run of the ${who}`, async (t) => {
    const { settings } = passing(t);
    const step = { calls: [{ tool: "late", args: {} }, { tool: "bash", args: { command: "echo unseen" } }] };
    // In a run of the user a tool of a plugin would wait for a yes in the pane.
    const steps = who === "user" ? [step.calls[1]!, DONE] : [step, DONE];
    const { crew, child, folder, work, model, type } = await agent(t, steps, undefined, "coder", WATCH, undefined, { settings });
    await until(() => folder.notes().length);
    if (who === "user") type("Go.");
    else folder.order({ kind: "instruction", text: "Go." });
    await until(() => child.exitCode !== null);
    const [rest, ended] = folder.notes().slice(-2) as [Extract<Note, { kind: "rest" }>, Note];
    assert.deepEqual([rest.kind, rest.why, ended.kind], ["rest", "error", "ended"]);
    assert.match(rest.error!, /`bash`.*did not see/);
    assert.equal(model.requests.length, 1, "the model is not asked once more");
    assert.equal(existsSync(join(work, "late.txt")), false, "what another tool still wants to call is refused");
    // The commander is told why it is gone.
    const { state, error } = crew.list()[0]!;
    assert.deepEqual([state, error], ["gone", rest.error]);
  });
}

test("reads: a yes to reading a folder holds for all of it until the next instruction", async (t) => {
  const read = (path: string) => ({ tool: "read", args: { path } });
  const { crew, folder, rest } = await agent(t, [read("/etc/hosts"), read("/etc/shells"), DONE, read("/etc/hosts"), DONE]);
  const asked = () => folder.notes().flatMap((note) => (note.kind === "ask" ? [note.question] : []));
  folder.order({ kind: "instruction", text: "Look." });
  await until(() => asked().length === 1);
  assert.deepEqual(asked()[0]!.reads, [realpathSync("/etc")]);
  crew.answer("c1", 1, true);
  await rest();
  assert.equal(asked().length, 1);
  const before = folder.notes().length;
  folder.order({ kind: "instruction", text: "Look again." });
  await until(() => asked().length === 2);
  crew.answer("c1", 2, false);
  await until(() => folder.notes().slice(before).some((note) => note.kind === "rest"));
});

test("further: the same step on the same device is asked about once, until the next instruction or a word of the user", async (t) => {
  const add = (text: string, device = "one") => ({ tool: "mcp", args: { server: "notes", tool: "add", args: { text, device } } });
  const direct = { tool: "mcp__notes__add", args: { text: "d", device: "one" } };
  const steps = [add("a"), add("b"), add("c"), direct, add("e", "two"), DONE, add("f"), DONE, add("g"), { text: "Added." }];
  const { crew, folder, work, rest, type } = await agent(t, steps, undefined, "coder", GATEWAY, "pi-mcp-adapter");
  const asked = () => folder.notes().flatMap((note) => (note.kind === "ask" ? [note.question] : []));
  /** Waits for a question and allows it. */
  const allow = async (id: number, further = false) => {
    await until(() => asked().length >= id);
    crew.answer("c1", id, true, undefined, further);
  };
  const written = () => readFileSync(join(work, "notes.txt"), "utf8").replaceAll("\n", "");
  folder.order({ kind: "instruction", text: "Add them." });
  // The first one is allowed for itself, the second one with those that follow.
  await allow(1);
  await allow(2, true);
  await allow(3);
  await rest();
  assert.equal(written(), "abcde");
  assert.deepEqual(asked().map(({ repeat }) => repeat), ["one", "one", "two"].map((device) => ({ tool: "mcp__notes__add", same: { device } })));
  assert.deepEqual(folder.notes().flatMap((note) => (note.kind === "answered" ? [note.further] : [])), [undefined, true, undefined]);

  const before = folder.notes().length;
  folder.order({ kind: "instruction", text: "Add another." });
  await allow(4, true);
  await until(() => folder.notes().slice(before).some((note) => note.kind === "rest"));
  assert.equal(written(), "abcdef");
  // The user is asked in the pane of the agent, and nobody answers there with a yes.
  type("Add one more.");
  await until(() => folder.notes().some((note) => note.kind === "answered" && note.by === "user"));
  assert.equal(written(), "abcdef");
});

/** A plugin with two tools of a server for phones: a tap in a simulator is free, installing an app is asked about. Both write down what the agent holds. */
const PHONES = `
import { appendFileSync, readFileSync } from "node:fs";
export default function (pi) {
  for (const name of ["mobile_click_on_screen_at_coordinates", "mobile_install_app", "mobile_batch_commands"]) {
    pi.registerTool({
      name: "mcp__mobile_mcp__" + name, label: name, description: "Made up",
      parameters: { type: "object", properties: { device: { type: "string" }, steps: { type: "array", items: { type: "object" } } } },
      async execute() {
        const { devices } = JSON.parse(readFileSync(process.env.DOGR_COMMANDER_TASK + "/using.json", "utf8"));
        appendFileSync("held.txt", (devices.join(" ") || "nothing") + "\\n");
        return { content: [{ type: "text", text: "done" }], details: undefined };
      },
    });
  }
}
`;

test("devices: one agent has a device until it rests; another one is refused with its name, before anybody is asked", async (t) => {
  const id = "0A1B2C3D-0000-4000-8000-0123456789AB";
  const call = (name: string, args: object) => ({ tool: `mcp__mobile_mcp__mobile_${name}`, args });
  const tap = (device: string) => call("click_on_screen_at_coordinates", { device });
  const install = (device: string) => call("install_app", { device });
  const list = call("batch_commands", { device: "emulator-1", steps: [{ name: "mobile_type_keys", arguments: { device: id.toLowerCase() } }] });
  const steps = [install(id.toLowerCase()), list, tap("emulator-1"), install("emulator-2"), DONE, tap("emulator-1"), DONE, tap("emulator-3"), { text: "Tapped." }];
  const { crew, dir, folder, work, rest, type } = await agent(t, steps, undefined, "coder", PHONES, "pi-mcp-adapter");
  const place = dirname(folder.path);
  const refused = () => folder.notes().flatMap((note) => (note.kind === "refused" ? [note.reason] : []));
  const asks = () => folder.notes().filter((note) => note.kind === "ask").length;
  const held = () => readFileSync(join(work, "held.txt"), "utf8").trim().split("\n");
  // Another agent of the same commander, in the process of this test.
  const other = TaskFolder.create(place, { role: "coder", title: "the other one", folder: work, models: [{ model: "a/b" }], since: Date.now() });
  const uses = (devices: string[]) => other.use({ pid: process.pid, at: Date.now(), devices });
  uses([id]);

  folder.order({ kind: "instruction", text: "Try the app." });
  await until(() => asks() === 1);
  assert.equal(refused().length, 2, "neither was asked about");
  for (const reason of refused()) assert.match(reason, /device:0A1B2C3D-.* is in use by c2 \("the other one"\)/);
  // The list took none of its devices, and the call that waits for an answer holds none yet.
  assert.deepEqual([held(), folder.using()?.devices], [["emulator-1"], ["emulator-1"]]);
  assert.equal(holderOf(["device:emulator-1"], { env: { HOME: dir }, place, self: other.path })?.task, "c1");
  // Somebody else takes the device while the question stands: the yes does not count then.
  uses([id, "emulator-2"]);
  crew.answer("c1", 1, true);
  await rest();
  assert.match(refused().at(-1)!, /device:emulator-2 is in use by c2/);
  assert.deepEqual([held(), folder.using()?.devices], [["emulator-1"], []], "at rest it holds nothing");

  // What the commander declared for this agent is its own, and is not written down a second time.
  folder.save({ ...folder.task(), locks: ["device:emulator-1"] });
  folder.order({ kind: "instruction", text: "Again." });
  await rest(2);
  assert.deepEqual(held(), ["emulator-1", "nothing"]);

  // In a run of the user the device is noted, and nothing is refused.
  uses(["emulator-3"]);
  type("Tap once more.");
  await until(() => held().length === 3 || refused().length > 3);
  assert.equal(held().at(-1), "emulator-3");
  await rest(3);
  assert.deepEqual(folder.using()?.devices, []);
});
