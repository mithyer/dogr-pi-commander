// Stand-in for `pi --mode rpc`: notes what it is told in FAKE_DIR/rpc.jsonl and answers in the same form. It calls no model.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const note = (record) => appendFileSync(join(process.env.FAKE_DIR, "rpc.jsonl"), `${JSON.stringify(record)}\n`);
const send = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
const say = (text) => {
  send({ type: "message_start", message: { role: "assistant" } });
  send({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }] } });
  send({ type: "agent_settled" });
};

note({ args: process.argv.slice(2) });
let rest = "";
process.stdin.on("data", (piece) => {
  const lines = (rest + piece).split("\n");
  rest = lines.pop();
  for (const line of lines) {
    const record = JSON.parse(line);
    note(record);
    if (record.type === "get_messages") send({ type: "response", command: "get_messages", success: true, data: { messages: [] } });
    else if (record.type === "extension_ui_response") say("Thank you.");
    else if (record.type === "prompt" && record.message === "ask") {
      send({ type: "extension_ui_request", id: "q1", method: "confirm", title: "New branch", message: "Switch anyway?" });
    } else if (record.type === "prompt") {
      send({ type: "agent_start" });
      say(`Heard ${record.message.trim()}.`);
    }
  }
});
process.stdin.on("end", () => note({ type: "end" }));
