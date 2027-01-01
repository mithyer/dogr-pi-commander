import assert from "node:assert/strict";
import { test } from "node:test";
import { Talk, clean } from "../src/ui/talk.ts";
import { OURS, TAKEN_BACK, WAITS } from "../src/ask.ts";
import { agreesAt } from "../src/unattended.ts";

/** A finished message of the model. */
const assistant = (text: string, more: object = {}) => ({ role: "assistant", content: [{ type: "text", text }], ...more });

/** A piece of news as the extension sends it. */
const news = (details?: object) => ({ role: "custom", customType: "agent-news", content: "[agent news] for the model", details });

test("clean: a text cannot move the cursor, change colors or turn around", () => {
  assert.equal(clean("a\x1b[2J\x1b[31mb\x07c\u202ed\r\ne"), "ab c d\ne");
  assert.equal(clean(undefined), "");
});

test("conversation: the text grows and the finished one counts", () => {
  const talk = new Talk();
  talk.said("do it");
  talk.apply({ type: "agent_start" });
  talk.apply({ type: "message_start", message: { role: "assistant" } });
  talk.apply({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Do" } });
  talk.apply({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "ne" } });
  assert.deepEqual(talk.entries.at(-1), { kind: "commander", text: "Done" });
  talk.apply({ type: "message_end", message: assistant("Done.") });
  assert.equal(talk.busy, true);
  talk.apply({ type: "agent_settled" });
  assert.deepEqual(talk.entries, [{ kind: "user", text: "do it" }, { kind: "commander", text: "Done." }]);
  assert.equal(talk.busy, false);
  talk.apply({ type: "message_end", message: assistant("", { stopReason: "error", errorMessage: "away" }) });
  assert.deepEqual(talk.entries.at(-1), { kind: "line", text: "The model failed: away", tone: "error", notice: true });
});

test("steps: handing out work shows a card, a step and what did not happen", () => {
  const talk = new Talk();
  const args = { saw: "Two places.", plan: "A coder changes both.", role: "coder", title: "both", instruction: "secret long text" };
  talk.apply({ type: "tool_execution_start", toolName: "agent_start", args });
  talk.apply({ type: "tool_execution_end", toolName: "agent_start", result: { content: [{ type: "text", text: "Started c1.\nmore" }] } });
  talk.apply({ type: "tool_execution_end", result: { content: [{ type: "text", text: "Not started: the user said no.\nmore" }] } });
  // The program says itself why a check is left out.
  talk.apply({ type: "tool_execution_start", toolName: "review_skip", args: { task: "c1", reason: "small" } });
  assert.deepEqual(talk.entries, [
    { kind: "plan", saw: "Two places.", plan: "A coder changes both." },
    { kind: "line", text: "Starting a coder: both", tone: "info", beside: true },
    { kind: "line", text: "Not started: the user said no.", tone: "warning" },
  ]);
});

test("steps: a failed or refused dispatch removes its plan card so retries do not repeat it", () => {
  const talk = new Talk();
  const args = { saw: "Upstream changed.", plan: "Start a planner in a worktree.", role: "planner", title: "check" };
  // Live: the card appears while running, is removed on failure, and stays on the succeeding retry.
  talk.apply({ type: "tool_execution_start", toolCallId: "c1", toolName: "agent_start", args });
  assert.equal(talk.entries.filter((entry) => entry.kind === "plan").length, 1);
  talk.apply({ type: "tool_execution_end", toolCallId: "c1", toolName: "agent_start", isError: true, result: { content: [{ type: "text", text: "Name the worktree alone." }] } });
  assert.equal(talk.entries.filter((entry) => entry.kind === "plan").length, 0);
  talk.apply({ type: "tool_execution_start", toolCallId: "c2", toolName: "agent_start", args });
  talk.apply({ type: "tool_execution_end", toolCallId: "c2", toolName: "agent_start", isError: false, result: { content: [{ type: "text", text: "Not started: 1 earlier planner." }] } });
  assert.equal(talk.entries.filter((entry) => entry.kind === "plan").length, 0);
  talk.apply({ type: "tool_execution_start", toolCallId: "c3", toolName: "agent_start", args });
  talk.apply({ type: "tool_execution_end", toolCallId: "c3", toolName: "agent_start", isError: false, result: { content: [{ type: "text", text: "Started planner p1." }] } });
  assert.equal(talk.entries.filter((entry) => entry.kind === "plan").length, 1);
  // A later unrelated failure leaves the earlier succeeded card intact.
  talk.apply({ type: "tool_execution_start", toolCallId: "c4", toolName: "space_status", args: {} });
  talk.apply({ type: "tool_execution_end", toolCallId: "c4", toolName: "space_status", isError: true, result: { content: [{ type: "text", text: "Oops." }] } });
  assert.equal(talk.entries.filter((entry) => entry.kind === "plan").length, 1);

  // History reload applies the same rule.
  talk.load([
    { role: "assistant", content: [{ type: "toolCall", id: "h1", name: "agent_start", arguments: args }] },
    { role: "toolResult", toolCallId: "h1", toolName: "agent_start", isError: true, content: [{ type: "text", text: "Name the worktree alone." }] },
    { role: "assistant", content: [{ type: "toolCall", id: "h2", name: "agent_start", arguments: args }] },
    { role: "toolResult", toolCallId: "h2", toolName: "agent_start", isError: false, content: [{ type: "text", text: "Started planner p1." }] },
  ]);
  assert.equal(talk.entries.filter((entry) => entry.kind === "plan").length, 1);
});

test("steps, still open: the plan card comes with the call that does it, not with the one that waits for the user", () => {
  const talk = new Talk();
  const plans = () => talk.entries.filter((entry) => entry.kind === "plan").length;
  const args = { saw: "It failed.", plan: "Send it back.", task: "c1" };
  const call = (toolCallId: string, text: string, details?: object) => {
    talk.apply({ type: "tool_execution_start", toolCallId, toolName: "agent_send", args });
    talk.apply({ type: "tool_execution_end", toolCallId, toolName: "agent_send", isError: false, result: { content: [{ type: "text", text }], details } });
  };
  call("c1", "The user is asked.", WAITS);
  assert.equal(plans(), 0);
  call("c2", "Sent to c1.");
  assert.equal(plans(), 1);
});

test("steps: a push names the tag it is about", () => {
  const talk = new Talk();
  talk.apply({ type: "tool_execution_start", toolName: "git_push", args: { why: "x" } });
  talk.apply({ type: "tool_execution_start", toolName: "git_push", args: { why: "x", tag: "v1" } });
  talk.apply({ type: "tool_execution_start", toolName: "wake_after", args: { minutes: 15, reason: "quota" } });
  talk.apply({ type: "tool_execution_start", toolName: "wake_after", args: { cancel: true } });
  talk.apply({ type: "tool_execution_start", toolName: "goal_status", args: { state: "active", summary: "Ship\nfix" } });
  talk.apply({ type: "tool_execution_start", toolName: "goal_status", args: { state: "done" } });
  assert.deepEqual(talk.entries.map((entry: any) => entry.text), [
    "Preparing a push",
    "Preparing the push of the tag v1",
    "Scheduled a wake-up in 15 min",
    "Cleared the scheduled wake-up",
    "Tracking goal: Ship fix",
    "Marked the goal finished",
  ]);
});

test("steps: a goal names its thread when the call does", () => {
  const talk = new Talk();
  const goal = (args: object) => talk.apply({ type: "tool_execution_start", toolName: "goal_status", args });
  goal({ state: "active", summary: "Next", thread: "new" });
  goal({ state: "active", thread: "t1" });
  goal({ state: "parked", thread: "t1" });
  goal({ state: "dropped", thread: "t2" });
  talk.apply({ type: "tool_execution_start", toolName: "wake_after", args: { minutes: 5, reason: "x", thread: "t2" } });
  assert.deepEqual(talk.entries.map((entry: any) => entry.text), [
    ...["Tracking goal: Next", "Taking up the goal t1 again", "Parked the goal t1", "Gave up the goal t2"],
    "Scheduled a wake-up in 5 min for t2",
  ]);
});

test("news: the user reads the facts, not what the model is told", () => {
  const talk = new Talk();
  const facts = { task: "c1", role: "coder", title: "both", state: "report", outcome: "done" };
  talk.apply({ type: "message_end", message: news(facts) });
  talk.apply({ type: "message_end", message: news({ ...facts, question: 2 }) });
  talk.apply({ type: "message_end", message: news({ ...facts, state: "error", outcome: undefined }) });
  talk.apply({ type: "message_end", message: news({ ...facts, task: "d1", role: "debugger", outcome: "rejected" }) });
  talk.apply({ type: "message_end", message: news({ ...facts, task: "d1", role: "debugger", outcome: "failed" }) });
  talk.apply({ type: "message_end", message: news({ ...facts, state: "gone", outcome: undefined }) });
  talk.apply({ type: "message_end", message: news({ ...facts, state: "gone", outcome: undefined, finished: true }) });
  // A reminder, a retry and the silent focus note concern the commander alone.
  talk.apply({ type: "message_end", message: news() });
  talk.apply({ type: "message_end", message: { role: "custom", customType: "commander-retry", content: "go on" } });
  talk.apply({ type: "message_end", message: { role: "custom", customType: "commander-focus", content: "[note of dgrm] focus", display: false } });
  assert.deepEqual(talk.entries, [
    { kind: "news", text: "coder c1 (both) handed in a report: done.", sense: "good", beside: true },
    { kind: "news", text: "coder c1 (both) waits for the commander to allow a tool call.", sense: "attention", beside: true },
    { kind: "news", text: "coder c1 (both) stopped because its model failed.", sense: "bad", beside: true },
    { kind: "news", text: "debugger d1 (both) handed in a report: found problems.", sense: "attention", beside: true },
    { kind: "news", text: "debugger d1 (both) handed in a report: failed.", sense: "bad", beside: true },
    { kind: "news", text: "coder c1 (both) is gone: its pi was closed.", sense: "bad", beside: true },
    { kind: "news", text: "coder c1 (both) was closed after its work was over.", sense: "plain", beside: true },
  ]);
});

/** What our extension sends right before a question. */
const declares = (statusText?: string) => ({ type: "extension_ui_request", id: "0", method: "setStatus", statusKey: OURS, statusText });
const PUSH = { type: "extension_ui_request", id: "1", method: "confirm", title: "Push", message: "Two commits" };

test("requests: a question of a plugin is told from one of ours by where it comes from, not by its words", () => {
  const talk = new Talk();
  const mark = declares(JSON.stringify({ kind: "push", title: "Push" }));
  /** What is known about who asked last. */
  const known = () => (({ ours, agrees }) => ({ ours, agrees }))(talk.questions.at(-1)!);
  const plugin = { ours: undefined, agrees: undefined };
  talk.apply(mark);
  talk.apply(PUSH);
  assert.deepEqual(known(), { ours: true, agrees: true });
  // It holds for one question.
  talk.apply(PUSH);
  assert.deepEqual(known(), plugin);
  talk.apply({ ...mark, statusKey: "commander", statusText: "" });
  talk.apply(PUSH);
  assert.deepEqual(known(), plugin);
  // And for nothing but the next record.
  talk.apply(mark);
  talk.apply({ type: "agent_start" });
  talk.apply(PUSH);
  assert.deepEqual(known(), plugin);
  talk.apply(mark);
  talk.apply({ type: "response", command: "get_state", success: true, data: {} });
  talk.apply(PUSH);
  assert.deepEqual(known(), plugin);
  // Nor for a question with another title.
  talk.apply(mark);
  talk.apply({ ...PUSH, title: "Push\nnow" });
  assert.deepEqual(known(), plugin);
  talk.apply(mark);
  talk.apply({ ...PUSH, method: "select", options: ["Yes", "No"] });
  assert.deepEqual(known(), { ours: true, agrees: true });
  assert.equal(talk.status, "", "the footer stays as it is");
});

test("requests: only what is declared as a question of the list may be answered without the user", () => {
  /** What is known about a question after this text. */
  const after = (text?: string) => {
    const talk = new Talk();
    talk.apply(declares(text));
    talk.apply(PUSH);
    const [question] = talk.questions;
    return [question!.ours, question!.agrees, agreesAt(question!)];
  };
  assert.deepEqual(after(JSON.stringify({ kind: "push", title: "Push" })), [true, true, 0]);
  assert.deepEqual(after(JSON.stringify({ kind: "failures", title: "Push" })), [true, true, 0], "no kind waits for good any more");
  // Not on the list, also not by a name that every object has.
  for (const kind of ["made-up", "constructor", "__proto__", 1, undefined]) assert.deepEqual(after(JSON.stringify({ kind, title: "Push" })), [true, false, undefined], String(kind));
  // Nothing that says what comes.
  for (const text of [undefined, "", "Push", "null", "[]", "{", '{"kind":"push"}', '{"kind":"push","title":1}']) assert.deepEqual(after(text), [undefined, false, undefined], text);
});

test("requests: the harmless button is last, and no dialog asks for text", () => {
  const talk = new Talk();
  assert.equal(talk.apply({ type: "extension_ui_request", id: "1", method: "confirm", title: "Branch", message: "Switch?" }), undefined);
  talk.apply({ type: "extension_ui_request", id: "2", method: "select", title: "Which?", options: ["this one", "Do not read"] });
  assert.deepEqual(talk.questions.map((question) => question.choices.map(({ label }) => label)), [["Yes", "No"], ["this one", "Do not read"]]);
  assert.deepEqual(talk.questions[0]!.choices[1]!.reply, { type: "extension_ui_response", id: "1", confirmed: false });
  assert.deepEqual(talk.questions[1]!.choices[0]!.reply, { type: "extension_ui_response", id: "2", value: "this one" });
  // A choice has only a title, so its further lines are the message.
  talk.apply({ type: "extension_ui_request", id: "4", method: "select", title: "x: note\nMay it?\n\ntext: a", options: ["Yes", "No"] });
  const { title, message } = talk.questions.pop()!;
  assert.deepEqual([title, message, talk.questions[1]!.message], ["x: note", "May it?\n\ntext: a", ""]);
  talk.answered(talk.questions[0]!, "No");
  assert.equal(talk.questions.length, 1);
  for (const method of ["input", "editor"]) {
    assert.deepEqual(talk.apply({ type: "extension_ui_request", id: "3", method }), { type: "extension_ui_response", id: "3", cancelled: true });
  }
  talk.apply({ type: "extension_ui_request", method: "setStatus", statusText: "commander of app · c1 working" });
  talk.apply({ type: "extension_ui_request", method: "notify", message: "No check of c1: small" });
  assert.equal(talk.status, "commander of app · c1 working");
  assert.deepEqual(talk.entries.at(-1), { kind: "line", text: "No check of c1: small", tone: "info", notice: true });
});

test("asked: a background or an advice of nothing but spaces is left out", () => {
  const talk = new Talk();
  const options = [{ label: "yes", what: "It happens.", pros: [], cons: [], recommended: " \n" }, { label: "no", what: "Nothing.", pros: [], cons: [], recommended: "\x1b[2J" }];
  const details = { questions: [{ topic: "time", question: "Now?", background: "  ", options }] };
  talk.apply({ type: "tool_execution_end", toolName: "ask_user", isError: false, result: { content: [], details } });
  const [asked] = talk.asked;
  assert.equal("background" in asked!, false);
  assert.deepEqual(asked!.options.map((option) => "recommended" in option), [false, false]);
});

test("asked: questions of the commander stay open until they are answered, also after a restart", () => {
  const options = [{ label: "yes\x1b[2J", what: "It\nhappens.", pros: ["good"], cons: [] }, { label: "no", what: "Nothing.", pros: [], cons: [] }];
  const details = { questions: [{ topic: "time", question: "Now?", options }] };
  const content = [{ type: "text", text: "The form is open." }];
  const talk = new Talk();
  talk.apply({ type: "tool_execution_start", toolName: "ask_user", args: details });
  assert.deepEqual([talk.entries, talk.asked], [[], []], "nothing is asked before the call was checked");
  talk.apply({ type: "tool_execution_end", toolName: "ask_user", isError: true, result: { content: [{ type: "text", text: "Two options have the same label." }] } });
  assert.deepEqual([talk.entries.length, talk.asked.length], [1, 0]);
  talk.apply({ type: "tool_execution_end", toolName: "ask_user", isError: false, result: { content, details } });
  assert.deepEqual(talk.entries.at(-1), { kind: "asked", questions: ["Now?"] });
  assert.deepEqual([talk.asked[0]!.options[0]!.label, talk.asked[0]!.options[0]!.what], ["yes", "It happens."]);
  // A question that is asked again is there once.
  talk.apply({ type: "tool_execution_end", toolName: "ask_user", isError: false, result: { content, details } });
  assert.equal(talk.asked.length, 1);
  const history = [{ role: "user", content: "do it" }, { role: "toolResult", toolName: "ask_user", content, details, isError: false }];
  talk.load(history);
  assert.equal(talk.asked.length, 1);
  talk.load([...history, { role: "user", content: "yes" }]);
  assert.deepEqual(talk.asked, []);
  talk.load(history);
  talk.clear();
  assert.deepEqual(talk.asked, []);
});

test("load: the history of a session is shown again, with what was said meanwhile", () => {
  const talk = new Talk();
  talk.note("The settings are broken.", "error");
  talk.load([
    { role: "user", content: "do it" },
    { role: "custom", customType: "commander-focus", content: "[note of dgrm] focus", display: false },
    assistant("On it.", { content: [{ type: "text", text: "On it." }, { type: "toolCall", name: "space_status", arguments: {} }] }),
    { role: "toolResult", content: [{ type: "text", text: "Space app" }] },
    news({ task: "c1", role: "coder", title: "both", state: "silent" }),
  ]);
  assert.deepEqual(talk.entries.map((entry) => (entry.kind === "plan" ? entry.plan : entry.kind === "asked" ? "" : entry.text)), [
    "do it",
    "On it.",
    "Looked at the space",
    "coder c1 (both) stopped without a report.",
    "The settings are broken.",
  ]);
  talk.clear();
  assert.deepEqual(talk.entries, []);
});

test("taken back: only a question that no work waits for goes that way, and the conversation says so", () => {
  const talk = new Talk();
  const back = (number: string) => talk.apply({ type: "extension_ui_request", id: "9", method: "setStatus", statusKey: TAKEN_BACK, statusText: number });
  talk.apply(declares(JSON.stringify({ kind: "push", title: "Push", beside: 1 })));
  talk.apply(PUSH);
  talk.apply(declares(JSON.stringify({ kind: "push", title: "Push" })));
  talk.apply({ ...PUSH, id: "2" });
  assert.deepEqual(talk.questions.map(({ id, beside }) => [id, beside]), [["1", 1], ["2", undefined]]);
  for (const number of ["2", "", "undefined"]) back(number);
  assert.equal(talk.questions.length, 2);
  back("1");
  assert.deepEqual(talk.questions.map(({ id }) => id), ["2"]);
  assert.deepEqual(talk.entries.map((entry) => "text" in entry && entry.text), ["Push: this question is over without an answer"]);
  // A plugin cannot say that its question holds up nothing.
  talk.apply(declares(JSON.stringify({ kind: "push", title: "Push", beside: 3 })));
  talk.apply({ ...PUSH, id: "3", title: "Mine" });
  assert.equal(talk.questions.at(-1)!.beside, undefined);
});
