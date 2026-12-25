import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { FROM_COMMANDER, conversationsOf, exchangesOf, reportedFile, sessionsFolder, sessionsOf } from "../src/conversation.ts";
import { agent, lines, session, user } from "./sessions.ts";

/** An empty home folder that goes with the test. */
function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-talk-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("exchanges: the last questions with their final answers, and nothing else", (t) => {
  const dir = home(t);
  const thinking = { type: "thinking", thinking: "private" };
  const call = { type: "toolCall", name: "bash", arguments: { command: "cat .env" } };
  const skill = '<skill name="tdd" location="/x">\nLong text\n</skill>\n\nfix it';
  const path = session(dir, "/work/app", "one", [
    ...lines([
      user("too old"),
      agent("gone"),
      user("first"),
      { role: "assistant", content: [thinking, { type: "text", text: "Let me look." }, call], stopReason: "toolUse" },
      { role: "toolResult", content: [{ type: "text", text: "TOKEN=made-up" }] },
      { role: "assistant", content: [thinking, { type: "text", text: "Done." }], stopReason: "stop" },
      { role: "user", content: [{ type: "text", text: skill }, { type: "image", data: "" }] },
      agent("", "error"),
      { role: "assistant", content: [call], stopReason: "toolUse" },
      agent("half", "aborted"),
      user("x".repeat(5_000)),
    ]),
    "{half a line",
  ]);
  const found = exchangesOf(path);
  assert.deepEqual(found.slice(0, 2), [
    { question: "first", answer: "Done." },
    { question: "/skill:tdd fix it [1 picture(s)]", answer: "half [stopped by the user]" },
  ]);
  assert.equal(found.length, 3);
  assert.match(found[2]!.question, /1000 characters left out/);
  assert.equal(found[2]!.answer, undefined);
  assert.doesNotMatch(JSON.stringify(found), /private|TOKEN|cat \.env|too old/);
});

test("exchanges: a branch that was left is not read, and a failure stays until a later try", (t) => {
  const dir = home(t);
  const path = session(dir, "/work/app", "one", lines([
    user("first"),
    agent("one"),
    user("left"),
    agent("gone"),
    { ...user("taken"), parent: 1 },
    { role: "assistant", content: [], stopReason: "error", errorMessage: "made-up" },
  ]));
  assert.deepEqual(exchangesOf(path), [{ question: "first", answer: "one" }, { question: "taken", answer: "[failed: made-up]" }]);
});

test("sessions of a folder: the newest first, without those of agents, of the commander and of other folders", (t) => {
  const dir = home(t);
  session(dir, "/work/a/b", "old", lines([user("old\none")]), 90);
  const named = session(dir, "/work/a/b", "named", lines([user("a question")]), 30);
  writeFileSync(named, `${JSON.stringify({ type: "session", version: 3, id: "named", cwd: "/work/a/b" })}\n${lines([user("a question")])[0]}\n{"type":"session_info","id":"n","name":"My name"}\n`);
  session(dir, "/work/a/b", "agent", lines([user(`${FROM_COMMANDER}\nwork`)]), 5);
  session(dir, "/work/a/b", "empty", [], 4);
  const own = session(dir, "/work/a/b", "own", lines([user("the commander")]), 3);
  // Another folder that pi files under the same name.
  assert.equal(sessionsFolder(dir, "/work/a-b"), sessionsFolder(dir, "/work/a/b"));
  session(dir, "/work/a-b", "other", lines([user("elsewhere")]), 2);
  const agentDir = join(dir, ".pi/agent");
  assert.deepEqual(sessionsOf(agentDir, "/work/a/b", own).map(({ title }) => title), ["My name", "old one"]);
  assert.deepEqual(sessionsOf(agentDir, "/work/none"), []);
});

test("reported: the file the report names, and nothing that is no session", (t) => {
  const dir = home(t);
  const path = session(dir, "/work/app", "one", []);
  const found = (values: Record<string, string>, cwd: string | undefined = "/work/app") => reportedFile(dir, { program: "pi", cwd, values });
  assert.equal(found({ "--session": "one" }), path);
  assert.equal(found({ "--session": path }), path);
  // Another folder for pi, and one for the sessions alone: there the files are not sorted by folder.
  const moved = session(join(dir, "moved"), "/work/app", "two", []);
  assert.equal(found({ "--session": "two", "--agent-dir": join(dir, "moved/.pi/agent") }), moved);
  assert.equal(found({ "--session": "two", "--session-dir": sessionsFolder(join(dir, "moved/.pi/agent"), "/work/app") }), moved);
  const other = join(dir, "other.jsonl");
  writeFileSync(other, "root:x:0:0\n");
  mkdirSync(join(dir, "folder.jsonl"));
  for (const session of ["", "two", "n", "/gone.jsonl", other, join(dir, "folder.jsonl")]) assert.equal(found({ "--session": session }), undefined, session);
  assert.equal(found({}), undefined);
  assert.equal(reportedFile(dir, { program: "pi", values: { "--session": "one" } }), undefined);
});

test("own conversations: the newest first, without the running one, empty ones and those whose folder is gone", (t) => {
  const dir = home(t);
  const work = join(dir, "work");
  mkdirSync(work);
  const old = session(dir, work, "old", lines([user("Add an export"), agent("Done."), user("Thanks")]), 90);
  const late = session(dir, work, "late", lines([user("Fix the import")]), 30);
  const running = session(dir, work, "running", lines([user("now")]), 1);
  session(dir, work, "empty", [], 5);
  const folder = dirname(old);
  // Kept beside the others, although it was held in a folder that is not there.
  writeFileSync(join(folder, "gone.jsonl"), `${JSON.stringify({ type: "session", version: 3, id: "gone", cwd: join(dir, "gone") })}\n${lines([user("lost")])[0]}\n`);
  const found = conversationsOf(folder, running);
  assert.deepEqual(found.map(({ path, title, messages }) => [path, title, messages]), [[late, "Fix the import", 1], [old, "Add an export", 2]]);
  assert.deepEqual(conversationsOf(join(dir, "nowhere")), []);
});
