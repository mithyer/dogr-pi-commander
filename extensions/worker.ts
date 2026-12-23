// The pi extension of every agent the commander starts. It takes the orders of the commander, writes down what happens, adds the tool
// `report`, and refuses tool calls that leave the task.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { refuse } from "../src/guard.ts";
import { failureOf, useModel } from "../src/recovery.ts";
import { type Report, type Rest, TASK_VAR, TaskFolder } from "../src/tasks.ts";
import { oneLine } from "../src/world.ts";

/** How often the agent looks for new orders, in milliseconds. */
const LOOK_EVERY = 500;

/** Stands in front of every instruction, because the model sees what the user types in the same way. The worker prompt names it. */
const FROM_COMMANDER = "[instruction of the commander]";

/** Sent once when the agent stops without a report. */
const REMINDER =
  "You stopped without a report. If the work is not finished, go on. Otherwise call the tool `report` now: `done`, `failed`, or " +
  "`question` when you need an answer.";

/** Sent to the next model after one failed. The work so far stays in the session, so it only has to go on. */
const GO_ON = `${FROM_COMMANDER}\nThe model before you failed. Go on with the last instruction where it stopped. Look at what is already there first.`;

/** The parameters of the tool `report`; the same fields as {@link Report}. */
const REPORT_PARAMETERS = {
  type: "object",
  properties: {
    outcome: { type: "string", enum: ["done", "failed", "question"], description: "question: you need an answer to go on" },
    summary: { type: "string", description: "What you did, or why it failed. Say plainly what is not done or not checked." },
    question: { type: "string", description: "The question, with the choices you see. Only for the outcome question." },
    commits: { type: "array", items: { type: "string" }, description: "The commits you made" },
    checks: {
      type: "array",
      description: "The checks you really ran, with their real results",
      items: {
        type: "object",
        properties: { command: { type: "string" }, passed: { type: "boolean" } },
        required: ["command", "passed"],
        additionalProperties: false,
      },
    },
    files: { type: "array", items: { type: "string" }, description: "Files somebody should read" },
  },
  required: ["outcome", "summary"],
  additionalProperties: false,
};

/**
 * The entry point pi calls.
 *
 * @param pi - the interface of pi for extensions
 * @throws Error when pi was not started by the commander
 */
// TEST:worker.test.ts
export default function worker(pi: ExtensionAPI): void {
  const path = process.env[TASK_VAR];
  if (!path) throw new Error("This extension belongs to an agent of the commander.");
  const folder = new TaskFolder(path);
  const task = folder.task();

  /** Looks for orders while the session is open. */
  let timer: NodeJS.Timeout | undefined;
  /** Whether a run is going on. A reminder belongs to the run before it. */
  let busy = false;
  /** Who began the current run. */
  let by: "commander" | "user" = "commander";
  /** Whether the current run handed in a report. */
  let reported = false;
  /** Whether the agent was already asked for its report in this run. */
  let reminded = false;
  /** The error of the model at the end of the last turn, if any. */
  let error: string | undefined;
  /** The number of the task's model that is in use. */
  let model = 0;
  /** Its name. */
  let used = task.models[0]?.model ?? "";

  /**
   * Goes to the next model of the task that pi can use.
   *
   * @param ctx - the context of the event
   * @returns whether there was one
   */
  const nextModel = async (ctx: ExtensionContext): Promise<boolean> => {
    while (++model < task.models.length) {
      const choice = task.models[model]!;
      if (!(await useModel(pi, ctx, choice))) continue;
      folder.note({ kind: "model", model: choice.model, after: used });
      used = choice.model;
      return true;
    }
    return false;
  };

  /** Starts to count a run anew. */
  const begin = (who: typeof by) => {
    by = who;
    reported = false;
    reminded = false;
    error = undefined;
  };

  /** Takes the orders that were not taken yet. The log says which, so an order is never carried out twice. */
  const takeOrders = (ctx: ExtensionContext) => {
    const taken = folder.notes().filter((note) => note.kind === "took").length;
    for (const [index, order] of folder.orders().entries()) {
      if (index < taken) continue;
      folder.note({ kind: "took", order: index, at: Date.now() });
      if (order.kind === "stop") {
        ctx.abort();
      } else if (order.kind === "end") {
        ctx.shutdown();
      } else {
        begin("commander");
        // Sent through pi instead of typed into the terminal: a text with several lines stays one message, it cannot mix with what
        // the user is typing, and pi tells the two apart.
        pi.sendUserMessage(`${FROM_COMMANDER}\n${order.text ?? ""}`, { deliverAs: "steer" });
      }
    }
  };

  pi.on("session_start", async (_event, ctx) => {
    folder.note({ kind: "started", pid: process.pid });
    pi.setSessionName(`${task.id}: ${task.title}`);
    ctx.ui.setStatus("commander", `${task.role} ${task.id} of the commander`);
    takeOrders(ctx);
    timer = setInterval(() => takeOrders(ctx), LOOK_EVERY);
  });

  pi.on("session_shutdown", async (event) => {
    clearInterval(timer);
    if (event.reason === "quit") folder.note({ kind: "ended" });
  });

  pi.on("input", async (event) => {
    if (event.source === "extension") return;
    folder.note({ kind: "user" });
    // A remark of the user during a run does not make it the user's own run; the report is still owed.
    if (!busy) begin("user");
  });

  pi.on("agent_start", async () => {
    if (!busy) folder.note({ kind: "busy", by });
    busy = true;
  });

  pi.on("agent_end", async (event) => {
    error = failureOf(event.messages);
  });

  pi.on("agent_settled", async (event, ctx) => {
    let why: Rest;
    if (reported) why = "report";
    else if (by === "user") why = "user";
    else if (event.aborted) why = "stopped";
    else if (error && (await nextModel(ctx))) {
      // pi tried again on its own before this, so the model or its provider really is of no use now.
      begin("commander");
      pi.sendUserMessage(GO_ON);
      return;
    } else if (error) {
      why = "error";
      // Often the network was away and no model is to blame, so the next instruction begins with the preferred one again. Otherwise a
      // debugger would stay on the model of the author.
      if (task.models.length > 1) {
        model = -1;
        await nextModel(ctx);
      }
    }
    else if (reminded) why = "silent";
    else {
      reminded = true;
      pi.sendUserMessage(REMINDER);
      return;
    }
    busy = false;
    folder.note({ kind: "rest", why, ...(why === "error" ? { error } : {}) });
  });

  pi.on("tool_call", async (event) => {
    const reason = refuse(event.toolName, event.input as Record<string, unknown>, task);
    if (!reason) return undefined;
    folder.note({ kind: "refused", tool: event.toolName, reason: oneLine(reason) });
    return { block: true, reason: `Refused: ${reason} Do not work around this. If the task needs it, report it as a question.` };
  });

  pi.registerTool({
    name: "report",
    label: "Report",
    description: "Hands your result to the commander and ends your work on this instruction. Call it exactly once, at the end.",
    parameters: REPORT_PARAMETERS as any,
    async execute(_id, params) {
      // An answer to the user is no result of the task: it would wake the commander and hide the real report.
      if (by === "user") {
        const text = "Not handed over: the user asked this, not the commander. Answer the user here, in plain text.";
        return { content: [{ type: "text", text }], details: undefined };
      }
      folder.note({ kind: "report", report: params as Report, at: Date.now() });
      reported = true;
      return { content: [{ type: "text", text: "Handed over." }], details: params, terminate: true };
    },
  });
}
