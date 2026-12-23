#!/usr/bin/env node
// Stand-in for pi: notes how it was started, then runs until the file `stop` appears in FAKE_DIR and ends with the status in it.
// It calls no model.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (process.argv.includes("--version")) {
  process.stdout.write(`${process.env.FAKE_PI_VERSION ?? "1.11.0"}\n`);
} else {
  const dir = process.env.FAKE_DIR;
  const { DOGR_COMMANDER_SPACE: space, DOGR_COMMANDER_MACHINE: machine, DOGR_COMMANDER_TOKEN: token } = process.env;
  writeFileSync(join(dir, "pi.json"), JSON.stringify({ args: process.argv.slice(2), space, machine, token }));
  const timer = setInterval(() => {
    if (!existsSync(join(dir, "stop"))) return;
    clearInterval(timer);
    process.exitCode = Number(readFileSync(join(dir, "stop"), "utf8"));
  }, 20);
}
