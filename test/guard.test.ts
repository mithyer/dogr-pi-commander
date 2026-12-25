import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Work, agentTools, judge, splitCommands } from "../src/guard.ts";

/** A work folder that is not below the folder for temporary files, where removing is allowed. */
const WORK = "/made-up/app";

/** The task of a coder in a folder. */
const coder = (folder = WORK) => ({ role: "coder", folder }) as const;

/** Why a call is refused for good, or undefined. */
const refuse = (tool: string, input: Record<string, unknown>, work: Work) => {
  const verdict = judge(tool, input, work);
  return verdict && "refuse" in verdict ? verdict.refuse : undefined;
};

/** Says what happens to a call: `run`, `ask` or `refuse`. */
const outcome = (tool: string, input: Record<string, unknown>, work: Work = coder()) => {
  const verdict = judge(tool, input, work);
  return !verdict ? "run" : "ask" in verdict ? "ask" : "refuse";
};

test("tools: only those of an agent", () => {
  for (const tool of ["read", "grep", "find", "ls", "report"]) assert.equal(refuse(tool, {}, coder()), undefined, tool);
  for (const tool of ["codemode", "mcp__x__y", "powershell"]) assert.ok(refuse(tool, {}, coder()), tool);
});

test("files: free below the work folder, asked outside it, and never the git data", (t) => {
  for (const path of ["a.txt", "src/new/a.ts", `${WORK}/b`, "x/../y", "..file", "/tmp/made-up-note"]) {
    assert.equal(outcome("write", { path }), "run", path);
  }
  for (const path of ["../a", "/etc/hosts", "file:///etc/hosts", `${WORK}-2/a`, "src/../../a"]) assert.equal(outcome("edit", { path }), "ask", path);
  for (const path of ["~/.zshrc", "../other/.git/config", ".git/hooks/pre-commit", ".git", ".", ""]) {
    assert.equal(outcome("edit", { path }), "refuse", path);
  }
  // A link inside the folder that leads out of it.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-guard-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["work", "other"]) mkdirSync(join(dir, name));
  symlinkSync(join(dir, "other"), join(dir, "work", "link"));
  // The folders of this test lie below the one for temporary files, which is free; the link is judged by where it leads.
  assert.equal(outcome("write", { path: "link/new.txt" }, coder(join(dir, "work"))), "run");
  symlinkSync("/etc", join(dir, "work", "system"));
  assert.equal(outcome("write", { path: "system/new.txt" }, coder(join(dir, "work"))), "ask");
  assert.equal(outcome("write", { path: "real/new.txt" }, coder(join(dir, "work"))), "run");
});

test("commands: the usual ones run", () => {
  for (const command of [
    "npm test && git add -A && git commit -m 'fix: never git push; rm -rf /'",
    "git status; git diff | head # git push",
    "git stash push -m wip",
    "git clean -n",
    "git worktree list",
    "git reset -- a.txt",
    "rm -rf node_modules dist/*.js",
    "cd src && rm old.ts",
    "rm -rf /tmp/made-up-scratch",
    "npm run publish-docs",
    "gh pr view 3",
    "gh -R made-up/app pr view 3",
    "gh api repos/made-up/app",
    "gh run view 3",
    "echo sudo",
    "git restore --staged a.txt",
    "git config user.name",
    "git config --global --get user.email",
    "git config core.hooksPath tools/hooks",
    "curl -s http://localhost:3000/health",
    "curl --version",
    "grep -rn '/api/users' src",
    "cat /tmp/made-up-scratch/log 2>/dev/null",
    "cd /tmp/made-up-scratch && git init && git commit -m x",
    "git stash list",
    "timeout 60 npm test",
    "env CI=1 npm test",
    "if true; then npm test; fi",
    "npm test 2>&1 | tail -5",
    "npm test > /dev/null",
    "npm test -- publish",
    "find . -name x | xargs grep y",
    "rm -rf /tmp/made-up-scratch/*",
    "bash scripts/build.sh",
  ]) {
    assert.equal(outcome("bash", { command }), "run", command);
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
    // Keywords and programs that start another one.
    "if true; then git push; fi",
    "for d in a; do git push; done",
    "! git push",
    "timeout 60 git push",
    "env -i git push",
    "/usr/bin/env git push",
    "command -p git push",
    "nice -n 5 git push",
    "xargs git push",
    "xargs rm -rf",
    "eval 'git push'",
    // Other ways to hand a text to a shell, to write inside quotes, and to redirect.
    "bash -cl 'git push'",
    "bash -c -l 'git push'",
    'echo "$(git push)"',
    'echo "`git push`"',
    "git push>/dev/null",
    "git push 2>&1",
    "diff <(git push) a",
    "rm>/dev/null -rf ..",
    "pushd .. && rm -rf sibling",
    "cd .. && bash -c 'rm -rf sibling'",
    "if cd ..; then rm -rf sibling; fi",
    // Git and the services behind it.
    "git -c alias.p=push p",
    "git --config-env alias.p=X p",
    "git config alias.p push",
    "git config --global user.name x",
    "git config --system core.editor x",
    "git send-pack origin main",
    "git -c clean.requireForce=false clean -d",
    "git stash -q drop",
    "git stash pop",
    "git restore .",
    "git restore --staged --worktree a.txt",
    "git checkout -- .",
    "git checkout .",
    "git checkout -f main",
    "git checkout -B main HEAD~1",
    "git switch --discard-changes main",
    "git switch -C main HEAD~1",
    "git -C ../other commit -m x",
    "git --git-dir=../other/.git add .",
    "git --work-tree ../other checkout main",
    "cd .. && git commit -am x",
    "gh -R owner/repo pr create",
    "gh api -X DELETE repos/o/r",
    "gh api repos/o/r/issues -f title=x",
    "gh repo archive",
    "gh workflow run build",
    "npm --prefix x publish",
    "yarn npm publish",
    "npm unpublish made-up",
    "cargo yank --version 1.0.0",
    "rm -rf /tmp/*",
    "rm -rf /tmp/dogr-*",
  ]) {
    assert.ok(refuse("bash", { command }, coder()), command);
  }
});

