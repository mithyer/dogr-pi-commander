import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DgrsError, dgrsRunner, findDgrs, locate } from "../src/backend.ts";
import { rig } from "./fixture.ts";

const herdr = { HC_TERMINAL_ID: "t7", HC_TERMINAL_SOCKET: "/a.sock" };
const dogr = { DGRN_TERMINAL_ID: "t8", DGRN_TERMINAL_SOCKET: "/b.sock" };

test("locate: names the backend by the socket of this terminal", () => {
  assert.deepEqual(locate(herdr), { backend: "herdr", flag: "--herdr", terminal: "t7", env: { HC_SOCKET: "/a.sock" } });
  assert.deepEqual(locate(dogr), {
    backend: "dogr-backend",
    flag: "--dogr-backend",
    terminal: "t8",
    env: { DGRN_SOCKET: "/b.sock" },
  });
});

test("locate: refuses no terminal, half a terminal and an unclear one", () => {
  assert.throws(() => locate({}), /not a terminal/);
  assert.throws(() => locate({ HC_TERMINAL_ID: "t7" }), /not a terminal/);
  assert.throws(() => locate({ ...herdr, ...dogr }), /DOGR_COMMANDER_BACKEND/);
  assert.equal(locate({ ...herdr, ...dogr, DOGR_COMMANDER_BACKEND: "dogr-backend" }).terminal, "t8");
});

test("findDgrs: the variable, then PATH, then the copy of the desktop", () => {
  const desktop = join("/home/x", "Library", "Application Support", "dev.dogr.desktop", "bin", "dgrs");
  assert.equal(findDgrs({ DOGR_DGRS: "/mine/dgrs" }, () => false), "/mine/dgrs");
  assert.equal(findDgrs({ PATH: "/a:/b", HOME: "/home/x" }, (p) => p === "/b/dgrs" || p === desktop), "/b/dgrs");
  assert.equal(findDgrs({ PATH: "/a", HOME: "/home/x" }, (p) => p === desktop), desktop);
  assert.throws(() => findDgrs({ PATH: "/a", HOME: "/home/x" }, () => false), /DOGR_DGRS/);
});

test("dgrsRunner: adds the backend and turns a refusal into its kind", async () => {
  const { dir, env, remove } = rig();
  try {
    const run = dgrsRunner(env.DOGR_DGRS!, locate(env), env);
    await run(["doc", "get", "x"]);
    const call = JSON.parse(readFileSync(join(dir, "calls.jsonl"), "utf8"));
    assert.deepEqual(call, { args: ["shell", "doc", "get", "x", "--herdr"], socket: "/made-up/core.sock" });
    const conflict = run(["doc", "set", "x", "--version", "5", "--value", "1"]);
    await assert.rejects(conflict, (error) => error instanceof DgrsError && error.kind === "conflict");
    // A program that fails behind `exec` is an answer. The real dgrs ends with status 5 then, although it says ok.
    const answer: any = await run(["exec", "--cwd", dir, "--", "git", "status"]);
    assert.equal(answer.result.code, 128);
    await assert.rejects(run(["nonsense"]), (error) => error instanceof DgrsError && error.kind === "failed");
  } finally {
    remove();
  }
});
