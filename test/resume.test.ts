// What brings the commander of a space back: the conversation it remembers and the command the terminal runs.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
  comesBack,
  conversationFile,
  crashed,
  cutOff, onlyClosed,
  handoverFile,
  lastConversation,
  leaveHandover,
  rememberConversation,
  restartCommand,
  takeHandover,
  takeNew,
  withConversation,
} from "../src/resume.ts";

/** An empty folder that goes with the test. */
function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-resume-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Writes a session of pi that was made in `cwd`, and returns its path. */
function session(dir: string, cwd: string): string {
  const path = join(dir, "one.jsonl");
  writeFileSync(path, `${JSON.stringify({ type: "session", version: 3, id: "made-up", cwd })}\n`);
  return path;
}

test("takeNew: takes the option out, and refuses it next to one that picks a conversation", () => {
  assert.deepEqual(takeNew(["--model", "a/b"]), { fresh: false, options: ["--model", "a/b"] });
  assert.deepEqual(takeNew(["--new", "--model", "a/b"]), { fresh: true, options: ["--model", "a/b"] });
  assert.throws(() => takeNew(["--continue", "--new"]), /--new and --continue/);
  assert.throws(() => takeNew(["--new", "--session", "x"]), /--new and --session/);
});

test("lastConversation: the remembered session, as long as it and its folder are there", (t) => {
  const dir = folder(t);
  const file = conversationFile({ HOME: dir }, "0123456789abcdef");
  assert.equal(lastConversation(file), undefined);

  const path = session(dir, dir);
  rememberConversation(file, path);
  assert.equal(lastConversation(file), path);

  // pi writes the file only when something was said.
  rememberConversation(file, join(dir, "never-written.jsonl"));
  assert.equal(lastConversation(file), undefined);

  const work = join(dir, "work");
  mkdirSync(work);
  rememberConversation(file, session(dir, work));
  assert.equal(lastConversation(file), path);
  rmSync(work, { recursive: true });
  assert.equal(lastConversation(file), undefined);

  writeFileSync(file, "not json");
  assert.equal(lastConversation(file), undefined);
});

test("withConversation: adds the last one, unless the person picked one", () => {
  assert.deepEqual(withConversation(["--model", "a/b"], "/s.jsonl"), ["--model", "a/b", "--session", "/s.jsonl"]);
  assert.deepEqual(withConversation(["--model", "a/b"]), ["--model", "a/b"]);
  assert.deepEqual(withConversation(["--continue"], "/s.jsonl"), ["--continue"]);
  assert.deepEqual(withConversation(["--session", "x"], "/s.jsonl"), ["--session", "x"]);
});

test("restartCommand: repeats how the model was picked, not which conversation", () => {
  const options = ["--session", "x", "--model", "a/b", "--continue", "--thinking", "high", "--provider", "p"];
  assert.deepEqual(restartCommand("/opt/dgrm.js", options), ["/opt/dgrm.js", "--model", "a/b", "--thinking", "high", "--provider", "p"]);
});

test("takeHandover: counts once, and after a while only the text is still of use", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-handover-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = handoverFile({ XDG_STATE_HOME: dir }, "made-up");
  assert.equal(takeHandover(file), undefined);
  leaveHandover(file, "half a\ntext");
  assert.deepEqual(takeHandover(file), { draft: "half a\ntext", renewed: true });
  assert.equal(takeHandover(file), undefined);
  leaveHandover(file, "half a\ntext");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), at: Date.now() - 3_600_000 }));
  assert.deepEqual(takeHandover(file), { draft: "half a\ntext", renewed: false });
});

test("crashed: a signal that asks to end is none, and a second crash within ten minutes keeps the commander closed", () => {
  assert.deepEqual([0, 129, 130, 143].filter(crashed), []);
  assert.deepEqual([1, 134, 137, 139].filter((status) => !crashed(status)), []);
  assert.equal(comesBack(undefined), true);
  assert.equal(comesBack(1_000_000, 1_000_000 + 599_999), false);
  assert.equal(comesBack(1_000_000, 1_000_000 + 600_000), true);
});

test("cutOff: a turn that was under way is told from a commander at rest", () => {
  const said = (role: string, more: object = {}) => ({ type: "message", message: { role, ...more } });
  const note = (customType: string, details?: object) => ({ type: "custom_message", customType, details });
  for (const last of [said("user"), said("toolResult"), said("assistant", { stopReason: "toolUse" }), said("assistant", { stopReason: "error" }), note("agent-news", { wake: true }), note("agent-news"), note("commander-focus")]) {
    assert.equal(cutOff(last), true, JSON.stringify(last));
  }
  for (const last of [undefined, said("assistant", { stopReason: "stop" }), said("assistant", { stopReason: "aborted" }), note("agent-news", { wake: false }), note("commander-stopped"), note("commander-went-back")]) {
    assert.equal(cutOff(last), false, JSON.stringify(last));
  }
});

test("closed: only news that woke nobody about an agent whose work was over is looked past", () => {
  const entry = { type: "custom_message", customType: "agent-news", details: { state: "gone", finished: true, wake: false } };
  assert.equal(onlyClosed(entry), true);
  for (const details of [{ state: "gone", wake: false }, { state: "gone", finished: true, wake: true }, undefined]) assert.equal(onlyClosed({ ...entry, details }), false);
  for (const other of [undefined, { type: "message" }, { ...entry, customType: "commander-focus" }]) assert.equal(onlyClosed(other), false);
});
