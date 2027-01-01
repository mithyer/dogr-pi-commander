// Which tools may run in the pi of the commander: its own, and those of plugins as far as the user allows each call.

import { dirname } from "node:path";
import { askChoice, askYesNo } from "../ask.ts";
import { ANY, type Allowed, grantText } from "../grants.ts";
import { HandedOn, installedPlugins, judgePlugin, listCall, pluginOf } from "../plugins.ts";
import { purposeIn } from "../purpose.ts";
import { ASK_USER } from "../questions.ts";
import { ALWAYS, NO, SESSION, YES } from "../unattended.ts";
import { readSettings, writeSettings } from "../roles.ts";
import { tasksPlace } from "../tasks.ts";
import type { Context } from "./context.ts";

/** Every tool the commander has. Adding one that changes anything means updating the tool table in docs/design.md. */
const TOOLS = new Set([
  ...["space_status", "project_facts", "agent_start", "agent_send", "agent_reopen", "agent_answer", "agent_stop", "agent_read", "task_report"],
  ...["worktree_add", "worktree_remove", "branch_add", "branch_switch", "review_skip", "pane_read"],
  ...["git_commit", "git_push", "git_pull", "tag_add", "branch_land", ASK_USER, "wake_after", "goal_status"],
]);

/** The longest call of a plugin's tool that is put to the user; a longer one could hide its end. */
const LONGEST_CALL = 4_000;

/**
 * Judges every tool call in the pi of the commander.
 *
 * @param context - what the parts of the commander share
 */
export function guardTools(context: Context): void {
  const { pi, file } = context;

  // The second lock behind the flags -nbt and --no-mcp: whatever tool finds its way into this pi, only ours may run, and those of the
  // plugins that the user switched on for the commander. Of these the user allows every call that was not tried with our rules.
  // TEST:extension.test.ts[plugins]
  const plugins = installedPlugins(process.env);
  /** What the user allowed, for good and for now. The settings are read every time, so that taking it back counts at once. */
  const allowedNow = (): Allowed => {
    let lasting: Allowed = { tools: {}, commands: [], folders: [] };
    try {
      lasting = readSettings(file).allowed;
    } catch {
      // With a mistake in the settings the user is asked; `look` shows the mistake.
    }
    const { commands, folders, programs } = context.passing;
    return { tools: lasting.tools, commands: [...lasting.commands, ...commands], folders: [...lasting.folders, ...folders], programs };
  };
  /** The calls of the gateway to MCP servers that were allowed. */
  const handedOn = new HandedOn();
  pi.on("tool_execution_end", async (event) => handedOn.over(event.toolCallId));
  pi.on("tool_call", async (event, ctx) => {
    const { toolName: name } = event;
    const plugin = pluginOf(plugins, pi.getAllTools().find((each) => each.name === name)?.sourceInfo.path);
    const block = (reason: string) => ({ block: true, reason });
    if (!plugin) return TOOLS.has(name) ? undefined : block("The commander has no such tool. It directs agents only.");
    const input = event.input as Record<string, unknown>;
    // The commander has no files of its own to write, like a planner without a plan.
    const state = dirname(tasksPlace(process.env, "any"));
    const work = { role: "planner", folder: ctx.cwd, state, pi: process.env.PI_CODING_AGENT_DIR, allowed: allowedNow() } as const;
    const verdict = judgePlugin(plugin, name, input, work);
    /** Lets the call run, whoever allowed it. */
    const run = () => handedOn.allow(plugin, event.toolCallId, name, input);
    if (!verdict) return run();
    if ("refuse" in verdict) return block(`Refused: ${verdict.refuse} Do not work around this.`);
    if (handedOn.covers(plugin, event.parentToolCallId, name, input)) return undefined;
    const { always, session } = verdict;
    const grants = always ?? session;
    if (JSON.stringify(input).length > LONGEST_CALL) return block("Refused: the call is too long to be judged by the user. Make it shorter.");
    const subject = { kind: "plugin", title: `${plugin.name}: ${name}` } as const;
    const all = [verdict.ask, ...(verdict.also ?? [])];
    // The call itself stands below, so a long list of reasons would only push it out of sight.
    const reasons = all.length > 6 ? [...all.slice(0, 5), `And ${all.length - 5} more like these.`] : all;
    const about = purposeIn(ctx.sessionManager?.getBranch() ?? [], "the commander");
    const question = `${about && `${about}\n\n`}${reasons.join("\n")}${reasons.length > 1 ? "\n" : " "}May the commander call it with this?`;
    const no = block("The user did not allow this call. Do not try it another way.");
    // Without this line the user would look for the button that other questions have.
    const each = `There is no "${ALWAYS}" here: a call like this can do something else the next time.`;
    if (!grants) {
      const onceText = `${question}\n${each}\n\n${listCall(input)}`;
      return (await askYesNo(ctx, subject, onceText)) ? run() : no;
    }
    const list = grants.map((grant) => `- ${grantText(grant)}`).join("\n");
    const any = list.includes(ANY) ? `\n${ANY} is any path, number or variable. Every other word has to be the same.` : "";
    const button = always ? ALWAYS : SESSION;
    const lasts = always
      ? `"${ALWAYS}" lets every commander on this computer do this from now on. /setting takes it back.`
      : `"${SESSION}" lets this commander do this until it restarts or another conversation is opened. Nobody looks at the code then, and code can change files.`;
    const covers = `${lasts}\n${list}${any}`;
    // The harmless button is last, and the one beside it allows no more than this call.
    const text = `${question}\n\n${covers}\n\n${listCall(input)}`;
    const answer = await askChoice(ctx, subject, text, [button, YES, NO]);
    if (answer === SESSION && session) {
      for (const grant of session) {
        if ("program" in grant) context.passing.programs.push(grant.program);
        else if ("command" in grant) context.passing.commands.push(grant.command);
        else if ("folder" in grant) context.passing.folders.push(grant.folder);
      }
    }
    if (answer === ALWAYS && always) {
      try {
        writeSettings(file, { allow: { grants: always, on: true } });
      } catch (error) {
        // This call is allowed all the same; only the next one is asked about again.
        ctx.ui.notify(`Could not be saved: ${(error as Error).message}`, "error");
      }
    }
    return answer === button || answer === YES ? run() : no;
  });
}
