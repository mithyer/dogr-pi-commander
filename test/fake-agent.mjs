#!/usr/bin/env node
// Stand-in for the pi of an agent with the worker extension: it writes the same notes, but the text of the instruction says what happens.
import { writeFileSync } from "node:fs";
import { TaskFolder, nextOrder } from "../src/tasks.ts";

const folder = new TaskFolder(process.env.DOGR_COMMANDER_TASK);
if (process.argv.includes("made-up/broken")) {
  console.log("No API key found for made-up.");
  process.exit(1);
}
// Like the real one: an agent that is opened again names the conversation it goes on with.
const given = process.argv.indexOf("--session");
folder.note({ kind: "started", pid: process.pid, at: Date.now(), ...(given > 0 ? { session: process.argv[given + 1] } : {}) });
// Dies before it takes its instruction: what `start` has to report alone.
if (process.argv.includes("made-up/early")) await new Promise(() => setTimeout(() => process.exit(1), 300));
let taken = nextOrder(folder.notes());
let stubborn = false;

setInterval(() => {
  for (const order of folder.orders().slice(taken)) {
    folder.note({ kind: "took", order: taken++, at: Date.now() });
    if (order.kind === "end" && !stubborn) {
      folder.note({ kind: "ended" });
      process.exit(0);
    }
    if (order.kind === "stop") folder.note({ kind: "rest", why: "stopped" });
    if (order.kind !== "instruction") continue;
    folder.note({ kind: "busy", by: "commander" });
    stubborn = order.text.includes("stubborn");
    if (order.text.includes("refused")) folder.note({ kind: "refused", tool: "write", reason: "outside" });
    if (order.text.includes("silent")) folder.note({ kind: "rest", why: "silent", at: Date.now() });
    const { plan } = folder.task();
    if (plan && order.text.startsWith("plan")) writeFileSync(plan, "a made-up plan");
    if (order.text.includes("report")) {
      const outcome = ["failed", "rejected"].find((each) => order.text.includes(each)) ?? "done";
      folder.note({ kind: "report", report: { outcome, summary: order.text }, at: Date.now() });
      folder.note({ kind: "rest", why: "report", at: Date.now() });
    }
    // The user takes over right after the report, before the commander has looked.
    if (order.text.includes("typed-after")) {
      folder.note({ kind: "user" });
      folder.note({ kind: "busy", by: "user" });
    }
    if (order.text.includes("user")) folder.note({ kind: "user" });
    if (order.text.includes("crash")) process.exit(1);
  }
}, 20);