test("rtk: the command behind it counts, however it is started", () => {
  for (const command of [
    ...["rtk git push", "rtk -v git push origin main", "rtk run git push", "rtk proxy git push", "rtk proxy dgrs shell ls"],
    ...["rtk err git push", "rtk err 'git push'", "rtk test bash -c 'git push'", "rtk summary \"npm test && git push\"", "npm test && rtk git push"],
  ]) {
    assert.equal(outcome("bash", { command }), "refuse", command);
  }
  for (const command of ["rtk git status", "rtk ls", "rtk grep 'git push' src", "rtk err npm test", "rtk proxy git log"]) {
    assert.equal(outcome("bash", { command }), "run", command);
  }
});

test("git: what reads and the usual work of a coder run", () => {
  for (const command of [
    "git --version",
    "git log --oneline -5",
    "git reset",
    "git reset -q HEAD",
    "git reset HEAD -- a.txt",
    "git add -A && git commit -m 'feat: made up'",
    "git commit --allow-empty -m x",
    "git mv a.ts b.ts",
    "git rm old.ts",
    "git revert HEAD",
    "git apply change.patch",
    "git stash",
    "git stash -u",
    "git stash apply",
    "git stash show -p",
    "git branch",
    "git branch -a -vv",
    "git branch --contains abc1234",
    "git branch feat/x",
    "git tag",
    "git tag -l 'v*'",
    "git remote -v",
    "git reflog",
    "git reflog show HEAD",
    "git symbolic-ref --short HEAD",
    "git archive HEAD",
    "git submodule status",
    // A repository of the agent's own for a try.
    "cd /tmp/made-up-scratch && git init && git commit -m x && git rebase HEAD && git switch -c other",
  ]) {
    assert.equal(outcome("bash", { command }), "run", command);
  }
});

test("git: history, branches and whatever is not usual are allowed first", () => {
  for (const command of [
    "git commit --amend -m x",
    "git commit --amen --no-edit",
    "git rebase main",
    "git reset HEAD~1",
    "git reset --soft HEAD~3",
    "git reset --merge HEAD",
    "git reset HEAD~1 --",
    "git switch main",
    "git switch -c feat/x",
    "git checkout main",
    "git checkout -b feat/x",
    "git merge other",
    "git merge --abort",
    "git cherry-pick abc1234",
    "git bisect start",
    "git branch -d old",
    "git branch -dr origin/old",
    "git branch -m old new",
    "git branch -uorigin/main",
    "git stash branch other",
    "git tag v1",
    "git remote add made-up https://example.com/x.git",
    "git remote show origin",
    "git gc",
    "git submodule foreach 'echo x'",
    // A name that nobody thought of, for example an alias of the user.
    "git co main",
    "cd /tmp/made-up-scratch && git --git-dir=/made-up/app/.git rebase main",
  ]) {
    assert.equal(outcome("bash", { command }), "ask", command);
  }
});

