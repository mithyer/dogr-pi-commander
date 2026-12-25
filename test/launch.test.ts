import assert from "node:assert/strict";
import { test } from "node:test";
import { agentCommand, handOver, isSupportedPi, piArguments, takeOver, withPreferred } from "../src/launch.ts";

test("piArguments: the fixed options are always there", () => {
  // Nothing of the project or of the user's own additions reaches the commander: no trust question, no settings, no added prompts.
  const fixed = [
    ...["-ne", "-ns", "-nbt", "--no-mcp", "--no-approve", "--no-prompt-templates", "-e", "/x.ts"],
    ...["--system-prompt", "/p.md", "--append-system-prompt", ""],
    ...["--session-dir", "/s"],
  ];
  assert.deepEqual(piArguments("/x.ts", "/p.md", "/s", []), fixed);
  assert.deepEqual(piArguments("/x.ts", "/p.md", "/s", ["--model", "a/b", "--continue"]), [...fixed, "--model", "a/b", "--continue"]);
});

test("piArguments: an option that could bring a tool back is refused", () => {
  for (const option of ["-e", "--extension", "--tools", "-t", "--skill", "--system-prompt", "a prompt", "--resume", "--mode"]) {
    assert.throws(() => piArguments("/x.ts", "/p.md", "/s", [option, "y"]), /not allowed/, option);
  }
  // The value of an allowed option must not hide another option.
  assert.throws(() => piArguments("/x.ts", "/p.md", "/s", ["--model", "--tools"]), /needs a value/);
  assert.throws(() => piArguments("/x.ts", "/p.md", "/s", ["--model"]), /needs a value/);
});

test("isSupportedPi: compares numbers, not texts", () => {
  for (const version of ["1.11.0", "1.11.3\n", "1.20.0", "2.0.0"]) assert.equal(isSupportedPi(version), true, version);
  for (const version of ["1.10.9", "1.9.0", "0.99.0", "", "what"]) assert.equal(isSupportedPi(version), false, version);
});

test("takeOver: reads what handOver wrote, and refuses a pi that was started by hand", () => {
  const home = { machine: "local", space: "sp-home" };
  assert.deepEqual(takeOver(handOver(home, "abc")), { home, token: "abc" });
  assert.throws(() => takeOver({}), /dgrm/);
});

test("agentCommand: hands on what pi needs, and nothing that could be a secret", () => {
  const start = { pi: "pi", extension: "/w.ts", prompts: ["/a.md", "/c.md"], role: "coder", task: "/tasks/c1", choice: { model: "a/b", thinking: "high" } } as const;
  const command = agentCommand({ ...start, prompts: [...start.prompts] }, { PATH: "/bin", HOME: "/home/x", SOME_API_KEY: "made-up" });
  assert.deepEqual(command.slice(0, 6), ["/usr/bin/env", "-u", "OSC7577_TOKEN", "PATH=/bin", "DOGR_COMMANDER_TASK=/tasks/c1", "pi"]);
  assert.ok(!command.join(" ").includes("made-up"));
  for (const flag of ["-ne", "-ns", "--no-mcp", "--no-approve"]) assert.ok(command.includes(flag), flag);
  assert.deepEqual(command.slice(-8), ["--append-system-prompt", "/a.md", "--append-system-prompt", "/c.md", "--model", "a/b", "--thinking", "high"]);
  const again = agentCommand({ ...start, prompts: [...start.prompts], session: "/s/one.jsonl" }, {});
  assert.deepEqual(again.slice(-2), ["--session", "/s/one.jsonl"]);
});

test("withPreferred: the model that was set, unless the person decided otherwise", () => {
  const choice = { model: "a/b", thinking: "high" };
  assert.deepEqual(withPreferred([], choice), ["--model", "a/b", "--thinking", "high"]);
  assert.deepEqual(withPreferred(["--thinking", "low"], choice), ["--thinking", "low", "--model", "a/b"]);
  assert.deepEqual(withPreferred([]), []);
  for (const extra of [["--model", "x/y"], ["--continue"], ["--session", "1"]]) assert.deepEqual(withPreferred(extra, choice), extra);
});
