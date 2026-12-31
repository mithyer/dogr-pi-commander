// When something that the commander was told counts as told.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Delivery, Undelivered } from "../src/delivery.ts";
import { tasksPlace } from "../src/tasks.ts";
import { fakeModel } from "./fake-model.ts";
import { until } from "./fixture.ts";

test("delivery: a message counts once pi went on after it, and one of another conversation never does", () => {
  const delivery = new Delivery();
  const done: string[] = [];
  const send = (content: string, name = content) => delivery.sent(content, () => done.push(name));
  send("one");
  send("same", "first");
  send("same", "second");
  delivery.written();
  delivery.arrived("made-up");
  assert.deepEqual([done, delivery.pending], [[], false]);
  delivery.arrived("same");
  assert.deepEqual([done, delivery.pending], [[], true], "pi has not written it yet");
  delivery.written();
  delivery.written();
  assert.deepEqual([done, delivery.pending], [["first"], false]);
  delivery.arrived("one");
  delivery.forget();
  delivery.written();
  delivery.arrived("same");
  delivery.written();
  assert.deepEqual(done, ["first"]);
});

test("notes: they stay in the file until they were told", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-delivery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir };
  const notes = new Undelivered(env, "key");
  assert.deepEqual(notes.take(), []);
  notes.keep({ text: "a" });
  notes.keep({ text: "b", wake: true });
  notes.keep({ text: "a" });
  notes.drop("a");
  notes.drop("made-up");
  const later = new Undelivered(env, "key");
  assert.deepEqual(later.notes, [{ text: "b", wake: true }, { text: "a" }]);
  assert.deepEqual(later.take(), [{ text: "b", wake: true }, { text: "a" }]);
  assert.deepEqual(notes.notes, []);
  writeFileSync(join(tasksPlace(env, "key"), "undelivered.json"), "{");
  assert.deepEqual(notes.notes, []);
});

/** Notes for each event of pi which of the two messages stand in the file of the conversation. One waits for the model, one is only shown. */
const WATCHER = `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
export default (pi) => {
  let sent = false, shown = false;
  const look = (name, ctx) => {
    const file = ctx.sessionManager.getSessionFile();
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    appendFileSync(process.env.SEEN, JSON.stringify([name, text.includes("made-up news"), text.includes("made-up note")]) + "\\n");
  };
  const say = (content, options) => pi.sendMessage({ customType: "agent-news", content, display: true }, options);
  for (const name of ["message_start", "turn_end", "agent_end"]) pi.on(name, async (_event, ctx) => look(name, ctx));
  pi.on("message_end", async ({ message }, ctx) => {
    look(message.content === "made-up news" ? "arrived" : "message_end", ctx);
    if (message.role !== "user" || sent) return;
    sent = true;
    say("made-up news", { triggerTurn: true, deliverAs: "followUp" });
  });
  pi.on("agent_settled", async (_event, ctx) => {
    if (shown) return;
    shown = true;
    setTimeout(() => (look("idle", ctx), say("made-up note", {}), look("told", ctx)), 100);
  });
};
`;

test("real pi: a message is written after the event of its arrival and before the next one, and one that starts nothing at once", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-delivery-")));
  mkdirSync(join(dir, "pi"));
  const model = await fakeModel([{ text: "One." }, { text: "Two." }]);
  const provider = { baseUrl: model.url, api: "openai-completions", apiKey: "made-up", models: [{ id: "fake" }] };
  writeFileSync(join(dir, "pi", "models.json"), JSON.stringify({ providers: { local: provider } }));
  writeFileSync(join(dir, "watcher.ts"), WATCHER);
  const seen = join(dir, "seen.jsonl");
  const pi = fileURLToPath(new URL("../node_modules/.bin/pi", import.meta.url));
  const child = spawn(pi, ["-ne", "-ns", "-nbt", "--no-mcp", "--no-approve", "-e", join(dir, "watcher.ts"), "--model", "local/fake", "--mode", "rpc"], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: join(dir, "pi"), PI_OFFLINE: "1", SEEN: seen },
    stdio: ["pipe", "ignore", "ignore"],
  });
  t.after(() => {
    child.kill("SIGKILL");
    model.close();
    rmSync(dir, { recursive: true, force: true });
  });
  child.stdin.write(`${JSON.stringify({ type: "prompt", message: "Begin." })}\n`);
  const looks = (): [string, boolean, boolean][] => (existsSync(seen) ? readFileSync(seen, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  await until(() => looks().some(([name]) => name === "told"));
  const all = looks();
  const at = all.findIndex(([name]) => name === "arrived");
  assert.equal(all[at]![1], false, "not when it arrives");
  assert.equal(all[at + 1]![1], true, `at the next event, ${all[at + 1]![0]}`);
  assert.deepEqual(all.slice(-2), [["idle", true, false], ["told", true, true]]);
});
