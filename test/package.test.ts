// What the repository does to a person's own pi. Only a scratch folder of pi is used, and no model is asked.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("package: a pi that had the repository installed as a package gets nothing from it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-package-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const copy = join(dir, "package");
  mkdirSync(copy);
  for (const name of ["package.json", "extensions", "prompts", "src"]) cpSync(at(`../${name}`), join(copy, name), { recursive: true });
  const env = { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: join(dir, "pi"), PI_OFFLINE: "1" };
  const pi = at("../node_modules/.bin/pi");
  const installed = spawnSync(pi, ["install", copy], { cwd: dir, env, encoding: "utf8" });
  assert.equal(installed.status, 0, installed.stderr);

  const child = spawn(pi, ["--mode", "rpc", "--no-session"], { cwd: dir, env });
  t.after(() => child.kill("SIGKILL"));
  let said = "";
  let errors = "";
  child.stderr.on("data", (part) => (errors += part));
  const answer = new Promise<any>((resolve, reject) => {
    child.on("close", () => reject(new Error(`pi ended: ${errors}`)));
    child.stdout.on("data", (part) => {
      said += part;
      const line = said.split("\n").find((text) => text.includes('"get_commands"'));
      if (line && said.includes(`${line}\n`)) resolve(JSON.parse(line));
    });
  });
  child.stdin.write(`${JSON.stringify({ id: "1", type: "get_commands" })}\n`);
  const commands: { name: string; sourceInfo?: { path?: string } }[] = (await answer).data.commands;

  assert.deepEqual(commands.filter((command) => JSON.stringify(command).includes(copy)).map((command) => command.name), []);
  assert.doesNotMatch(errors, /Failed to load/);
});
