// Made-up data and stand-ins for the tests. Nothing here comes from a real computer.

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Env } from "../src/backend.ts";
import type { World, WorldPane } from "../src/world.ts";

/**
 * Makes a pane.
 *
 * @param native - the id of its terminal
 * @param more - fields that differ from the usual ones
 * @returns the pane
 */
export function pane(native: string, more: Partial<WorldPane> = {}): WorldPane {
  return {
    id: { native },
    cwd: "/work/app",
    foreground: { name: "zsh", cwd: "/work/app" },
    activity: { state: "unknown", failed: false },
    labels: {},
    ...more,
  };
}

/**
 * A backend with the space `sp-home` (t1, t2, t3), the space `sp-other` (t4), a terminal without a space (t5), and a connected
 * computer that uses the id t1 as well.
 *
 * @returns the picture
 */
export function world(): World {
  return {
    machines: [
      {
        id: { machine: "remote" },
        origin: "ssh",
        workspaces: [{ id: { native: "sp-remote" }, label: "remote", tabs: [{ label: "1", panes: [pane("t1"), pane("t9")] }] }],
      },
      {
        id: { machine: "local" },
        origin: "host",
        workspaces: [
          {
            id: { native: "sp-home" },
            label: "app",
            tabs: [
              { label: "1", panes: [pane("t1"), pane("t2", { activity: { state: "working" } })] },
              { label: "2", panes: [pane("t3", { labels: { "dogr.commander": "sp-home" } })] },
            ],
          },
          { id: { native: "sp-other" }, label: "secret", tabs: [{ label: "1", panes: [pane("t4")] }] },
          { id: { native: "herdr-core" }, implicit: true, tabs: [{ label: "1", panes: [pane("t5")] }] },
        ],
      },
    ],
  };
}

/** A folder with a world for the stand-in of dgrs, and the environment of a terminal in it. */
export interface Rig {
  /** The folder; the stand-ins keep their files in it. */
  dir: string;
  /** The environment of terminal t1. */
  env: Env;
  /** Removes the folder. */
  remove(): void;
}

/**
 * Sets up the stand-ins `fake-dgrs.mjs`, `fake-pi.mjs` and `fake-agent.mjs`.
 *
 * @returns the folder and the environment
 */
export function rig(): Rig {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-test-"));
  writeFileSync(join(dir, "world.json"), JSON.stringify(world()));
  const at = (name: string) => fileURLToPath(new URL(name, import.meta.url));
  for (const name of ["fake-dgrs.mjs", "fake-pi.mjs", "fake-agent.mjs"]) chmodSync(at(name), 0o755);
  return {
    dir,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      FAKE_DIR: dir,
      DOGR_DGRS: at("fake-dgrs.mjs"),
      DOGR_PI: at("fake-pi.mjs"),
      HC_TERMINAL_ID: "t1",
      HC_TERMINAL_SOCKET: "/made-up/core.sock",
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/**
 * Waits until something is there.
 *
 * @param look - returns the thing, or something falsy while it is missing
 * @param limit - the longest time to wait, in milliseconds
 * @returns the thing
 */
export async function until<T>(look: () => T | Promise<T>, limit = 15_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + limit; Date.now() < end; await new Promise((next) => setTimeout(next, 30))) {
    const found = await look();
    if (found) return found;
  }
  throw new Error(`Nothing after ${limit} ms: ${look}`);
}

/**
 * Sets up a {@link rig} whose agents are ended after the test.
 *
 * @param t - the test
 * @returns the folder and the environment, in which the stand-in for an agent is the program pi
 */
export function crewRig(t: { after(fn: () => void): void }): Rig {
  const r = rig();
  r.env.DOGR_PI = fileURLToPath(new URL("fake-agent.mjs", import.meta.url));
  t.after(() => {
    const file = join(r.dir, "started.json");
    for (const { pid } of existsSync(file) ? Object.values<any>(JSON.parse(readFileSync(file, "utf8"))) : []) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It ended by itself.
      }
    }
    r.remove();
  });
  return r;
}

/**
 * Makes a git repository with one commit on the branch `main`, in the folder `repo`.
 *
 * @param dir - the folder to make it in
 * @returns the path of the repository and a function that runs git in it and returns what it printed
 */
export function repository(dir: string): { folder: string; git: (...words: string[]) => string } {
  const folder = join(realpathSync(dir), "repo");
  mkdirSync(folder);
  // Without the settings of the user, who may sign commits or have hooks.
  const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...words: string[]) =>
    execFileSync("git", ["-c", "user.name=made-up", "-c", "user.email=made-up@example.invalid", ...words], { cwd: folder, env, encoding: "utf8" }).trim();
  git("init", "--quiet", "-b", "main");
  writeFileSync(join(folder, "a.txt"), "one\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "first");
  return { folder, git };
}

/**
 * Adds a submodule to a repository and commits it there. Its branch `main` is checked out.
 *
 * @param project - the repository, as {@link repository} made it
 * @param path - where the submodule lies in it
 * @returns the folder of the submodule and a function that runs git in it
 */
export function submodule(project: ReturnType<typeof repository>, path: string): ReturnType<typeof repository> {
  const from = `${project.folder}-${path.replaceAll("/", "-")}`;
  mkdirSync(from);
  project.git("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", repository(from).folder, path);
  project.git("commit", "--quiet", "-m", `add ${path}`);
  const folder = join(project.folder, path);
  return { folder, git: (...words) => project.git("-C", folder, ...words) };
}
