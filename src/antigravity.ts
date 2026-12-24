// The one extension of the user that may come along: it brings the models of Antigravity. Any other one stays out, because it could bring
// a tool that writes; this one does too, and src/agy.ts is the lock made and tried for it.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { REAL_AGY } from "./agy.ts";
import type { Env } from "./backend.ts";
import { type Choice, readSettings, settingsFile } from "./roles.ts";

/** What pi needs to have the models of Antigravity. */
export interface Bridge {
  /** The folder of the extension. */
  extension: string;
  /** Variables for its pi: paths and switches, nothing secret. */
  env: Record<string, string>;
  /**
   * The tools of its gate. They run nothing and only answer agy with a refusal, but without them it takes no message, so a pi with a
   * list of tools has to name them.
   */
  tools: string[];
  /** The path of a text for the system prompt: how agy calls the tools of pi. Models that have to guess it often fail to report. */
  prompt: string;
}

/**
 * Tells whether a model comes from Antigravity.
 *
 * @param choice - the model
 * @returns true when it needs the extension
 */
export function isAntigravity({ model }: Choice): boolean {
  return model.startsWith("antigravity/");
}

/**
 * Looks for the extension, where `pi install npm:@estebanforge/pi-antigravity-bridge` puts it.
 *
 * @param env - the environment
 * @returns how to load it behind the lock, or undefined when it is not installed
 */
// TEST:antigravity.test.ts[find]
export function findBridge(env: Env): Bridge | undefined {
  const pi = env.PI_CODING_AGENT_DIR || join(env.HOME || homedir(), ".pi", "agent");
  const extension = join(pi, "npm", "node_modules", "@estebanforge", "pi-antigravity-bridge");
  if (!existsSync(join(extension, "package.json"))) return undefined;
  return {
    extension,
    tools: ["agy_bash", "agy_write", "agy_edit"],
    prompt: fileURLToPath(new URL("../prompts/antigravity.md", import.meta.url)),
    // These win over the user's settings of the extension, which are made for the user's own pi.
    env: {
      AGY_BIN: fileURLToPath(new URL("../bin/dgrm-agy.ts", import.meta.url)),
      // The commander hands its environment on, and there AGY_BIN is the lock already.
      [REAL_AGY]: env[REAL_AGY] || env.AGY_BIN || "agy",
      // The lock knows this way of running agy only.
      AGY_ENGINE: "acp",
      // agy works with the tools of pi, so that the extensions of the commander judge every call.
      AGY_BRIDGE_TOOLS: "all",
      // The gate of the extension itself, as a second lock: it refuses agy's own tools for files and commands.
      AGY_APPROVALS: "dedicated",
      AGY_APPROVALS_MODE: "deny",
      // No tools and no agents of its own beside ours.
      AGY_ASK_TOOL: "0",
      AGY_WEB_TOOLS: "0",
      AGY_BACKGROUND_WATCH: "0",
      AGY_ACP_LEAN_AGENT_OPT_IN: "0",
    },
  };
}

/**
 * Tells what the pi of an agent needs for its models. Most agents need nothing, and then the extension stays out.
 *
 * @param models - the models of its task, the first one to begin with
 * @param env - the environment of the commander
 * @returns how to load the extension, or undefined when it is not needed
 * @throws Error when the first model needs it and it is switched off or not installed. A later model is only skipped then.
 */
// TEST:antigravity.test.ts[agents]
export function bridgeFor(models: Choice[], env: Env): Bridge | undefined {
  if (!models.some(isAntigravity)) return undefined;
  const on = readSettings(settingsFile(env)).antigravity;
  const bridge = on ? findBridge(env) : undefined;
  if (bridge || !isAntigravity(models[0]!)) return bridge;
  const why = on ? "their pi extension is not installed" : "the user has not switched them on behind the Models button of this window";
  throw new Error(`The models of Antigravity cannot be used: ${why}. Tell the user.`);
}
