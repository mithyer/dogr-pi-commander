#!/usr/bin/env node
// Stands in for agy in the pi of the commander and its agents (`AGY_BIN`), and starts the real one behind the lock of src/agy.ts.
// With the word `hook` it is the lock itself: agy asks it before every call of a tool.
// TEST:agy.test.ts

import { spawn } from "node:child_process";
import { constants } from "node:os";
import { fileURLToPath } from "node:url";
import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { REAL_AGY, lockHome, permit, redirect, startOf, verdictOf } from "../src/agy.ts";

/** How long the last words of agy are waited for after its end, in milliseconds. */
const LAST_WORDS = 1_000;

/** Answers one question of agy. */
async function answer(): Promise<void> {
  const pieces: Buffer[] = [];
  for await (const piece of process.stdin) pieces.push(piece);
  process.stdout.write(`${JSON.stringify(verdictOf(Buffer.concat(pieces).toString("utf8")))}\n`);
}

/**
 * Calls back for every line of a stream.
 *
 * @param stream - the stream
 * @param take - gets a line without its end
 */
function eachLine(stream: Readable, take: (line: string) => void): void {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  stream.on("data", (piece: Buffer) => {
    const lines = (rest + decoder.write(piece)).split("\n");
    rest = lines.pop()!;
    lines.forEach(take);
  });
}

/**
 * Starts the real agy and stays between it and the bridge.
 *
 * @param args - the arguments the bridge gave
 */
function start(args: string[]): void {
  const what = startOf(args);
  const asks = what === "ask";
  // A question works in the root folder, which no repository and no other user can put anything into.
  const cwd = asks ? "/" : lockHome(what.home, [process.execPath, fileURLToPath(import.meta.url), "hook"]);
  const child = spawn(process.env[REAL_AGY] || "agy", args, { cwd, stdio: asks ? "inherit" : ["pipe", "pipe", "inherit"] });
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  child.on("error", (error) => {
    process.stderr.write(`dgrm-agy: ${error.message}\n`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    const end = () => process.exit(code ?? 128 + (signal ? constants.signals[signal] : 0));
    // What agy said last may still be on its way. A program it left behind can keep the pipe open, so there is a limit.
    child.on("close", () => process.stdout.write("", end));
    setTimeout(end, LAST_WORDS);
  });

  const { stdin, stdout } = child;
  if (!stdin || !stdout) return;
  // agy may end first; its exit is reported above.
  stdin.on("error", () => {});
  eachLine(process.stdin, (line) => {
    const message = redirect(line, cwd);
    if (message) stdin.write(`${message}\n`);
  });
  process.stdin.on("end", () => stdin.end());
  eachLine(stdout, (line) => {
    const answer = permit(line);
    if (answer) stdin.write(`${answer}\n`);
    else process.stdout.write(`${line}\n`);
  });
}

try {
  if (process.argv[2] === "hook") await answer();
  else start(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`dgrm-agy: ${(error as Error).message}\n`);
  process.exitCode = 1;
}
