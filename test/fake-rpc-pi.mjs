// Stand-in for `pi --mode rpc`: notes what it is told in FAKE_DIR/rpc.jsonl and answers in the same form. It calls no model.
import { appendFileSync } from "node:fs";
import { basename, join } from "node:path";

const note = (record) => appendFileSync(join(process.env.FAKE_DIR, "rpc.jsonl"), `${JSON.stringify(record)}\n`);
const send = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
const say = (text) => {
  send({ type: "message_start", message: { role: "assistant" } });
  send({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } });
  send({ type: "agent_settled" });
};

if (process.env.FAKE_BROKEN && process.argv.includes(process.env.FAKE_BROKEN)) {
  // What pi does when an extension does not load.
  process.stderr.write(`Error: Failed to load extension "${process.env.FAKE_BROKEN}": made-up failure\n`);
  process.exit(1);
}
note({ args: process.argv.slice(2), renewed: process.env.DOGR_COMMANDER_RENEWED, crashed: process.env.DOGR_COMMANDER_CRASHED });
let rest = "";
/** Says that the commander's own extension asks next, as it does before each of its questions. */
const ours = (kind, title) => mark(JSON.stringify({ kind, title }));
/** Sends the mark with any text. */
const mark = (statusText) => send({ type: "extension_ui_request", id: "s1", method: "setStatus", statusKey: "commander-asks", statusText });
/** The kinds of the questions that are asked here, by their titles. */
const KINDS = { "New branch": "newBranch", "Several failures": "failures", Landing: "landing", "Landing, passed by a debugger": "landingPassed" };
/** Opens a card of an extension, of the commander's own one unless told otherwise. */
const card = (title = "New branch", plugin = false) => {
  if (!plugin) ours(KINDS[title], title);
  show(title);
};
/** Opens the card itself. */
const show = (title) => send({ type: "extension_ui_request", id: "q1", method: "confirm", title, message: "Switch anyway?" });
/** Opens a card for which no work waits; its number is 7. */
const beside = (title) => {
  mark(JSON.stringify({ kind: KINDS[title], title, beside: 7 }));
  send({ type: "extension_ui_request", id: "b1", method: "confirm", title, message: "Bring it in?" });
};
/** Ends the tool call with which the commander asks the user. */
const askUser = () => {
  const option = (label) => ({ label, what: `It is ${label}.`, pros: ["good"], cons: ["bad"] });
  const details = { questions: [{ topic: "time", question: "When is it done?", options: [option("today"), { ...option("tomorrow"), recommended: "There is time." }] }] };
  send({ type: "tool_execution_end", toolName: "ask_user", isError: false, result: { content: [{ type: "text", text: "The form is open." }], details } });
};
/** Does something after a second, long enough to open a window before it. No other record follows, and the note tells the test. */
const later = (act) => {
  setTimeout(() => {
    act();
    note({ type: "later" });
  }, 1_000);
};
/** What follows one after the other, each once a question or a form was answered, without a word of the user in between. */
let next = [];
/** How many conversations there were. */
let sessions = 1;
/** The earlier conversation that was gone back to, if any. */
let session;
/** The model in use. A prompt "fail over" changes it without a word, as the commander's extension does in pi. */
let model = { provider: "local", id: "first" };
process.stdin.on("data", (piece) => {
  const lines = (rest + piece).split("\n");
  rest = lines.pop();
  for (const line of lines) {
    const record = JSON.parse(line);
    note(record);
    if (record.type === "get_messages") send({ type: "response", command: "get_messages", success: true, data: { messages: session ? [{ role: "user", content: `Said in ${basename(session)}` }] : [] } });
    else if (record.type === "get_state") {
      send({ type: "response", command: "get_state", success: true, data: { sessionFile: session ?? join(process.env.FAKE_DIR, `session-${sessions}.jsonl`), model, thinkingLevel: "high" } });
    } else if (record.type === "get_session_stats") {
      // The input tells which conversation is counted.
      const tokens = { input: session ? 7_000 : sessions * 1_000, output: 0, cacheRead: 0, cacheWrite: 0 };
      send({ type: "response", command: "get_session_stats", success: true, data: { tokens, cost: 0.5, contextUsage: { contextWindow: 200_000, percent: 12.34 } } });
    } else if (record.type === "prompt" && record.message === "plugin status") {
      send({ type: "extension_ui_request", id: "s2", method: "setStatus", statusKey: "mcp", statusText: "MCP: 3 servers enabled" });
    } else if (record.type === "new_session") {
      sessions++;
      session = undefined;
      send({ type: "response", command: "new_session", success: true, data: { cancelled: false } });
    } else if (record.type === "switch_session") {
      session = record.sessionPath;
      send({ type: "response", command: "switch_session", success: true, data: { cancelled: false } });
    } else if (record.type === "compact") {
      // Long enough to say something meanwhile.
      setTimeout(() => send({ type: "response", command: "compact", success: true, data: { summary: "made up", tokensBefore: 120_000, estimatedTokensAfter: 20_000 } }), 300);
    } else if (record.type === "get_available_models") {
      const models = [{ provider: "local", id: "strong" }, { provider: "local", id: "fast" }];
      send({ type: "response", command: "get_available_models", success: true, data: { models } });
    } else if (record.type === "set_model") send({ type: "response", command: "set_model", success: true, data: {} });
    else if (next.length && (record.type === "extension_ui_response" || record.message?.startsWith("[note of dgrm"))) next.shift()();
    else if (record.type === "extension_ui_response") say("Thank you.");
    else if (record.type === "prompt" && record.message === "ask") {
      card();
    } else if (record.type === "prompt" && record.message === "look around") {
      for (let i = 0; i < 24; i++) {
        send({ type: "tool_execution_start", toolName: "task_report", args: { task: "c6" } });
        send({ type: "tool_execution_start", toolName: "ctx_search", args: {} });
      }
      send({ type: "agent_settled" });
    } else if (record.type === "prompt" && record.message === "ask as plugin") {
      card("New branch", true);
    } else if (record.type === "prompt" && record.message === "ask as plugin after a mark") {
      // The commander's own extension failed before it asked, and pi answered something else in between.
      ours("newBranch", "New branch");
      send({ type: "response", command: "prompt", success: true });
      card("New branch", true);
    } else if (record.type === "prompt" && record.message === "ask as plugin beside a mark") {
      // The mark is about another question.
      ours("push", "Push");
      card("New branch", true);
    } else if (record.type === "prompt" && record.message === "ask to land as plugin") {
      card("Landing", true);
    } else if (record.type === "prompt" && record.message === "ask undeclared") {
      // A new question of the commander that nobody put on the list.
      ours("made-up", "Delete everything");
      show("Delete everything");
    } else if (record.type === "prompt" && record.message === "ask without a word") {
      mark();
      show("Delete everything");
    } else if (record.type === "prompt" && record.message === "ask after failures") {
      card("Several failures");
    } else if (record.type === "prompt" && record.message === "keep failing") {
      next = Array.from({ length: 3 }, () => () => card("Several failures"));
      card("Several failures");
    } else if (record.type === "prompt" && record.message === "fail around other questions") {
      next = [() => card(), askUser, () => card("Several failures")];
      card("Several failures");
    } else if (record.type === "prompt" && record.message === "ask to land") {
      card("Landing");
    } else if (record.type === "prompt" && record.message === "ask beside") {
      beside("Landing");
    } else if (record.type === "prompt" && record.message === "ask beside in a run") {
      // The answer comes right before the end of the run, so it is told after it.
      next = [
        () => {
          send({ type: "agent_settled" });
          setTimeout(() => say("Landed."), 1_000);
        },
      ];
      send({ type: "agent_start" });
      beside("Landing");
    } else if (record.type === "prompt" && record.message === "ask beside before shortening") {
      // The answer starts a run, and pi shortens the conversation before it says so. That takes longer than the window waits for a turn.
      next = [
        () => {
          send({ type: "compaction_start", reason: "threshold" });
          setTimeout(() => {
            send({ type: "compaction_end", reason: "threshold", aborted: false, willRetry: false });
            setTimeout(() => {
              send({ type: "agent_start" });
              say("Landed.");
            }, 1_000);
          }, 5_500);
        },
      ];
      send({ type: "agent_start" });
      beside("Landing");
      send({ type: "agent_settled" });
    } else if (record.type === "prompt" && record.message === "ask beside for nobody") {
      // Nobody needs the answer any more, so no turn comes of it.
      next = [() => {}];
      send({ type: "agent_start" });
      beside("Landing");
      send({ type: "agent_settled" });
    } else if (record.type === "prompt" && record.message === "ask beside passed") {
      beside("Landing, passed by a debugger");
    } else if (record.type === "prompt" && record.message === "take back") {
      send({ type: "extension_ui_request", id: "s3", method: "setStatus", statusKey: "commander-asks-no-more", statusText: "7" });
    } else if (record.type === "prompt" && record.message === "ask to land passed") {
      card("Landing, passed by a debugger");
    } else if (record.type === "prompt" && record.message.startsWith("choose ")) {
      // A question with the buttons that are named, with commas between them.
      const options = record.message.slice(7).split(",");
      const title = "made-up: tool\nMay the commander call it?";
      ours("plugin", title);
      send({ type: "extension_ui_request", id: "q2", method: "select", title, options });
    } else if (record.type === "prompt" && record.message === "crash") {
      process.stderr.write("made-up crash\n", () => process.exit(1));
    } else if (record.type === "prompt" && record.message === "crash later") {
      setTimeout(() => process.kill(process.pid, "SIGKILL"), 1_000);
    } else if (record.type === "prompt" && record.message === "end by signal") {
      process.kill(process.pid, "SIGTERM");
    } else if (record.type === "prompt" && record.message === "ask later") {
      later(card);
    } else if (record.type === "prompt" && record.message === "ask me") {
      send({ type: "agent_start" });
      askUser();
      send({ type: "agent_settled" });
    } else if (record.type === "prompt" && record.message === "ask me later") {
      send({ type: "agent_start" });
      later(askUser);
    } else if (record.type === "prompt" && record.message.startsWith("/")) {
      // A command of an extension; it is no run.
      send({ type: "response", command: "prompt", success: true });
    } else if (record.type === "prompt") {
      send({ type: "agent_start" });
      // Work that goes on until the next prompt.
      if (record.message === "work") continue;
      if (record.message === "fail over") model = { provider: "local", id: "second" };
      say(`Heard ${record.message.trim()}.`);
    }
  }
});
process.stdin.on("end", () => note({ type: "end" }));
