import assert from "node:assert/strict";
import { test } from "node:test";
import { DgrsError } from "../src/backend.ts";
import { SpaceScope, openScope } from "../src/scope.ts";
import { rig, world } from "./fixture.ts";

test("openScope: finds the space of this terminal, and keeps to a known one", async () => {
  const { env, remove } = rig();
  try {
    assert.deepEqual((await openScope(env)).home, { machine: "local", space: "sp-home" });
    const other = { machine: "local", space: "sp-other" };
    assert.deepEqual((await openScope(env, other)).home, other);
  } finally {
    remove();
  }
});

test("status: nothing of another space comes out", async () => {
  const scope = new SpaceScope(async () => world(), { machine: "local", space: "sp-home" }, "t1", "made-up");
  const text = JSON.stringify(await scope.status());
  assert.match(text, /"t3"/);
  assert.doesNotMatch(text, /"t4"|secret|remote/);
});

test("user panes: only the pi of the user, and its report when the backend keeps one", async () => {
  const calls: string[][] = [];
  const picture = world();
  const t2 = picture.machines[1]!.workspaces[0]!.tabs[0]!.panes[1]!;
  t2.foreground = { name: "pi", cwd: "/work/app" };
  const report = { program: "pi", cwd: "/work/app", values: { "--session": "made-up" } };
  let keeps = true;
  const run = async (args: string[]) => {
    if (args[0] === "world") return picture;
    calls.push(args);
    if (!keeps) throw new DgrsError("unsupported", "made-up");
    return { result: { resume: report } };
  };
  const scope = new SpaceScope(run, { machine: "local", space: "sp-home" }, "t1", "made-up");
  assert.equal((await scope.userPi("t2")).program, "pi");
  assert.deepEqual(await scope.resumeReport("t2"), report);
  keeps = false;
  assert.equal(await scope.resumeReport("t2"), undefined);
  // The commander itself, an agent, another space, a terminal without one, one that does not exist.
  for (const terminal of ["t1", "t3", "t4", "t5", "t99"]) await assert.rejects(scope.resumeReport(terminal), /not a pane of the user/, terminal);
  t2.foreground = { name: "zsh", cwd: "/work/app" };
  await assert.rejects(scope.resumeReport("t2"), /zsh is in front of t2/);
  const asked = ["resume-args", "t2", "--name", "--session", "--name", "--session-dir", "--name", "--agent-dir"];
  assert.deepEqual(calls, [asked, asked]);
});

test("claimDoc: writes the one document Dogr Desktop reads, and no other", async () => {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    return { result: { version: 3, value: null } };
  };
  const doc = new SpaceScope(run, { machine: "local", space: "sp-home" }, "t1", "made-up").claimDoc();
  assert.deepEqual(await doc.get(), { version: 3, value: null });
  await doc.set(3, { a: 1 });
  assert.deepEqual(calls, [
    ["doc", "get", "dogr-pi-commander"],
    ["doc", "set", "dogr-pi-commander", "--version", "3", "--value", '{"a":1}'],
  ]);
  assert.throws(() => new SpaceScope(run, { machine: "local", space: "--force x" }, "t1", "made-up"), /not supported/);
});

test("directed: nothing of the user, of another space or of the commander itself can be read or ended", async () => {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    return args[0] === "world" ? world() : { result: { text: "x" } };
  };
  const scope = new SpaceScope(run, { machine: "local", space: "sp-home" }, "t1", "made-up");
  for (const terminal of ["t1", "t2", "t4", "t5", "t9", "--all", ""]) {
    await assert.rejects(scope.readAgent(terminal), /not an agent/, terminal);
    await assert.rejects(scope.killAgent(terminal), /not an agent/, terminal);
  }
  assert.ok(calls.every(([name]) => name === "world"));
  assert.equal(await scope.readAgent("t3"), "x");
  await scope.killAgent("t3");
  assert.deepEqual(calls.at(-1), ["kill", "t3"]);
});

test("startAgent: the words of the program stay behind the separator", async () => {
  let words: string[] = [];
  const run = async (args: string[]) => {
    words = args;
    return { result: { herdr: { machine: {}, native: "t7" } } };
  };
  const scope = new SpaceScope(run, { machine: "local", space: "sp-home" }, "t1", "made-up");
  assert.equal(await scope.startAgent("c1", "coder", "/work", ["pi", "--label", "x"]), "t7");
  assert.deepEqual(words.slice(words.indexOf("--cwd")), ["--cwd", "/work", "--", "pi", "--label", "x"]);
  assert.match(words[words.indexOf("--label", 2) + 1]!, /^herdr\.tab=tb-[0-9a-f]+-c1$/);
});

