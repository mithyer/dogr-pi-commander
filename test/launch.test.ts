import assert from "node:assert/strict";
import { test } from "node:test";
import { handOver, isSupportedPi, piArguments, takeOver } from "../src/launch.ts";

test("piArguments: the fixed options are always there", () => {
  const fixed = ["-ne", "-ns", "-nbt", "-e", "/x.ts", "--system-prompt", "/p.md"];
  assert.deepEqual(piArguments("/x.ts", "/p.md", []), fixed);
  assert.deepEqual(piArguments("/x.ts", "/p.md", ["--model", "a/b", "--continue"]), [...fixed, "--model", "a/b", "--continue"]);
});

test("piArguments: an option that could bring a tool back is refused", () => {
  for (const option of ["-e", "--extension", "--tools", "-t", "--skill", "--system-prompt", "a prompt"]) {
    assert.throws(() => piArguments("/x.ts", "/p.md", [option, "y"]), /not allowed/, option);
  }
  // The value of an allowed option must not hide another option.
  assert.throws(() => piArguments("/x.ts", "/p.md", ["--model", "--tools"]), /needs a value/);
  assert.throws(() => piArguments("/x.ts", "/p.md", ["--model"]), /needs a value/);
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
