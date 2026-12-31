#!/usr/bin/env node
// Stand-in for pi: notes how it was started, then runs until the file `stop` appears in FAKE_DIR and ends with the status in it.
// It calls no model.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

if (process.argv.includes("--version")) {
  process.stdout.write(`${process.env.FAKE_PI_VERSION ?? "1.11.0"}\n`);
} else if (process.env.PI_CODING_AGENT_DIR?.includes("dgrm-check-")) {
  await import("./fake-check.mjs");
} else {
  const dir = process.env.FAKE_DIR;
  const { DOGR_COMMANDER_SPACE: space, DOGR_COMMANDER_MACHINE: machine, DOGR_COMMANDER_TOKEN: token, PI_CACHE_RETENTION: cache } = process.env;
  // The test reads this file as soon as it is there, so it has to be whole then.
  writeFileSync(join(dir, "pi.part"), JSON.stringify({ args: process.argv.slice(2), space, machine, token, cache }));
  renameSync(join(dir, "pi.part"), join(dir, "pi.json"));
  const timer = setInterval(() => {
    // A test that failed removes its folder without saying stop; this must not stay behind and hold the run open.
    if (!existsSync(dir)) process.exit(1);
    if (!existsSync(join(dir, "stop"))) return;
    clearInterval(timer);
    process.exitCode = Number(readFileSync(join(dir, "stop"), "utf8"));
  }, 20);
}