test("git: what destroys commits or leaves the computer is refused", () => {
  for (const command of [
    "git update-ref -d refs/heads/main",
    "git update-ref refs/heads/main abc1234",
    "git reflog expire --expire=now --all",
    "git reflog delete HEAD@{1}",
    "git filter-branch -f HEAD",
    "git filter-repo --path a",
    "git replace abc1234 def5678",
    "git prune",
    "git gc --prune=now",
    "git tag -d v1",
    "git tag -f v1",
    "git symbolic-ref HEAD refs/heads/other",
    "git branch -C a b",
    "git subtree push --prefix=a origin main",
    "git lfs push origin main",
    "cd /tmp/made-up-scratch && git update-ref -d refs/heads/main",
  ]) {
    assert.equal(outcome("bash", { command }), "refuse", command);
  }
});

test("git: a debugger looks and does not commit", () => {
  const task = { role: "debugger", folder: WORK } as const;
  const shell = (command: string) => outcome("bash", { command }, task);
  for (const command of ["git log -3", "git diff HEAD~1", "git show abc1234", "git status", "git stash list", "git config user.name"]) {
    assert.equal(shell(command), "run", command);
  }
  assert.equal(shell("cd /tmp/made-up-scratch && git init && git commit -m x"), "run");
  for (const command of ["git commit -m x", "git merge other", "git rebase main", "git cherry-pick abc1234", "git revert HEAD", "git pull"]) {
    assert.equal(shell(command), "refuse", command);
  }
  for (const command of ["git add .", "git stash", "git checkout main", "git reset HEAD~1", "git branch new", "git config a.b c"]) {
    assert.equal(shell(command), "ask", command);
  }
});

test("split: quotes, escapes and brackets", () => {
  assert.deepEqual(splitCommands(`a "b; c" 'd|e' f\\ g; (h) | i`), [["a", "b; c", "d|e", "f g"], ["h"], ["i"]]);
  assert.deepEqual(splitCommands("a \\\n b # c\nd ''"), [["a", "b"], ["d", ""]]);
  assert.deepEqual(splitCommands("a 'open"), [["a", "open"]]);
});

test("planner: writes its plan and nothing else, and has no shell", () => {
  const task = { role: "planner", folder: WORK, plan: "/made-up/state/p1/plan.md" } as const;
  assert.equal(outcome("write", { path: task.plan }, task), "run");
  assert.equal(outcome("read", { path: "src/a.ts" }, task), "run");
  for (const path of ["src/a.ts", "plan.md", "/made-up/state/p1/task.json"]) assert.ok(refuse("edit", { path }, task), path);
  assert.ok(refuse("bash", { command: "ls" }, task));
  assert.ok(refuse("write", { path: "a" }, { role: "planner", folder: WORK }), "without a plan file nothing can be written");
  assert.ok(!agentTools("planner").includes("bash") && agentTools("debugger").includes("bash"));
});

test("git data: neither another spelling nor a link reaches it, in a folder that exists", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-guard-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["work/.git/hooks", "work/sub", "other"]) mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, "work", "a.txt"), "made up");
  const task = coder(join(dir, "work"));
  // On a file system that ignores case these are the same file as the one in `.git`.
  for (const path of [".GIT/hooks/pre-commit", ".Git/config", "sub/.git/config"]) assert.ok(refuse("write", { path }, task), path);
  assert.ok(refuse("bash", { command: "rm -rf .GIT" }, task));
  // A link to something that is not there yet: writing follows it out of the folder.
  symlinkSync("/etc/made-up-new.txt", join(dir, "work", "dangling"));
  assert.equal(outcome("write", { path: "dangling" }, task), "ask");
  // A file that exists is a change of the work when it is given to checkout.
  assert.ok(refuse("bash", { command: "git checkout a.txt" }, task));
  assert.ok(refuse("bash", { command: "git checkout HEAD a.txt" }, task));
});

test("removal: nothing that holds the work folder, also below the folder for temporary files", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-guard-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "outer", "work"), { recursive: true });
  const task = coder(join(dir, "outer", "work"));
  for (const command of ["rm -rf ..", "rm -rf ../../outer", `rm -rf ${dir}`]) assert.ok(refuse("bash", { command }, task), command);
});

