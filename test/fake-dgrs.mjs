#!/usr/bin/env node
// Stand-in for dgrs: answers `shell world`, `shell doc get` and `shell doc set` from files in FAKE_DIR, in the form dgrs 0.2.5 uses.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.FAKE_DIR;
const args = process.argv.slice(2);
appendFileSync(join(dir, "calls.jsonl"), `${JSON.stringify({ args, socket: process.env.HC_SOCKET })}\n`);

/** Prints an answer in the envelope of dgrs. */
const say = (body) => process.stdout.write(`${JSON.stringify({ schema: "dogr-shell.cmd/1", ...body })}\n`);
/** The value that follows an option. */
const option = (name) => args[args.indexOf(name) + 1];

if (args[1] === "world") {
  process.stdout.write(readFileSync(join(dir, "world.json")));
} else if (args[1] === "doc") {
  const file = join(dir, `doc-${args[3]}.json`);
  const now = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { version: 0, value: null };
  if (args[2] === "get") {
    say({ ok: true, result: now });
  } else if (Number(option("--version")) !== now.version) {
    say({ ok: false, error: { kind: "conflict", message: "the document has another version" } });
    process.exitCode = 1;
  } else {
    const next = { version: now.version + 1, value: JSON.parse(option("--value")) };
    writeFileSync(file, JSON.stringify(next));
    say({ ok: true, result: next });
  }
} else {
  process.stderr.write("fake-dgrs: unknown command\n");
  process.exitCode = 2;
}
