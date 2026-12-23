import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentTools, refuse, splitCommands } from "../src/guard.ts";

/** A work folder that is not below the folder for temporary files, where removing is allowed. */
const WORK = "/made-up/app";

/** The task of a coder in a folder. */
const coder = (folder = WORK) => ({ role: "coder", folder }) as const;

test("tools: only those of an agent", () => {
  for (const tool of ["read", "grep", "find", "ls", "report"]) assert.equal(refuse(tool, {}, coder()), undefined, tool);
  for (const tool of ["codemode", "mcp__x__y", "powershell"]) assert.ok(refuse(tool, {}, coder()), tool);
});

test("files: only below the work folder, and not the git data", (t) => {
  for (const path of ["a.txt", "src/new/a.ts", `${WORK}/b`, "x/../y", "..file"]) assert.equal(refuse("write", { path }, coder()), undefined, path);
  for (const path of ["../a", "/etc/hosts", "~/.zshrc", "file:///etc/hosts", `${WORK}-2/a`, ".git/hooks/pre-commit", ".git", ".", "", "src/../../a"]) {
    assert.ok(refuse("edit", { path }, coder()), path);
  }
  // A link inside the folder that leads out of it.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-guard-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["work", "other"]) mkdirSync(join(dir, name));
  symlinkSync(join(dir, "other"), join(dir, "work", "link"));
  assert.ok(refuse("write", { path: "link/new.txt" }, coder(join(dir, "work"))));
  assert.equal(refuse("write", { path: "real/new.txt" }, coder(join(dir, "work"))), undefined);
});

test("commands: the usual ones run", () => {
  for (const command of [
    "npm test && git add -A && git commit -m 'fix: never git push; rm -rf /'",
    "git status; git diff | head # git push",
    "git stash push -m wip",
    "git clean -n",
    "git worktree list",
    "git reset HEAD~1",
    "rm -rf node_modules dist/*.js",
    "cd src && rm old.ts",
    "rm -rf /tmp/made-up-scratch",
    "npm run publish-docs",
    "gh pr view 3",
    "echo sudo",
    "bash scripts/build.sh",
  ]) {
    assert.equal(refuse("bash", { command }, coder()), undefined, command);
  }
});

test("commands: those that leave the task are refused", () => {
  for (const command of [
    "git push",
    "npm test && git -C . -c a=b push --force origin main",
    "X=1 command git push",
    "echo $(git push)",
    "bash -lc 'cd x; git push'",
    "git reset --hard HEAD~1",
    "git clean -fdx",
    "git branch -D old",
    "git stash drop",
    "git worktree remove --force ../x",
    "sudo rm x",
    "rm -rf ..",
    "rm -rf .",
    "rm -rf /",
    "rm -rf ~/Documents",
    "rm -rf .git",
    'rm -rf "$DIR/x"',
    "cd .. && rm -rf other",
    "cd $X && rm a",
    "rm -rf /tmp",
    "dgrs shell kill t1",
    "/usr/local/bin/hc keys t1 x",
    "npm publish --access public",
    "gh pr create --fill",
  ]) {
    assert.ok(refuse("bash", { command }, coder()), command);
  }
});

test("split: quotes, escapes and brackets", () => {
  assert.deepEqual(splitCommands(`a "b; c" 'd|e' f\\ g; (h) | i`), [["a", "b; c", "d|e", "f g"], ["h"], ["i"]]);
  assert.deepEqual(splitCommands("a \\\n b # c\nd ''"), [["a", "b"], ["d", ""]]);
  assert.deepEqual(splitCommands("a 'open"), [["a", "open"]]);
});

test("planner: writes its plan and nothing else, and has no shell", () => {
  const task = { role: "planner", folder: WORK, plan: "/made-up/state/p1/plan.md" } as const;
  assert.equal(refuse("write", { path: task.plan }, task), undefined);
  assert.equal(refuse("read", { path: "src/a.ts" }, task), undefined);
  for (const path of ["src/a.ts", "plan.md", "/made-up/state/p1/task.json"]) assert.ok(refuse("edit", { path }, task), path);
  assert.ok(refuse("bash", { command: "ls" }, task));
  assert.ok(refuse("write", { path: "a" }, { role: "planner", folder: WORK }), "without a plan file nothing can be written");
  assert.ok(!agentTools("planner").includes("bash") && agentTools("debugger").includes("bash"));
});