test("asked: outside the folder and over the network somebody has to allow it", () => {
  for (const command of [
    "echo x > ../notes.txt",
    "cp a.txt /etc/made-up",
    "sed -i '' s/a/b/ ~/made-up.txt",
    "cat ../other/a.txt",
    "cat $HOME/made-up.txt",
    "tool --out=/etc/made-up",
    "cd .. && ls",
    "git -C ../other log -1",
    "echo x >> ~/.zshrc.d/made-up",
    "curl https://example.com/a",
    "curl http://localhost.example.com/",
    "curl http://localhost:80@example.com/",
    "curl example.com",
    "timeout 5 wget http://example.com",
    "ssh made-up-host ls",
    "scp a made-up-host:b",
    "rsync -a src/ made-up-host:dst",
    "git fetch origin",
    "git pull --rebase",
    "bash -c 'curl https://example.com'",
    "brew install made-up",
    "npm install -g made-up",
  ]) {
    assert.equal(outcome("bash", { command }), "ask", command);
  }
  for (const tool of ["read", "grep", "find", "ls"]) assert.equal(outcome(tool, { path: "../other" }), "ask", tool);
  // A refusal wins over a question in the same command.
  assert.equal(outcome("bash", { command: "curl https://example.com; git push" }), "refuse");
});

test("protected: keys and the files of the commander, which nobody can allow", () => {
  const task = { ...coder(), state: "/made-up/state", pi: "/made-up/pi" };
  for (const path of ["~/.ssh/id_made_up", "~/.aws/credentials", "~/.pi/agent/auth.json", "/made-up/state/x/c1/orders.jsonl"]) {
    assert.equal(outcome("read", { path }, task), "refuse", path);
  }
  for (const command of [
    "cat ~/.ssh/id_made_up",
    "cd ~/.ssh && cat id_made_up",
    "cd ~ && cat .ssh/id_made_up",
    "cp ~/.netrc a",
    `echo '{}' >> /made-up/state/x/c1/orders.jsonl`,
    "echo x > ~/.zshrc",
  ]) {
    // The state folder of this test does not exist, so a command finds it only where a folder at the top does.
    const expected = command.includes("/made-up/state") ? "run" : "refuse";
    assert.equal(outcome("bash", { command }, task), expected, command);
  }
  assert.equal(outcome("write", { path: "~/.config/dogr-pi-commander/settings.json" }, task), "refuse");
  assert.equal(outcome("read", { path: "/made-up/pi/auth.json" }, task), "refuse");
  assert.equal(outcome("write", { path: "/made-up/pi/extensions/made-up.ts" }, task), "refuse");
  assert.equal(outcome("write", { path: "~/.pi/agent/extensions/made-up.ts" }, task), "refuse");
  // The plan of a planner lies with the files of the commander: it is read, not changed.
  assert.equal(outcome("read", { path: "/made-up/state/x/p1/plan.md" }, task), "run");
  assert.equal(outcome("write", { path: "/made-up/state/x/p1/plan.md" }, task), "refuse");
});

test("read only: a debugger writes in its folder, unless it judges another one's changes or nobody could see its own", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-guard-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "a.ts"), "made up");
  const task = { role: "debugger", folder: dir } as const;
  assert.equal(outcome("edit", { path: "a.ts" }, task), "run");
  assert.equal(outcome("write", { path: "check.test.ts" }, task), "run");
  const judging = { ...task, readOnly: true };
  assert.equal(outcome("edit", { path: "a.ts" }, judging), "refuse");
  assert.equal(outcome("write", { path: "check.test.ts" }, judging), "refuse");
  assert.equal(outcome("bash", { command: "npm test" }, judging), "run");
  assert.deepEqual(agentTools("debugger", true), ["read", "bash", "grep", "find", "ls", "report"]);
});

test("keys: however they are written, and nobody can allow what decides later runs", () => {
  const task = coder();
  const shell = (command: string) => outcome("bash", { command }, task);
  for (const command of ["cat ${HOME}/.aws/credentials", "security find-generic-password -s made-up -w", "crontab /tmp/made-up"]) {
    assert.equal(shell(command), "refuse", command);
  }
  for (const command of ["cp a ~/.zshrc", "echo x | tee -a ~/.zshrc", "cp made-up ~/Library/LaunchAgents/made-up.plist", "sed -i '' s/a/b/ ~/.zshrc", "mv ~/.profile x"]) {
    assert.equal(shell(command), "refuse", command);
  }
  // Copying one of them away only reads it, and listing jobs or services changes nothing.
  for (const command of ["cp ~/.zshrc made-up", "launchctl load /tmp/made-up.plist", "security add-generic-password -s made-up"]) {
    assert.equal(shell(command), "ask", command);
  }
  for (const command of ["crontab -l", "launchctl list", "security find-identity -v"]) assert.equal(shell(command), "run", command);
});
