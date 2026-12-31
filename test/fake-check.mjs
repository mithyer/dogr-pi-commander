// Stand-in for the pi that `dgrm --check` starts twice: it acts as if it had loaded our extensions. `probe.test.ts` uses the real one.
import { appendFileSync } from "node:fs";
import { join } from "node:path";

const task = process.env.DOGR_COMMANDER_TASK;
if (task) appendFileSync(join(task, "notes.jsonl"), `${JSON.stringify({ kind: "started", pid: process.pid, at: Date.now() })}\n`);
process.stdin.on("data", (piece) => {
  if (!String(piece).includes("get_commands")) return;
  const data = { commands: [{ name: "dgrm-stop-all", source: "extension" }] };
  process.stdout.write(`${JSON.stringify({ type: "response", command: "get_commands", success: true, data })}\n`);
});
