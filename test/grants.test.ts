// What can be allowed for good, and how it is written.

import assert from "node:assert/strict";
import { homedir } from "node:os";
import { test } from "node:test";
import { codeProgram, commandGrant, grantText, isCommand, isFolder, isGrant } from "../src/grants.ts";

/** Writes a command as it would be allowed; only `a.png` is a file that is there. */
const grant = (command: string) => commandGrant(command.split(" "), (word) => word === "a.png");

test("command: paths, numbers and variables may change, every other word stays", () => {
  for (const [command, wanted] of [
    ["simctl list devices", "simctl list devices"],
    ["otool -L build/a.dylib", "otool -L <any>"],
    ["sips -g pixelWidth a.png", "sips -g pixelWidth <any>"],
    ["made-up list --limit 5 $NAME ~/x", "made-up list --limit <any> <any> <any>"],
    ["made-up show --at=/made-up/x --kind=short", "made-up show --at=<any> --kind=short"],
    // It could be a command of the program as well.
    ["made-up db:status", "made-up db:status"],
    ["made-up b.png", "made-up b.png"],
  ]) {
    assert.equal(grant(command!), wanted, command);
  }
  assert.equal(commandGrant(["made-up", "show", "a b"], () => true), "made-up show <any>");
});

test("command: what runs code, writes a file or cannot be told is looked at every time", () => {
  for (const command of [
    ...["python3 -c 1", "python3.12 x", "node a.js", "npm ls", "make -n", "xcodebuild -list", "bash scripts/a.sh", "source a.sh", "arch -arm64 x"],
    ...["./a.sh", "scripts/a.sh list", "made-up list -o x", "made-up list --output x", "made-up list --json-output=x", "made-up --exec x"],
    ...["made-up get https://example.com", "made-up $X", "$X list", "made-up *.png", "made-up {}", "made-up -I/made-up/x", "made-up it's"],
    ...["simctl erase all", "devicectl device install app a.app", "made-up db:drop", "made-up set-url x", "made-up remote add x"],
  ]) {
    assert.equal(grant(command), undefined, command);
  }
  // A word with spaces can be a program of its own.
  assert.equal(commandGrant(["made-up", "query", "drop table /x"], () => false), undefined);
});

test("codeProgram: what runs any code has one name, and what reaches further than the project has none", () => {
  for (const [name, wanted] of [["python3", "python"], ["python3.12", "python"], ["python", "python"], ["javascript", "node"], ["npm", "npm"], ["bash", "bash"]]) {
    assert.equal(codeProgram(name!), wanted, name);
    assert.equal(commandGrant([wanted!, "a"], () => false), undefined, "never for good");
  }
  for (const name of ["docker", "osascript", "eval", "tmux", "psql", "curl", "simctl", "./python3", "/made-up/npm", "constructor"]) assert.equal(codeProgram(name), undefined, name);
});

test("isGrant: only what can be shown and compared", () => {
  assert.ok(isGrant({ plugin: "npm:x", tool: "find" }) && isGrant({ command: "a -b <any>" }) && isGrant({ folder: "/made-up/a b" }));
  for (const wrong of [undefined, "a", {}, { tool: "find" }, { plugin: "", tool: "find" }, { command: "a\nb" }, { folder: "made-up" }, { program: "python" }]) {
    assert.ok(!isGrant(wrong), JSON.stringify(wrong));
  }
  for (const command of ["", "a  b", "a; b", "a $(b)", "a /b", "a <any", "a\tb"]) assert.ok(!isCommand(command), command);
  assert.ok(!isFolder("/made-up/a\nb"));
});

test("grantText: it says what may happen", () => {
  assert.equal(grantText({ plugin: "npm:x", tool: "find" }), "call find, whatever it is called with");
  assert.equal(grantText({ command: "a <any>" }), "run a <any>");
  assert.equal(grantText({ program: "python" }), "run python with any code");
  assert.equal(grantText({ folder: `${homedir()}/made-up` }), "read everything in ~/made-up");
  assert.equal(grantText({ folder: "/made-up" }), "read everything in /made-up");
});