test("folderFacts: branch, commit and the number of changed files", async () => {
  const facts = async (code: number, stdout: string) =>
    new SpaceScope(async () => ({ result: { code, stdout } }), { machine: "local", space: "sp-home" }, "t1", "made-up").folderFacts("/work");
  const head = "# branch.oid abc\n# branch.head main\n# branch.upstream origin/main\n";
  assert.deepEqual(await facts(0, `${head}1 .M N... x a.ts\n? b.ts\n`), { commit: "abc", branch: "main", changed: 2 });
  assert.deepEqual(await facts(0, "# branch.oid (initial)\n# branch.head (detached)\n"), { changed: 0 });
  assert.equal(await facts(128, ""), undefined);
});

test("uncommitted: only what git still lists, and everything when git cannot tell", async () => {
  const calls: string[][] = [];
  let code = 0;
  const run = async (args: string[]) => {
    calls.push(args.slice(args.indexOf("--") + 1));
    return { result: { code, stdout: " M a.ts\0?? new dir/b.ts\0", stderr: "" } };
  };
  const scope = new SpaceScope(run, { machine: "local", space: "sp-home" }, "t1", "made-up");
  assert.deepEqual(await scope.uncommitted("/work", []), []);
  assert.equal(calls.length, 0);
  assert.deepEqual(await scope.uncommitted("/work", ["a.ts", "new dir/b.ts", "c.ts"]), ["a.ts", "new dir/b.ts"]);
  assert.deepEqual(calls[0]!.slice(-3), [":(top,literal)a.ts", ":(top,literal)new dir/b.ts", ":(top,literal)c.ts"]);
  code = 128;
  assert.deepEqual(await scope.uncommitted("/work", ["c.ts"]), ["c.ts"]);
});

test("key: the same space of another backend is another one", () => {
  const key = (backend: string) => new SpaceScope(async () => null, { machine: "local", space: "sp-home" }, "t1", backend).key;
  assert.equal(key("a"), key("a"));
  assert.notEqual(key("a"), key("b"));
});

test("projectFacts: fixed commands that only read, and nothing but a commit id is let through", async () => {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args.slice(args.indexOf("--") + 1));
    return { result: { code: 0, stdout: "x\n", stderr: "" } };
  };
  const scope = new SpaceScope(run, { machine: "local", space: "sp-home" }, "t1", "made-up");
  assert.equal(await scope.projectFacts("/work", "abcdef1"), "x\n\nx");
  assert.ok(calls.every((words) => words[0] === "git" && words.includes("core.fsmonitor=false")));
  assert.equal(calls[1]!.at(-1), "abcdef1..HEAD");
  for (const from of ["--output=/tmp/x", "HEAD", "", "abcdef1..x"]) await assert.rejects(scope.projectFacts("/work", from), /id of a commit/, from);
  assert.equal(calls.length, 2);
});

test("projectFacts: a part that is very long is cut and says so", async () => {
  const lines = Array.from({ length: 5_000 }, (_, i) => `?? made-up-file-${i}`).join("\n");
  const run = async (args: string[]) => ({ result: { code: 0, stdout: args.includes("status") ? lines : "one commit", stderr: "" } });
  const scope = new SpaceScope(run, { machine: "local", space: "sp-home" }, "t1", "made-up");
  const facts = await scope.projectFacts("/work");
  assert.ok(facts.length < 25_000, String(facts.length));
  assert.match(facts, /\?\? made-up-file-0\n[^]*made-up-file-\d+\n\[cut: \d+ more lines\]\n\none commit$/);
});

test("names: nothing that git could take for an option or another branch, and no foreign space", async () => {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    return { result: { code: 0, stdout: "", stderr: "" } };
  };
  const scope = new SpaceScope(run, { machine: "local", space: "sp-home" }, "t1", "made-up");
  for (const name of ["-f", "--force", "@{-1}", "a b", "", "a:b", "a\nb", "HEAD~1"]) {
    await assert.rejects(scope.addBranch("/work", name), /cannot be used/, name);
    await assert.rejects(scope.addBranch("/work", "ok", name), /cannot be used/, name);
    await assert.rejects(scope.addWorktree("/work", "/new", "ok", name), /cannot be used/, name);
  }
  for (const space of ["sp-other", "sp-other.w1"]) await assert.rejects(scope.startAgent("c1", "coder", "/work", ["pi"], space), /does not belong/);
  assert.equal(calls.length, 0);
  await scope.addBranch("/work", "\u529f\u80fd/x-1", "origin/main");
  assert.deepEqual(calls[0]!.slice(-3), ["-c", "\u529f\u80fd/x-1", "origin/main"]);
  assert.ok(calls[0]!.indexOf("--timeout") < calls[0]!.indexOf("--"));
});
