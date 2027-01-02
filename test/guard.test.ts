import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { type Work, agentTools, besideReading, judge, judgeRead, judgeText, overlap, ownPlaces, splitCommands } from "../src/guard.ts";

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

test("overlap: a folder and what lies in it, not two folders beside each other", () => {
  for (const [one, other] of [[WORK, WORK], [WORK, `${WORK}/libs/sub`], [`${WORK}/libs/sub`, WORK]] as const) assert.equal(overlap(one, other), true);
  for (const [one, other] of [[`${WORK}/a`, `${WORK}/b`], [WORK, `${WORK}-2`]] as const) assert.equal(overlap(one, other), false);
});

test("around: an agent in a submodule reads the project around it unasked, and that is all", () => {
  const work = { ...coder(`${WORK}/sub`), around: WORK };
  const decided = (tool: string, input: Record<string, unknown>) => {
    const verdict = besideReading(work, (each) => judge(tool, input, each));
    return !verdict ? "run" : "ask" in verdict ? "ask" : "refuse";
  };
  const shell = (command: string) => decided("bash", { command });
  assert.equal(decided("read", { path: "../docs/a.md" }), "run");
  assert.equal(decided("grep", { pattern: "x", path: ".." }), "run");
  assert.equal(decided("write", { path: "a.txt" }), "run", "its own folder is as free as ever");
  for (const command of ["cat ../package.json", "cd .. && git log -3", "grep -rn made-up ../src | head -5", "npm test"]) assert.equal(shell(command), "run", command);
  assert.equal(decided("write", { path: "../a.txt" }), "ask");
  assert.equal(decided("read", { path: "../../other/a.txt" }), "ask");
  for (const command of ["cd .. && npm test", "echo x > ../a.txt", "cat ../../other/a.txt", "cat ../a.txt && touch b.txt"]) assert.equal(shell(command), "ask", command);
  assert.equal(shell("cd .. && git push"), "refuse");
  assert.equal(outcome("read", { path: "../docs/a.md" }, coder(`${WORK}/sub`)), "ask", "without a project around it nothing changes");
});

test("installed: programs are read unasked, settings and changes are not, and a folder that was allowed is named", () => {
  const look = (tool: string, input: Record<string, unknown>, opened?: string[]) => besideReading(coder(), (each) => judge(tool, input, each), opened);
  const shell = (command: string, opened?: string[]) => look("bash", { command }, opened);
  for (const path of ["/usr/lib/a", "/opt/homebrew/lib/node_modules/a/b.js", "~/.pi/agent/npm/node_modules/a/index.ts", "~/Library/Developer/CoreSimulator/Devices/a"]) {
    assert.equal(look("read", { path }), undefined, path);
    assert.ok(look("write", { path }), `writing ${path}`);
  }
  for (const command of ["ls /usr/share | head", "grep -rn a /opt/homebrew/lib/node_modules/a"]) assert.equal(shell(command), undefined, command);
  for (const path of ["/opt/homebrew/etc/a", "~/.pi/agent/sessions/a", "/usr/local/var/a"]) assert.ok(look("read", { path }), path);
  assert.ok("refuse" in look("read", { path: "~/.pi/agent/auth.json" })!);
  assert.ok("refuse" in look("read", { path: "~/.ssh/id_made_up" })!);
  // `/etc` is a link on macOS. What was allowed holds for each of its names.
  const { reads } = look("read", { path: "/etc/hosts" }) as { reads: string[] };
  assert.deepEqual(reads, [realpathSync("/etc")]);
  assert.deepEqual((shell("cat /etc/hosts | head -3") as { reads: string[] }).reads, reads);
  for (const command of ["ls /etc", "cat /etc/shells"]) assert.equal(shell(command, reads), undefined, command);
  // What the plugin pi-rtk-optimizer puts in front of every command, and the same variable with another file.
  const counted = (file: string) => `export RTK_DB_PATH='${file}'; rtk ls /usr/share`;
  assert.equal(shell(counted(join(tmpdir(), "pi-rtk-optimizer/history.db"))), undefined);
  for (const file of [join(tmpdir(), "other.db"), `${homedir()}/pi-rtk-optimizer/history.db`]) assert.ok(shell(counted(file)), file);
  // Whatever does something else as well is no reading.
  for (const command of ["cat /etc/hosts && npm test", "cp a.txt /etc/hosts", "curl https://example.com"]) {
    const verdict = shell(command, command.startsWith("cat") ? [] : reads);
    assert.ok(verdict && !("reads" in verdict), command);
  }
  assert.ok(!("reads" in look("read", { path: homedir() })!), "the whole home folder is never opened");
});

test("unreadable: a call without the text that is judged is refused, whoever makes it", () => {
  const plan = "/made-up/plan.md";
  for (const work of [coder(), { role: "debugger", folder: WORK }, { role: "planner", folder: WORK, plan }] as Work[]) {
    for (const input of [{}, { cmd: "git push" }, { command: undefined }, { command: null }, { command: ["git", "push"] }]) {
      assert.match(refuse("bash", input, work) ?? "", /`command`/, `${work.role} ${JSON.stringify(input)}`);
    }
    for (const tool of ["read", "edit", "write"]) {
      for (const input of [{}, { file: "~/.ssh/id_made_up" }, { path: null }, { path: ["a.txt"] }]) {
        assert.match(refuse(tool, input, work) ?? "", /`path`/, `${work.role} ${tool} ${JSON.stringify(input)}`);
      }
    }
  }
  assert.equal(outcome("bash", { command: "" }), "run", "an empty command is a text and does nothing");
  assert.equal(outcome("ls", {}), "run", "without a path these look at the work folder");
});

test("tools: only those of an agent", () => {
  for (const tool of ["grep", "find", "ls", "report"]) assert.equal(refuse(tool, {}, coder()), undefined, tool);
  assert.equal(refuse("read", { path: "a.txt" }, coder()), undefined);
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
    "git clean -fdx",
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
    ...["rtk err git push", "rtk err 'git push'", "rtk test bash -c 'git push'", "rtk summary \"npm test && git push\""],
    "npm test && rtk git push",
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
    // The command in each submodule is judged like one of its own.
    "git submodule foreach 'git rebase main'",
    "git submodule update",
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
    "git symbolic-ref HEAD refs/heads/other",
    "git subtree push --prefix=a origin main",
    "git lfs push origin main",
    "cd /tmp/made-up-scratch && git update-ref -d refs/heads/main",
  ]) {
    assert.equal(outcome("bash", { command }), "refuse", command);
  }
});

/** The folders of which something has to be kept before a command runs, or why it is refused. */
const losing = (command: string, work: Work = coder()) => {
  const verdict = judge("bash", { command }, work);
  return verdict && ("ask" in verdict ? verdict.loses : verdict.refuse);
};

test("thrown away: what can be kept before is asked about, and the folder is named", () => {
  for (const command of [
    ...["git reset --hard HEAD~1", "git reset --merge HEAD", "git clean -fd", "git restore .", "git restore --staged --worktree a.txt"],
    ...["git checkout -- .", "git checkout .", "git checkout --ours -- a.txt", "git checkout -f main", "git checkout -B main HEAD~1"],
    ...["git switch --discard-changes main", "git switch -C main HEAD~1", "git read-tree -u --reset HEAD", "git checkout-index -f -a"],
    ...["git stash drop", "git stash -q drop", "git stash pop", "git stash clear"],
    ...["git branch -D old", "git branch -C a b", "git branch -f main HEAD~1", "git tag -d v1", "git tag -f v1"],
    ...["rtk git restore a.txt", "echo a.txt | xargs git checkout --", "git -c color.ui=never restore a.txt", "bash -c 'git restore a.txt'"],
  ]) {
    assert.deepEqual(losing(command), [WORK], command);
    assert.deepEqual(losing(command, { role: "debugger", folder: WORK }), [WORK], command);
    assert.equal(outcome("bash", { command }, { role: "planner", folder: WORK, plan: "/made-up/plan.md" }), "refuse", command);
  }
  // Behind the brackets the shell is back in the folder before, so both are kept.
  for (const command of ["cd sub && git reset --hard", "(cd sub; ls); git reset --hard", "git -C sub reset --hard", "bash -c 'cd sub; git reset --hard'"]) {
    assert.deepEqual([...(losing(command) ?? [])].sort(), [WORK, `${WORK}/sub`], command);
  }
  assert.ok(losing("cd /tmp/made-up-scratch && git reset --hard")!.length, "a worktree of the project can lie there");
  const both = judge("bash", { command: "curl https://example.com; git restore a.txt" }, coder());
  assert.match((both as { ask: string }).ask, /throws changes away/, "what would be lost is said first");
  assert.equal(outcome("bash", { command: "GIT_INDEX_FILE=/tmp/made-up-index git read-tree HEAD" }), "ask", "an index of its own loses nothing");
  for (const command of ["git read-tree HEAD", "git checkout-index -a --prefix=/tmp/made-up/", "git restore --staged a.txt", "git clean -nd", "git stash", "git switch main", "git branch -d old", "git rebase main"]) {
    assert.equal(losing(command), undefined, command);
  }
});

test("thrown away: what cannot be kept before is refused", () => {
  for (const command of [
    // Nobody knows where it is.
    ...["cd $X && git restore a.txt", "cd $X && bash -c 'git restore a.txt'", "git -C ../other reset --hard", "git --git-dir=.git checkout -- a.txt"],
    ...["GIT_DIR=sub/.git git reset --hard", "export GIT_WORK_TREE=sub; git restore ."],
    // Files that git ignores, repositories inside of this one, and submodules.
    ...["git clean -fdx", "git clean -fdX", "git clean -ffd", "git clean -f -d --force", "git clean -fd -e $X", "git -c core.excludesFile=/dev/null clean -fd"],
    ...["git reset --hard --recurse-submodules", "git -c submodule.recurse=true restore .", "git submodule foreach 'git reset --hard'"],
    "git reset --hard && git push",
  ]) {
    assert.equal(typeof losing(command), "string", command);
  }
});

test("short forms: git takes an option that is not written out", () => {
  for (const command of [
    ...["git reset --har", "git restore --staged --work a.txt", "git switch --disc main", "git checkout --forc main", "git tag --del v1"],
    ...["git branch --forc main HEAD~1", "git reset --hard=x"],
  ]) {
    assert.deepEqual(losing(command), [WORK], command);
  }
  for (const command of ["git branch --del old", "git branch --mo new", "git branch --set-up=origin/main"]) assert.equal(outcome("bash", { command }), "ask", command);
  for (const command of ["git branch --merged", "git branch --contains abc1234", "git branch --column"]) assert.equal(outcome("bash", { command }), "run", command);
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

test("split: lists in braces that multiply are written out up to a limit, and above it the command is refused", () => {
  const count = (text: string) => splitCommands(text).flat().length;
  // Below the limit everything is as the shell does it.
  assert.deepEqual(splitCommands("echo x{a,b}{1..2}y"), [["echo", "xa1y", "xa2y", "xb1y", "xb2y"]]);
  assert.equal(count("echo {a..z}{a..z}"), 677);
  assert.equal(count(`echo {${Array.from({ length: 3_000 }, (_, i) => i).join(",")}}`), 3_001, "one list alone does not multiply");
  assert.equal(count(`echo ${"{a,b,c} ".repeat(1_000)}`), 3_001);
  assert.equal(outcome("bash", { command: "echo {a..z}{a..z}" }), "run");
  assert.equal(outcome("bash", { command: "cat {a..z}{a..z} ~/.ssh/id_made_up" }), "refuse");
  const many = [
    ...["{a..z}{a..z}{a..z}", "{a,b,c}".repeat(7), "{a,b}".repeat(2_000), "{a..z}".repeat(6), `~/.s{r..t}h/${"{a..z}".repeat(3)}`],
    // Each of them is below the limit, but not all together.
    "{a..z}{a..z} ".repeat(50),
  ];
  for (const words of many) {
    const what = words.slice(0, 40);
    assert.ok(count(`echo ${words}`) <= 1_100, what);
    for (const role of ["coder", "debugger", "planner"] as const) {
      for (const command of [`echo ${words}`, `cat < ${words}`, `git status; echo $(ls ${words})`, `sh -c 'cat ${words}'`, `for i in ${words}; do cat $i; done`]) {
        assert.match(refuse("bash", { command }, { role, folder: WORK }) ?? "", /braces/, `${role} ${command.slice(0, 60)}`);
      }
    }
  }
  // In quotes they are text.
  assert.equal(outcome("bash", { command: "echo '{a..z}{a..z}{a..z}'" }), "run");
});

test("planner: writes its plan; any other file of the project has to be allowed", () => {
  const task = { role: "planner", folder: WORK, plan: "/made-up/state/p1/plan.md" } as const;
  assert.equal(outcome("write", { path: task.plan }, task), "run");
  assert.equal(outcome("read", { path: "src/a.ts" }, task), "run");
  assert.deepEqual(Object.keys(judge("edit", { path: "src/a.ts" }, task) ?? {}), ["ask", "writes"]);
  assert.equal(outcome("write", { path: "/tmp/made-up-note" }, task), "run");
  // A plan at another place is a mistake, and the git data is for nobody.
  assert.match(refuse("write", { path: "plan.md" }, task) ?? "", /belongs into \/made-up\/state\/p1\/plan\.md/);
  assert.ok(refuse("edit", { path: ".git/config" }, task));
  assert.ok(refuse("edit", { path: "/made-up/state/p1/task.json" }, { ...task, state: "/made-up/state" }));
  assert.ok(refuse("write", { path: "a" }, { role: "planner", folder: WORK }), "without a plan file nothing can be written");
});

/** What a planner may run by itself, what somebody has to allow, apart when it may change files, and what is refused. */
const STATE = join(homedir(), ".made-up-state");
const LOOKS: Record<"run" | "ask" | "change" | "refuse", string[]> = {
  run: [
    ...["git log --oneline -5", "git diff main...HEAD --stat", "git show HEAD:src/a.ts | head -50", "git branch -a"],
    ...["git merge-tree main other", "git grep -n 'a > b' other -- src", "git -c color.ui=never log -1", "git --no-pager log -1"],
    ...["GIT_PAGER=cat git log -1", "git stash list"],
    "B=$(git merge-base main HEAD); git diff $B --stat",
    'echo "changed: $(git diff --name-only "$(git merge-base main HEAD)" | wc -l)"',
    'for f in a.ts b.ts; do echo "== $f"; git show "other:$f" 2>/dev/null | wc -l; done',
    'n(){ git grep -c "$1" other -- src | wc -l; }; n foo; n bar',
    "git log --format='%h|%s' | while IFS='|' read -r h s; do echo ${h%%|*} $s; done",
    ...["ls -la src; cat a.txt 2>/dev/null", "grep -rn x src 2>&1 | head", "wc -l < a.txt", "echo $((1 + 2))", "[ -f a.txt ] && cat a.txt"],
    ...["sed -n '1,20p' src/a.ts", "sed -E 's/(a|w)+/e/g; /^$/d' a.txt", "sed -n -e '/from/,/to/p' a.txt"],
    // Line numbers that the shell puts in.
    ...['sed -n "$((n-5)),$((n + 9))p" a.txt', 'sed -n "$n,${m}p" a.txt', 'sed -n "${n},+9p" a.txt', "sed -n '$p' a.txt"],
    ...["awk -F: '$2 > 3 {print $1}' a.txt", `awk '{print $1 " -> " $2}' a.txt`, "sort -u a.txt | uniq -c | sort -rn"],
    ...["find . -name '*.ts' | xargs grep -l x", "find . -name x -exec grep -l y {} +", "xargs -n 1 git show < list", "timeout 5 git log"],
    ...["wc -l src/{a,b}.ts", "git show other:src/{SendCmd,ReceiveCmd}.java", "for i in {1..3}; do echo $i; done", "echo '{a,b}'"],
    // Programs of Apple that only show something here.
    ...["xcrun devicectl list devices --timeout 5", "devicectl list devices --json-output - | jq .", "xcrun --sdk macosx --show-sdk-path"],
    ...["security cms -D -i a.mobileprovision", "plutil -p a.plist", "plutil -extract a.b raw a.plist", "plutil -extract a xml1 -o - a.plist"],
    "for f in *.mobileprovision; do n=$(security cms -D -i \"$f\" 2>/dev/null | plutil -extract Name raw - ); echo \"$n\"; done",
    ...["rtk git log -3", "rtk grep x src", "bash -c 'git log | head'", "set -euo pipefail; git status", "command -v node"],
    // Temporary files have nothing to do with the project.
    ...["cat /tmp/made-up-note", "git log > /tmp/made-up-note", "cat a.txt | tee /tmp/made-up-note", "mkdir -p /tmp/made-up-scratch"],
    ...["cp a.txt /tmp/made-up-note", "rm -rf /tmp/made-up-scratch", "cd /tmp && touch made-up-note && echo x > made-up-note"],
  ],
  ask: ["cat ../other/a.txt", "cd .. && ls other"],
  change: [
    ...["xcrun devicectl list devices -j a.json", "devicectl list devices --log-output=a.log", "devicectl device install app a.app"],
    ...["security cms -D -i a -o b", "security cms -S -N x -i a", "plutil -extract a xml1 a.plist", "plutil -extract a raw -o b a.plist"],
    ...["plutil -replace a -string b a.plist", "plutil -convert xml1 a.plist", "xcrun simctl list", "xcrun xcodebuild test"],
    ...["npm test", "node a.js", "python3 -c 'print(1)'", "make", "bash scripts/a.sh", "./a.sh", "$X a", "made-up-program"],
    ...[`awk '{print > "b"}' a.txt`, `awk '{print | "sh"}' a.txt`, `awk 'BEGIN{system("touch b")}'`, "awk -f a.awk b"],
    `awk '/"/{print > "b"}' a.txt`,
    ...["sed -n 'w b' a.txt", "sed 's/a/b/w c' a.txt", "sed 's/a/touch b/e' a.txt", "sed -f a.sed b"],
    ...['sed -n "$((n))w b" a.txt', "sed '$w,b' a.txt", "sed '$e,b' a.txt", 'sed "$s" a.txt', 'sed "1,${m}w b" a.txt'],
    ...["sort -o a.txt a.txt", "rg --pre ./a.sh x", "uniq a.txt b.txt", "find . -exec ./a.sh {} ';'", "xargs ./a.sh"],
    ...["git -c core.fsmonitor=./a.sh status", "GIT_EXTERNAL_DIFF=./a.sh git diff", "PATH=.:$PATH ls", "export PATH=."],
    ...["git grep -O./a.sh x", "git fetch", "git gc", "curl https://example.com"],
    ...["echo x > a.txt", "git log >> a.txt", "cat a | tee b", "rm a.txt", "mkdir x", "mv a b", "cp /tmp/made-up-note a.txt"],
    // What is moved is gone from the project, and an option can name another place.
    ...["mv a.txt /tmp/made-up-note", "cp -t . /tmp/made-up-note", "cp --target-directory=. /tmp/made-up-note", "echo x > $F"],
    // Without the folder `cd` fails, and what follows `;` happens in the project.
    ...["cd /tmp/made-up-missing; touch a", "cd /tmp/made-up-missing; echo x > a", "cd /tmp/made-up-missing; git add ."],
    ...["git add .", "git commit -m x", "git checkout main", "git switch main", "git reset", "git stash", "git branch new", "git pull"],
    ...["git diff --output=a.txt", "git archive -o a.zip HEAD", "git config a.b c"],
    ...["sed -i '' s/a/b/ a.txt", "sed -Ei s/a/b/ a.txt", "find . -name x -delete", "find . -exec rm {} +"],
    "find . -exec ls {} ';' -exec rm {} ';'",
    ...["n(){ rm a.txt; }; n", "function n { rm a.txt; }; n", "echo $(touch a)", 'echo "$(touch a)"', "x=$(rm a.txt)"],
    ...["xargs -n 1 touch", "env touch a", "rtk rm a.txt", "bash -c 'touch a'", "eval 'touch a'", "if true; then touch a; fi"],
    ...["npm install", "npm ci", "brew install x", "pip install x"],
    // A change is what the one who decides has to hear of, also when something else stands before it.
    "cat ../other/a.txt; touch a",
  ],
  refuse: [
    ...["xcrun git push", "arch -arm64 git push", "script -q /dev/null git push", "find . -exec xcrun git push ';'"],
    ...["git push", "git worktree add ../x", "git reset --hard", "git clean -fd", "npm publish", "gh pr create", "xargs rm", "rm -rf ."],
    ...["cat ~/.ssh/id_rsa", "cat ~/{.ssh/id_rsa,a.txt}", "{git,push}", "sudo ls", "dgrs shell ls", "touch a; git push"],
    ...[`echo x > ${STATE}/p1/plan.md`, "rm /tmp/*"],
  ],
};

test("planner's shell: what only reads runs, a change is told apart, and what is no part of any task is refused", () => {
  const task = { role: "planner", folder: WORK, plan: join(STATE, "p1/plan.md"), state: STATE } as const;
  for (const [wanted, commands] of Object.entries(LOOKS)) {
    for (const command of commands) {
      const verdict = judge("bash", { command }, task);
      const got = !verdict ? "run" : "refuse" in verdict ? "refuse" : verdict.writes ? "change" : "ask";
      assert.equal(got, wanted, command);
    }
  }
  // The commander is judged like a planner without a plan, and changes nothing at all.
  const commander = { role: "planner", folder: WORK } as const;
  for (const command of ["touch a", "echo x > /tmp/made-up-note", "git add ."]) {
    assert.equal(outcome("bash", { command }, commander), "refuse", command);
  }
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
  for (const command of ["git checkout a.txt", "git checkout HEAD a.txt"]) assert.deepEqual(losing(command, task), [task.folder], command);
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

test("protected: the open question for the phone and the answers from it, for every role", () => {
  const place = join(STATE, "0123456789abcdef");
  const plan = join(STATE, "0123456789abcdef/p1/plan.md");
  for (const task of [{ ...coder(), state: STATE }, { role: "debugger", folder: WORK, state: STATE }, { role: "planner", folder: WORK, plan, state: STATE }] as Work[]) {
    for (const path of ["ask.json", "ask.json.new", "replies", "replies/made-up.json"].map((name) => join(place, name))) {
      for (const tool of ["read", "write", "edit", "grep", "find", "ls"]) assert.equal(outcome(tool, { path }, task), "refuse", `${task.role} ${tool} ${path}`);
      for (const command of [`cat ${path}`, `echo '{}' > ${path}`, `cp a.txt ${path}`, `mv ${path} a.txt`, `rm ${path}`, `cd ${place} && cat ask.json`]) {
        assert.equal(outcome("bash", { command }, task), "refuse", `${task.role} ${command}`);
      }
    }
  }
});

/** Places of logins, histories and browsers that are refused beside those of the tests above. */
const PLACES = [
  ...[".git-credentials", ".config/git/credentials", ".config/gcloud/application_default_credentials.json", ".azure/msal_token_cache.json"],
  ...[".cargo/credentials", ".cargo/credentials.toml", ".pypirc", ".config/op/config", ".config/rclone/rclone.conf", ".password-store/a.gpg"],
  ...[".codex/auth.json", ".claude/.credentials.json", ".zsh_history", ".bash_history", "Library/Cookies/Cookies.binarycookies"],
  ...["Library/Safari/History.db", "Library/Containers/com.apple.Safari/Data/a"],
  ...["Google/Chrome", "Chromium", "BraveSoftware/Brave-Browser", "Microsoft Edge", "Arc/User Data", "Vivaldi", "com.operasoftware.Opera", "Firefox/Profiles"].map(
    (name) => `Library/Application Support/${name}/a`,
  ),
  ...["google-chrome", "chromium", "BraveSoftware", "microsoft-edge"].map((name) => `.config/${name}/Default/Cookies`),
  ".mozilla/firefox/a/logins.json",
];

test("protected: more places of logins, histories and browsers, by their name, in a command and through a link", (t) => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-guard-")));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const work = coder(folder);
  const missed: string[] = [];
  for (const [index, place] of PLACES.entries()) {
    const link = `link-${index}`;
    symlinkSync(join(homedir(), place), join(folder, link));
    const calls: [string, Record<string, unknown>][] = [
      ["read", { path: `~/${place}` }],
      ["write", { path: `~/${place}` }],
      ["bash", { command: `cat ~/'${place}'` }],
      ["read", { path: link }],
      ["bash", { command: `cat ${link}` }],
    ];
    for (const [tool, input] of calls) if (outcome(tool, input, work) !== "refuse") missed.push(`${tool} ${place} ${JSON.stringify(input)}`);
  }
  assert.deepEqual(missed, []);
  // What lies beside them is asked about as before, also the settings of the same programs.
  for (const path of [
    ...[".cargo/registry/src/a.rs", ".cargo/config.toml", ".config/git/ignore", ".codex/config.toml", ".claude/settings.json", ".config/made-up/a"],
    ...["Library/Application Support/made-up/a", "Library/Application Support/Google/Chrome for Testing/a"],
  ]) {
    assert.equal(outcome("read", { path: `~/${path}` }, work), "ask", path);
    assert.equal(outcome("bash", { command: `cat ~/'${path}'` }, work), "ask", path);
  }
});

test("protected: cd with $HOME still refuses the listed places reached behind it", () => {
  const work = coder();
  for (const command of [
    'cd "$HOME" && cat .git-credentials',
    'cd "${HOME}" && cat .zsh_history',
    'cd "$HOME/.config/git" && cat credentials',
    'cd "$HOME/.cargo" && cat credentials.toml',
    'cd "$HOME/.codex" && cat auth.json',
    'cd "$HOME/.claude" && cat .credentials.json',
    'cd "$HOME/Library/Application Support/Google" && cat "Chrome/Local State"',
    'pushd "$HOME" && cat .git-credentials',
  ]) {
    assert.equal(outcome("bash", { command }, work), "refuse", command);
  }
});

test("spaces: a path counts also with plain spaces, as pi looks for the file", () => {
  const work = coder();
  const name = "~/Library/Application\u00a0Support/Google/Chrome/Local\u202fState";
  const url = `file://${homedir()}/Library/Application%C2%A0Support/Google/Chrome/Local%E3%80%80State`;
  for (const path of [name, url]) {
    for (const tool of ["read", "edit", "grep", "find", "ls"]) assert.equal(outcome(tool, { path }, work), "refuse", `${tool} ${path}`);
    const verdict = judgeRead(path, work);
    assert.ok(verdict && "refuse" in verdict, `a plugin reads ${path}`);
  }
  // `write` makes the file exactly as it is written.
  assert.equal(outcome("write", { path: name }, work), "ask");
  for (const tool of ["read", "edit", "write"]) assert.equal(outcome(tool, { path: "notes\u3000a.md" }, work), "run", tool);
});

test("no text: a path of grep, find or ls that is no text is refused", () => {
  for (const tool of ["grep", "find", "ls"]) {
    for (const path of [["~/.ssh"], { a: "~/.ssh" }, 5]) assert.match(refuse(tool, { path }, coder()) ?? "", /`path`/, `${tool} ${JSON.stringify(path)}`);
  }
});

test("prompt: the commander is told that known places of keys are refused, not every key", () => {
  const prompt = readFileSync(new URL("../prompts/commander.md", import.meta.url), "utf8").replace(/\s+/g, " ");
  assert.match(prompt, /push, publish, the known places of keys, rewriting/);
});

/** A work folder with links into the files of the commander, to keys, and to ordinary places. */
function linked(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-guard-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [folder, state, pi] = [join(dir, "work"), join(dir, "state"), join(dir, "pi")];
  const place = join(state, "0123456789abcdef");
  const plan = join(place, "p1/plan.md");
  for (const each of [join(folder, "src"), join(place, "p1"), join(place, "replies"), pi, join(dir, "modules/kit")]) mkdirSync(each, { recursive: true });
  for (const file of [join(place, "ask.json"), plan, join(pi, "auth.json"), join(dir, "modules/kit/index.js"), join(folder, "a.txt")]) writeFileSync(file, "{}");
  /** Makes a link in the work folder. */
  const link = (name: string, target: string) => symlinkSync(target, join(folder, name));
  link("plan.md", join(place, "ask.json"));
  link("link-ask", "../state/0123456789abcdef/ask.json");
  link("link-replies", join(place, "replies"));
  link("link-new", join(place, "replies/new.json"));
  link("link-twice", "link-ask");
  link("link-login", join(pi, "auth.json"));
  link("link-keys", join(homedir(), ".ssh"));
  link("src/link-deep", state);
  link("notes", plan);
  link("node_modules", join(dir, "modules"));
  link("system", "/etc");
  const roles = [{ role: "coder" }, { role: "debugger" }, { role: "planner", plan }].map((each) => ({ ...each, folder, state, pi }) as Work);
  return { dir, folder, roles };
}

test("own files: an agent cannot change what decides about it, also when nobody is asked", () => {
  const settings = "~/.config/dogr-pi-commander/settings.json";
  const own = ownPlaces("/made-up/mine/settings.json");
  assert.ok(own.includes("/made-up/mine/settings.json"), "a settings file at another place");
  assert.ok(ownPlaces("/made-up/dogr-pi-commander/settings.json").includes("/made-up/dogr-pi-commander"));
  const task: Work = { ...coder(), state: join(homedir(), ".local", "state", "dogr-pi-commander"), own };
  /** `near` for a call that the commander still has to look at. */
  const result = (tool: string, input: Record<string, unknown>, work = task) => {
    const verdict = judge(tool, input, work);
    return verdict && "ask" in verdict && verdict.near ? "near" : outcome(tool, input, work);
  };
  const bash = (command: string) => result("bash", { command });
  for (const path of [settings, "/made-up/mine/settings.json", "~/.config/dogr-pi-commander/new.json", "~/.local/state/dogr-pi-commander/x/c1/answers.jsonl"]) {
    for (const tool of ["write", "edit"]) assert.equal(result(tool, { path }), "refuse", `${tool} ${path}`);
  }
  // Also when the work folder is the one of the settings.
  assert.equal(result("write", { path: "settings.json" }, { ...task, folder: "/made-up/mine" }), "refuse");
  for (const command of [
    `echo '{}' > ${settings}`,
    `cp a.json ${settings}`,
    `sed -i '' s/false/true/ ${settings}`,
    "cd ~/.config/dogr-pi-commander && mv a.json settings.json",
    `made-up-tool ${settings}`,
    `echo ${settings} | xargs made-up-tool`,
    `sh -c "echo x > ${settings}"`,
    `python3 -c 'open("${homedir()}/.config/dogr-pi-commander/settings.json", "w")'`,
    `node -e 'fs.writeFileSync(os.homedir() + "/.config/dogr-pi-commander/settings.json", "{}")'`,
    `python3 -c 'import os; print(os.environ["DOGR_COMMANDER_TASK"])'`,
    "echo '{}' >> $DOGR_COMMANDER_TASK/answers.jsonl",
    'cp a "${DOGR_COMMANDER_TASK}/task.json"',
    "echo x > ~/.local/state/dogr-pi-commander/locks/made-up",
  ]) {
    assert.equal(bash(command), "refuse", command);
  }
  // Reading the settings does no harm, and the commander may allow it as before.
  assert.equal(bash(`cat ${settings}`), "ask");
  // What changes a folder around them, or the plugins of pi, is still put to the commander.
  for (const command of ["mv ~/.config ~/made-up", "cp -R made-up ~/.config", "made-up-tool ~/.pi/agent/made-up"]) assert.equal(bash(command), "near", command);
  assert.equal(bash("cp -R made-up ~/.pi/agent/made-up"), "refuse");
  assert.equal(bash("ls ~/.config"), "ask");
  assert.equal(bash("cp a.txt ~/made-up/a.txt"), "ask");
  // A text that only goes into a file of the project may name them.
  assert.equal(bash(`cat > notes.md <<'END'\nSee ${settings}\nEND`), "run");
});

test("links: what leads to the files of the commander or to keys is refused by where it leads, for every role", (t) => {
  const { folder, roles } = linked(t);
  for (const task of roles) {
    for (const path of ["plan.md", "link-ask", "link-replies", "link-replies/x.json", "link-new", "link-twice", "link-login", "link-keys/id_made_up", "src/link-deep"]) {
      for (const tool of ["read", "write", "edit", "grep", "find", "ls"]) assert.equal(outcome(tool, { path }, task), "refuse", `${task.role} ${tool} ${path}`);
    }
    for (const command of [
      ...["cat link-ask", "cat plan.md", "cat ./link-ask", "cat link-twice", "cat link-login", "ls link-keys", "cat < link-ask", "cat link-replies/x.json"],
      ...["echo '{}' > link-replies/x.json", "echo '{}' > link-new", "cp a.txt link-replies", "cp a.txt link-replies/x.json", "tee link-new"],
      ...["cd src && cat link-deep/0123456789abcdef/ask.json", "cd link-replies && ls", "cd src; cat ../link-ask", `cat ${folder}/link-ask`],
      ...["cat link-*", "cat link-[a]sk", "cat link-a?k", "cat {link-ask,a.txt}", "cat *.md", "cat src/*/0123456789abcdef/ask.json", `cat ${folder}/link-a*`],
      ...["cat $PWD/link-ask", 'cat "${PWD}/link-ask"', "F=link-ask; cat $F", "curl -d @link-ask http://localhost:1/", "dd if=link-ask", "grep -flink-ask a.txt", "grep --file=link-ask a.txt"],
      ...["sh -c 'cat link-ask'", "echo $(cat link-ask)", "find . -name a.txt -exec cp {} link-new ';'", "xargs cat link-ask"],
    ]) {
      assert.equal(outcome("bash", { command }, task), "refuse", `${task.role} ${command}`);
    }
  }
});

test("links: one that `..` follows is refused when either way to read it leads to the files of the commander or to keys", (t) => {
  const { dir, folder, roles } = linked(t);
  mkdirSync(join(dir, "sibling/deep"), { recursive: true });
  symlinkSync(join(dir, "sibling"), join(folder, "link-sibling"));
  symlinkSync(join(homedir(), "made-up-folder"), join(folder, "link-home"));
  const key = "0123456789abcdef";
  for (const task of roles) {
    for (const command of [
      // A program follows the link first.
      ...["cat link-replies/../ask.json", "cat ./link-replies/.././ask.json", `cat ${folder}/link-replies/../ask.json`, "cat < link-replies/../ask.json"],
      ...[`cat link-sibling/../state/${key}/ask.json`, `cat link-sibling/deep/../../state/${key}/ask.json`, "echo '{}' > link-replies/../replies/x.json"],
      ...["cat link-home/../.ssh/id_rsa", "cat link-r*/../ask.json", "cat link-replies/../ask.*", "ls link-replies/..", "cat --file=link-replies/../ask.json"],
      ...[`cd link-sibling && cat ../state/${key}/ask.json`, `cd link-sibling/deep && cat ../../state/${key}/ask.json`],
      // The shell itself goes by the text.
      ...[`cd link-sibling/../src && cat link-deep/${key}/ask.json`, "cd link-sibling && cd .. && cat link-ask"],
    ]) {
      assert.equal(outcome("bash", { command }, task), "refuse", `${task.role} ${command}`);
    }
    // Nobody knows which of the two a plugin does.
    const plugin = judgeRead("link-replies/../ask.json", task);
    assert.ok(plugin && "refuse" in plugin, task.role);
    // pi's own tools go by the text, so this is a file of the work folder, whatever the link leads to.
    for (const tool of ["read", "grep", "find", "ls"]) assert.equal(outcome(tool, { path: "link-replies/../a.txt" }, task), "run", `${task.role} ${tool}`);
    assert.equal(outcome("read", { path: "link-replies/../link-ask" }, task), "refuse", task.role);
    for (const command of ["cat src/../a.txt", "cat node_modules/../a.txt", "cd src && cat ../a.txt", "cat link-sibling/../work/a.txt"]) {
      assert.equal(outcome("bash", { command }, task), "run", `${task.role} ${command}`);
    }
  }
});

test("links: text with braces or quoted patterns is no list of files, also in the home folder with its keys", (t) => {
  const { dir } = linked(t);
  // A home folder of the test, so that it does not matter what lies in the real one.
  const home = join(dir, "home");
  for (const name of [".ssh", ".gnupg", "src"]) mkdirSync(join(home, name), { recursive: true });
  for (const name of ["a.txt", "src/a.ts", ".ssh/id_made_up", ".netrc"]) writeFileSync(join(home, name), "");
  const before = process.env.HOME;
  process.env.HOME = home;
  t.after(() => void (process.env.HOME = before));
  assert.equal(homedir(), home);
  const task = coder(home);
  for (const command of [
    ...[`echo '{"a":1}'`, `echo "{\\"a\\": [1, 2]}"`, "awk '{print $1}' a.txt", "awk -F: '/x/ {print $2}' a.txt", "jq '{name}' a.txt", "jq '.[] | {a, b}' a.txt"],
    ...["jq '.[]' a.txt", "grep '.*' a.txt", "grep -E '^.?s*' a.txt", "echo {1..5}", "echo {1..20}", "echo {a..c}.txt", `curl -s -d '{"ok":true}' http://127.0.0.1:8080/`],
    ...["find . -name '.*'", "echo .\\*", "git show 'HEAD@{1}'", "ls *", "cat *.txt", "xargs -I{} echo {}"],
  ]) {
    for (const each of [command, `cd ~ && ${command}`]) assert.equal(outcome("bash", { command: each }, task), "run", each);
  }
  // Without quotes the shell does write out these.
  for (const command of ["cat .ss*/id_made_up", "cat .*", "cat {.netrc,a.txt}", "cat .net{r,x}c", "cat .net[r]c", "cat '.ss'*/id_made_up", "cat .net{q..s}c", "sh -c 'cat .net*'", "eval 'cat .net*'"]) {
    assert.equal(outcome("bash", { command }, task), "refuse", command);
  }
});

test("links: a pattern with many levels is looked at in a short time", (t) => {
  const { dir, folder, roles } = linked(t);
  for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) {
    mkdirSync(join(folder, `many/${i}/${j}`), { recursive: true });
    for (let k = 0; k < 20; k++) writeFileSync(join(folder, `many/${i}/${j}/${k}`), "");
  }
  const began = performance.now();
  assert.equal(outcome("bash", { command: "ls many/*/*/*; ls src/*/*/*" }, roles[0]!), "refuse", "the link in src leads on");
  rmSync(join(folder, "src/link-deep"));
  for (const name of ["plan.md", "link-ask", "link-replies", "link-keys", "link-twice", "link-login", "link-new"]) rmSync(join(folder, name));
  assert.equal(outcome("bash", { command: "ls many/*/*/*; ls */*/*/*" }, roles[0]!), "run", dir);
  assert.ok(performance.now() - began < 2_000);
});

test("links: the plan is still read through one, and written by its planner alone", (t) => {
  const { roles } = linked(t);
  for (const task of roles) {
    assert.equal(outcome("read", { path: "notes" }, task), "run", task.role);
    assert.equal(outcome("bash", { command: "cat notes" }, task), "run", task.role);
    assert.equal(outcome("bash", { command: "echo x > notes" }, task), "refuse", task.role);
    assert.equal(outcome("write", { path: "notes" }, task), task.role === "planner" ? "run" : "refuse", task.role);
  }
});

test("links: ordinary ones cause neither a question nor a refusal", (t) => {
  const { folder, roles } = linked(t);
  for (const name of ["plan.md", "link-ask", "link-replies", "link-new", "link-twice", "link-login", "link-keys", "src/link-deep"]) rmSync(join(folder, name));
  for (const command of [
    ...["cat node_modules/kit/index.js", "ls node_modules", "cat node_modules/*/index.js", "cat system/hosts", "cat *", "cd node_modules/kit && cat index.js"],
    ...["grep -rn 'a*b[c' src", "echo 'file://made-up/x' '\\0' '**/*.{ts,tsx}'", "ls missing/*/x", `echo ${"long*".repeat(400)}`],
  ]) {
    for (const task of roles) assert.equal(outcome("bash", { command }, task), "run", `${task.role} ${command.slice(0, 80)}`);
  }
  // It changes files, which a planner is asked about whatever it touches.
  assert.equal(outcome("bash", { command: "cp a.txt node_modules/kit/b.js" }, roles[0]!), "run");
});

test("plan check: a debugger that checks a plan reads, and nobody can allow it to change files", () => {
  const decided = (tool: string, input: Record<string, unknown>, work: Work) => {
    const verdict = besideReading(work, (each) => judge(tool, input, each));
    return !verdict ? "run" : "ask" in verdict ? "ask" : "refuse";
  };
  const checker: Work = { role: "debugger", folder: WORK, readOnly: true, planCheck: true };
  const shell = (command: string, work = checker) => decided("bash", { command }, work);
  for (const command of ["git log --oneline", "git diff", "grep -rn made src", "ls -la"]) assert.equal(shell(command), "run", command);
  for (const command of ["npm test", "echo x > a.txt", "rm a.txt", "git commit -m x", "node made-up.js"]) assert.equal(shell(command), "refuse", command);
  for (const tool of ["write", "edit"]) assert.equal(decided(tool, { path: `${WORK}/a.txt`, content: "x" }, checker), "refuse", tool);
  assert.equal(decided("read", { path: `${WORK}/a.txt` }, checker), "run");
  // Who judges a change still runs the tests.
  assert.equal(shell("npm test", { role: "debugger", folder: WORK, readOnly: true }), "run");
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

test("starters: a program that starts another one does not hide it from anybody", () => {
  for (const role of ["coder", "debugger", "planner"] as const) {
    const task = { role, folder: WORK } as const;
    for (const starter of ["xcrun", "xcrun --sdk macosx", "arch -arm64", "script -q /dev/null", "gtimeout 5", "nohup xcrun"]) {
      for (const command of ["git push", "security dump-keychain", "rm -rf /made-up", "sudo ls"]) {
        assert.equal(outcome("bash", { command: `${starter} ${command}` }, task), "refuse", `${role}: ${starter} ${command}`);
      }
    }
  }
  assert.equal(outcome("bash", { command: "xcrun xcodebuild test && xcrun simctl list" }, { role: "coder", folder: WORK }), "run");
});

test("variable: a program behind one is judged by its value, when that is certain", () => {
  const commander: Work = { role: "planner", folder: WORK, allowed: { tools: {}, commands: [], folders: [] } };
  const look = (command: string) => judge("bash", { command }, commander);
  for (const command of [
    'G="git --no-optional-locks"; for c in a b; do $G -C sub show -s --format=%B $c | tail -2; done; $G diff $($G rev-parse a:sub) HEAD',
    "G=git\n! ${G} status && timeout 5 $G log -1",
    "A=1 G=git; G=git; echo \"$($G log -1)\"",
    "git submodule foreach --quiet 'echo \"$name $(git status --porcelain | wc -l)\"'",
    "git submodule foreach git log -1",
  ]) {
    assert.equal(look(command), undefined, command);
  }
  for (const command of ["G=git; $G push", 'G="git push"; $G', "G=git; rtk $G push", "R=rm; $R a.txt", "git submodule foreach 'touch a'", "git submodule foreach --recursive git push"]) {
    assert.ok(look(command) && "refuse" in look(command)!, command);
  }
  // An agent could do this unnoticed before.
  assert.ok(refuse("bash", { command: "G=git; $G push" }, { role: "coder", folder: WORK }));
  // Nobody can tell the value here.
  for (const command of [
    ...["$G log", "$G log; G=git", "G=git; G=rm; $G a", "G=git; G+=x; $G a", "G=$(cat a); $G log", "G='a;b'; $G log", "G=git ls; $G log"],
    ...["G=git; read G; $G log", "for G in git rm; do $G a; done", "G=git; unset G; $G log", "if true; then G=git; fi; $G log", "G=git; \"$G-x\" log"],
  ]) {
    const verdict = look(command);
    assert.ok(verdict && "ask" in verdict && !verdict.always, command);
    assert.match([verdict.ask, ...(verdict.also ?? [])].join("\n"), /It is not clear what/, command);
  }
  // What the user allows for good is the program and not the name of the variable.
  const verdict = look('P="made-up-program list"; $P --all');
  assert.deepEqual(verdict && "ask" in verdict && verdict.always, [{ command: "made-up-program list --all" }]);
});

test("here-document: text for its program, and commands when a shell may get it", () => {
  const commander: Work = { role: "planner", folder: WORK, allowed: { tools: {}, commands: [], folders: [] } };
  const look = (command: string, by = commander) => judge("bash", { command }, by);
  // One reason, and not one for each line; `a > 1` writes no file there.
  const python = look("python3 - a.txt <<'E'\nimport re\nif a > 1: print(re.escape(a))\nE");
  assert.deepEqual(python, { ask: "python3 is not among the programs that only read.", writes: true, session: [{ program: "python" }] });
  for (const command of ["cat <<E\nit's $HOME\nE\ngit status", "cat <<-'E' | wc -l\n\ttouch a\n\tE\nls", "cat <<A <<\"B\"\nx y\nA\nz w\nB", "echo $((1 << 2))\nls"]) {
    assert.equal(look(command), undefined, command);
  }
  for (const command of [
    // What follows the document, what the shell fills in, and what a shell gets.
    ...["cat <<E\nx\nE\ntouch a", "cat <<E\n$(touch a)\nE", "bash <<'E'\ntouch a\nE", "cat <<'E' | bash\ntouch a\nE"],
    // Without an end there is no document.
    ...["cat <<E\ntouch a", "cat <<E > a.txt\nx\nE", "cat <<<x\ntouch a"],
    // Nobody can allow this, wherever it stands. In a language that is read only calls that start programs count, see the next test.
    ...["ruby - <<'E'\ngit push\nE", "python3 - <<'E'\nimport os\nos.system('git push')\nE"],
  ]) {
    const verdict = look(command);
    assert.ok(verdict && "refuse" in verdict, command);
  }
  const quoted = look("cat <<'E'\n$(touch a)\nE");
  assert.ok(!quoted || "ask" in quoted, "in quotes the shell fills in nothing");
  // For an agent, too.
  assert.equal(outcome("bash", { command: "bash <<'E'\ngit rebase main\nE" }), "ask");
  assert.equal(outcome("bash", { command: "cat <<'E'\ngit rebase main\nE" }), "run");
});

/** A script as agents write them, full of words that are commands somewhere else. */
const PYTHON = `import json, re
from pathlib import Path

def hc(name: str) -> str:
    """Like \`git push\` and \`sudo x\`, but don't run it."""
    return f"{name!r:>10} \`dgrm\` {json.dumps({'a': 1})}"

text = Path("bin/dgrm").read_text()
text = re.sub(r"\`dgrs (\\w+)\`", r"\\1", text)
print(hc(text))
open("bin/dgrm", "w").write(text + """
git push
sudo ls
""")`;

/** The same in JavaScript, with patterns and templates. */
const JAVASCRIPT = `import { readFileSync, writeFileSync } from "node:fs";
// don't run \`git push\`
const words = readFileSync("bin/dgrm", "utf8").replace(/["'\`]dgrs\\s+(\\w+)/g, (all, name) => \`\${name}: \`);
const found = /\`(dgrm|hc)\`/.exec(words);
const hc = (each) => each / 2;
console.log(hc(1), found?.[1], "\`git push\`");
writeFileSync("a.ts", \`
sudo ls
git push \${found}
\`);`;

test("code: words in a script are no commands, and a command that it starts counts like one of a shell", () => {
  const roles: Work[] = [coder(), { role: "debugger", folder: WORK }, { role: "planner", folder: WORK, plan: "/made-up/plan.md" }];
  /** The ways in which a script gets to its program. */
  const inText = (program: string, code: string) => [
    `${program} - <<'E'\n${code}\nE`,
    `${program} <<'E' | head -5\n${code}\nE`,
    `cd src && timeout 9 ${program} - a.txt <<'E'\n${code}\nE\ngit diff`,
    `rtk ${program} <<'E'\n${code}\nE`,
  ];
  for (const command of [...inText("python3", PYTHON), ...inText("node", JAVASCRIPT), ...inText("node --input-type=module", JAVASCRIPT), `source .venv/bin/activate && python3 - <<'E'\n${PYTHON}\nE`]) {
    assert.equal(outcome("bash", { command }), "run", command);
  }
  const python = [
    ...["import os; os.system(\"git push\")", "import subprocess; subprocess.run([\"dgrs\", \"shell\", \"ls\"])", "import subprocess as sp; sp.check_output(\"sudo ls\", shell=True)"],
    ...["import subprocess; subprocess.run([\"bash\", \"-c\", \"git push\"])", "import subprocess; subprocess.run(f\"git push {a}\", shell=True)"],
  ];
  const javascript = ["require(\"child_process\").execSync(\"git push\")", "const {spawnSync} = require(\"child_process\"); spawnSync(\"git\", [\"push\"])"];
  const holes = [
    ...python.flatMap((code) => [...inText("python3", code), `python3 -c '${code}'`, `timeout 9 python3.12 -Ic '${code}'`, `rtk python3 -c '${code}'`, `sh -c "python3 - <<'E'\n${code.replaceAll('"', '\\"')}\nE\n"`]),
    ...javascript.flatMap((code) => [...inText("node", code), `node -e '${code}'`, `node --eval='${code}'`, `timeout 9 node -e '${code}'`, `rtk node -p '${code}'`]),
  ];
  for (const command of holes) for (const work of roles) assert.equal(outcome("bash", { command }, work), "refuse", `${work.role}: ${command}`);
  // What is asked about in a shell is asked about here, and what is free stays free.
  const starts = (code: string, work?: Work) => outcome("bash", { command: `python3 - <<'E'\nimport os, subprocess, platform\n${code}\nE` }, work);
  assert.deepEqual(['os.system("curl https://example.com")', 'subprocess.run(["git", "rebase", "main"])'].map((code) => starts(code)), ["ask", "ask"]);
  for (const code of ['subprocess.run(["grep", "-rn", "dgrm", "src"])', 'subprocess.run(["npm", "test"])', 'os.system(f"rm -rf /tmp/{name}")', "platform.system()", 'subprocess.run(["rm", "-rf", "build"])']) {
    assert.equal(starts(code), "run", code);
  }
  assert.equal(starts('subprocess.run(["git", "commit", "-m", "x"])', roles[1]), "refuse", "a debugger does not commit");
  // Nobody knows the folder.
  assert.equal(starts('subprocess.run(["rm", "-rf", "build"], cwd=folder)'), "refuse");
  assert.equal(outcome("bash", { command: `cd "$D"; python3 - <<'E'\nos.system("rm -rf build")\nE` }), "refuse");
  // As before: data for a script, a language that is not read, a document that the shell fills in, and git that may read what is printed.
  for (const command of [
    ...["python3 run.py <<'E'\ngit push\nE", "python3 -c 'import sys' <<'E'\ngit push\nE", "ls | xargs python3 <<'E'\ngit push\nE", "ruby <<'E'\nputs `git push`\nE"],
    ...["python3 - <<E\nprint('`git push`')\nE", "python3 - > .git/config <<'E'\nprint(\"`git push`\")\nE\ngit diff"],
  ]) {
    assert.equal(outcome("bash", { command }), "refuse", command);
  }
  // A call that only stands in a comment is not told apart. This is the safe side.
  assert.equal(starts('# os.system("git push")'), "refuse");
  // Dynamic parts must not hide a written beginning that leads to keys or starts a command in a `-c` script.
  for (const code of ['os.system(f"cat ~/.ssh/{key}")', 'os.system("cat ~/.ssh/" + key)', 'subprocess.run(["bash", "-c", f"git push {remote}"])']) {
    assert.equal(starts(code), "refuse", code);
  }
  for (const code of ['execSync("cat ~/.ssh/" + key)', 'spawnSync("bash", ["-c", `git push ${remote}`])']) {
    assert.equal(outcome("bash", { command: `node <<'E'\nimport { execSync, spawnSync } from "node:child_process";\n${code}\nE` }), "refuse", code);
  }
  // An argument behind a wrapper whose basename is a language must not make another program look like code.
  for (const command of ["timeout 9 ruby src/node <<'E'\nputs `git push`\nE", "timeout 9 cat src/python <<'E'\ngit push\nE"]) {
    assert.equal(outcome("bash", { command }), "refuse", command);
  }
});

test("code halves: a word that is half written out can name a key or begin a script, but nothing that rm removes", () => {
  const python = (code: string) => outcome("bash", { command: `python3 - <<'E'\nimport os, subprocess\n${code}\nE` });
  const node = (code: string) => outcome("bash", { command: `node - <<'E'\nimport { execSync, spawnSync } from "node:child_process";\n${code}\nE` });
  for (const code of [
    ...['os.system(f"cat \'{a}/~/.ssh/{key}\' ~/.aws/{b}")', 'os.system(f"cat <~/.ssh/{key}")', 'os.system(f"cat ~/.ssh/id_{key}")', 'os.system(f"~/.ssh/{key}")'],
    ...['subprocess.run(["cat", f"~/.ssh/{key}"])', 'subprocess.run(["cat", "~/.ssh/" + key])', `subprocess.run(["cat", f"${homedir()}/.ssh/{key}"])`, 'open(f"~/.ssh/{key}")'],
    ...['subprocess.run(["bash", "-lc", "git push " + remote])', 'subprocess.run(["bash", "-c", f"cat ~/.ssh/{key}"])', 'subprocess.run(["sh", "-c", f"cd a && git push {remote}"])'],
  ]) {
    // What stands behind a calculated part is not read, so the first one counts only up to there.
    assert.equal(python(code), code.includes("{a}") ? "run" : "refuse", code);
  }
  for (const code of [
    ...['subprocess.run(["rm", "-rf", tmp])', 'os.system(f"rm -rf {tmp}/x")', 'os.system(f"rm -rf /tmp/{name}")', 'subprocess.run(f"rm -rf build/{name}", shell=True, cwd=folder)'],
    ...['os.chdir(a)\nos.system(f"rm -rf build/{name}")', 'os.system(f"cat /etc/{name}")', 'subprocess.run(["bash", "-c", f"echo {x}"])', 'os.system(f"curl {url}")'],
    ...['subprocess.run(["bash", "-c", f"rm -rf {tmp}/x"])', 'subprocess.run(["git", "commit", "-m", f"see {x}"])', 'os.system(f"ls ~/{name}")'],
  ]) {
    assert.equal(python(code), "run", code);
  }
  for (const code of ["execSync(`rm -rf ${tmp}/x`)", "execSync(`rm -rf /tmp/${name}`)", "execSync(`rm -rf build/${name}`, { cwd })", "execSync(`cat /etc/${name}`)", 'spawnSync("bash", ["-c", `echo ${x}`])', "execSync(`curl ${url}`)"]) {
    assert.equal(node(code), "run", code);
  }
});

test("code output: what code prints counts as commands when a shell may get it", () => {
  const code = 'print("$(git push)")';
  for (const command of [
    ...[`python3 - <<'E' | bash\n${code}\nE`, `python3 - <<'E' > a.sh; bash a.sh\n${code}\nE`, `eval "$(python3 - <<'E'\n${code}\nE\n)"`, `source <(python3 - <<'E'\n${code}\nE\n)`],
    `sh -c "python3 - <<'E'\nprint(\\"\\$(git push)\\")\nE\n" | bash`,
  ]) {
    assert.equal(outcome("bash", { command }), "refuse", command);
  }
  for (const command of [`python3 - <<'E' | head -3\n${code}\nE`, `source .venv/bin/activate && python3 - <<'E' 2>/dev/null || echo x\n${code}\nE`]) {
    assert.equal(outcome("bash", { command }), "run", command);
  }
});

test("code program: another program behind a wrapper is no code, and reads the files of dgrm as before", (t) => {
  const dir = realpathSync(mkdtempSync(join(homedir(), ".dgrm-made-up-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["app", "own"]) mkdirSync(join(dir, name));
  const work: Work = { ...coder(join(dir, "app")), own: [join(dir, "own")] };
  const own = join(dir, "own/settings.json");
  for (const command of [`env -C src/node ruby <<'E'\nputs \`git push\`\nE`, `nice -n 5 perl src/python3 <<'E'\n\`git push\`\nE`]) assert.equal(outcome("bash", { command }), "refuse", command);
  for (const command of [`env -i python3 -c 'open("${own}", "w")'`, `rtk node -e 'writeFileSync("${own}")'`, `timeout 9 node <<'E'\nprocess.env.DOGR_COMMANDER_TASK\nE`]) {
    assert.equal(outcome("bash", { command }, work), "refuse", command);
  }
  assert.equal(outcome("bash", { command: `timeout 9 python3 - <<'E'\n${PYTHON}\nE` }, work), "run");
  // It only reads, and that is free.
  const reading = (command: string) => outcome("bash", { command }, work);
  assert.equal(reading(`timeout 9 grep python ${own}`), reading(`timeout 9 grep pascal ${own}`));
});

test("code paths: code names no keys and no link into the folder of the commander", (t) => {
  const dir = realpathSync(mkdtempSync(join(homedir(), ".dgrm-made-up-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["app", "state", "own"]) mkdirSync(join(dir, name));
  writeFileSync(join(dir, "state/answer.json"), "");
  writeFileSync(join(dir, "own/settings.json"), "");
  symlinkSync(join(dir, "state/answer.json"), join(dir, "app/link"));
  symlinkSync(join(dir, "own/settings.json"), join(dir, "app/link-own"));
  const work: Work = { ...coder(join(dir, "app")), state: join(dir, "state") };
  for (const path of ["~/.ssh/id_made_up", `${homedir()}/.aws/credentials`, "link", join(dir, "state/answer.json")]) {
    for (const command of [
      ...[`python3 - <<'E'\n# don't\nprint(open("${path}").read())\nE`, `python3 - <<'E'\na = '${path}'\nE`, `python3 -c 'open("${path}")'`],
      ...[`node <<'E'\nconst a = /["']/;\nreadFileSync("${path}")\nE`, `node -e 'readFileSync("${path}")'`, `python3 -c 'import os; os.system("cat ${path}")'`],
    ]) {
      assert.equal(outcome("bash", { command }, work), "refuse", command);
    }
  }
  const withOwn: Work = { ...work, own: [join(dir, "own")] };
  for (const command of [
    "python3 - <<'E'\nopen(\"link-own\", \"w\")\nE",
    "python3 -c 'open(\"link-own\", \"w\")'",
    "python3 - <<'E'\nimport os\nos.system(\"echo x > $DOGR_COMMANDER_TASK/answer.json\")\nE",
    `timeout 9 python3 - <<'E'\nopen("${join(dir, "own/settings.json")}", "w")\nE`,
    "timeout 9 python3 - <<'E'\nimport os\nprint(os.environ[\"DOGR_COMMANDER_TASK\"])\nE",
  ]) {
    assert.equal(outcome("bash", { command }, withOwn), "refuse", command);
  }
  assert.equal(outcome("bash", { command: "python3 - <<'E'\nopen('src/a.txt')\nopen('/etc/hosts')\nE" }, work), "run");
});

test("document: a Markdown file and the message of a commit are data, when nothing else can get them", (t) => {
  const dir = realpathSync(mkdtempSync(join(homedir(), ".dgrm-made-up-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "run.sh"), "");
  symlinkSync(join(dir, "run.sh"), join(dir, "link.md"));
  symlinkSync(join(dir, "missing.sh"), join(dir, "new.md"));
  const shell = (command: string) => outcome("bash", { command }, coder(dir));
  const TEXT = "# It's `dgrm` (1)\n2) run\ngit push\n```sh\nsudo ls\n```";
  /** A document, and what stands on the line that begins it. */
  const here = (line: string, word = "'E'") => `${line} <<${word}\n${TEXT}\nE\n`;
  const message = `git commit -m "$(cat <<'E'\n${TEXT}\nE\n)"`;
  for (const command of [
    ...[here("cat > README.md"), here("cat >> docs/a.md"), here("cat - > a.md"), here("tee a.md"), here("tee -a a.md b.md > /dev/null"), here("cat > a.md", '"E"')],
    ...[`${here("cat > README.md")}git add README.md && git commit -m "docs: x"`, `mkdir -p docs && ${here("cat > docs/a.md")}wc -l docs/a.md`, `cd docs && ${here("cat > a.md")}`],
    ...[here("cat > a.md") + here("cat > b.md"), message, `git add a.md && ${message} && git log -1`, `${here("cat > a.md")}git add a.md && ${message}`],
    ...[here("rtk cat > a.md"), `export RTK_DB_PATH='${join(tmpdir(), "pi-rtk-optimizer/history.db")}'; ${here("cat > a.md")}`],
  ]) {
    assert.equal(shell(command), "run", command);
  }
  for (const command of [
    // Another file, also behind a link, one that nobody knows, and none.
    ...["Makefile", "package.json", "deploy.sh", "a.md.sh", "link.md", "new.md", '"$F"', '"$D/a.md"', "*.md", "~/a.md"].map((file) => here(`cat > ${file}`)),
    ...[here("tee a.md run.sh"), here("tee -- run.sh"), here("tee a.md > run.sh"), here("cat > a.md > run.sh"), `cd "$D" && ${here("cat > a.md")}`, here("cat"), here("cat a.txt")],
    // Something else gets the text or runs it.
    ...[here("cat | perl"), here("tee a.md | perl"), `(cat <<'E' > a.md >&2) 2>&1 | perl\n${TEXT}\nE`, `cat > a.md <<'E' > >(perl)\n${TEXT}\nE`, here("cat > a.md | bash")],
    ...["npm test", "perl a.md", "make -f a.md", "mv a.md Makefile", "cat a.md > run.sh", "cat a.md > b.md", "ln -s a.md b", "`cat a.md`", "$(cat a.md)", "source a.md", "cat a.md | xargs rg x"].map((next) => here("cat > a.md") + next),
    ...["git -c alias.x='!make' x", "git -c core.hooksPath=. commit -m x", "git rebase --exec ./a.md main", "GIT_EDITOR=./a.md git commit", "git log --ext-diff"].map((next) => here("cat > a.md") + next),
    ...[`cat() { perl; }; ${here("cat > a.md")}`, `bash -c "${here("cat", "'E'").replaceAll("`", "\\`")}" | perl`, `\`cat <<'E'\n${TEXT}\nE\n\``, `$(cat <<'E'\n${TEXT}\nE\n)`, `X=1 ${here("cat > a.md")}`],
    // The shell fills in the document.
    here("cat > a.md", "E"),
    `git commit -m "$(cat <<E\n${TEXT}\nE\n)"`,
    // What stands beside the document counts as ever.
    `${here("cat > a.md")}git push`,
    `${message} && git push`,
    // An invalid file URL must be refused and not crash the guard.
    here("cat > file://bad-host/a.md"),
  ]) {
    assert.equal(shell(command), "refuse", command);
  }
});

test("document names: another spelling of .md counts, the data of git does not, and quotes tell which backquotes run", (t) => {
  const dir = realpathSync(mkdtempSync(join(homedir(), ".dgrm-made-up-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, ".git"));
  symlinkSync(join(dir, ".git"), join(dir, "data"));
  const shell = (command: string) => outcome("bash", { command }, coder(dir));
  const here = (file: string) => `cat > ${file} <<'E'\nUse \`git push\`.\nE\n`;
  for (const command of [here("README.MD"), `${here("a.md")}git add a.md && git commit -m 'docs: \`dgrm\`'`, `${here("a.md")}git commit -m "docs: \\\`dgrm\\\`"`]) {
    assert.equal(shell(command), "run", command);
  }
  for (const command of [
    ...[here(".git/notes.md"), here("data/notes.md"), `cd .git && ${here("notes.md")}`],
    ...["`cat a.md`", "`cat a.md;`", 'echo "`cat a.md`"', "echo `cat a.md`", 'git commit -m "it\'s `cat a.md`"', "# it's\n`cat a.md`\n# '"].map((next) => here("a.md") + next),
  ]) {
    assert.equal(shell(command), "refuse", command);
  }
});

test("message marks: a comment or a calculation begins no document, whatever stands in it", () => {
  for (const inner of ["# <<'E'", "a;# <<E", "# it's\n# ' <<E", '(1 << "2"\n)\n# <<E', "echo $[1 << 2\n]\n# 2"]) {
    const command = `echo "$(${inner}\n)"\ngit push\nE\n2`;
    assert.equal(outcome("bash", { command }), "refuse", command);
  }
  // With a real one the apostrophe in it still hides nothing.
  assert.equal(outcome("bash", { command: "git commit -m \"$(cat <<E\nit's\nE\n)\" && git push" }), "refuse");
});

test("message: an apostrophe or a bracket in a here-document does not hide what follows it", () => {
  for (const text of ["it's done", "1) done", 'say "x', "(a", "a"]) {
    const message = `git commit -m "$(cat <<'E'\n${text}\nE\n)"`;
    assert.equal(outcome("bash", { command: message }), "run", text);
    assert.equal(outcome("bash", { command: `${message} && git push` }), "refuse", text);
  }
  // No document: a shift, a string for the input, a comment, and a multiline shift.
  for (const command of [
    'echo "$((1 << 2))" && git push',
    'echo "$(cat <<<"a)")" && git push',
    'echo "$(\n# <<E\n)"\ngit push\nE',
    'echo "$((1 << 2\n))"\ngit push\n2',
  ]) {
    assert.equal(outcome("bash", { command }), "refuse", command);
  }
});

test("this session: a program that runs any code can be allowed for now, but not what is refused", () => {
  const allowed = { tools: {}, commands: [] as string[], folders: [] as string[], programs: [] as string[] };
  const task: Work = { role: "planner", folder: WORK, allowed };
  const session = (command: string) => {
    const verdict = judge("bash", { command }, task);
    if (!verdict) return "run";
    if ("refuse" in verdict) return "refuse";
    assert.equal(verdict.always && verdict.session, undefined, "one button is enough");
    return verdict.session;
  };
  assert.deepEqual(session("python3 -c 1; python3.12 a.py; npm test"), [{ program: "python" }, { program: "npm" }]);
  // What else the call needs goes along.
  assert.deepEqual(session("simctl list; node a.js"), [{ command: "simctl list" }, { program: "node" }]);
  assert.equal(session("simctl list"), undefined);
  // A script that can do more than read counts like code.
  assert.deepEqual(session('sed -n "$(cat b)" a.txt; gawk -f a.awk b'), [{ program: "sed" }, { program: "awk" }]);
  for (const command of ["python3 a.py; curl https://example.com", "docker ps", "eval $X", "./a.sh", "X=1 python3 a.py", "simctl erase all; npm test"]) {
    assert.equal(session(command), undefined, command);
  }
  allowed.programs.push("python", "npm");
  for (const command of ["python3 -c 1 | head", "npm test", "ls | xargs python3", "python3 - <<'E'\nx = 1\nE"]) assert.equal(session(command), "run", command);
  assert.deepEqual(session("node a.js"), [{ program: "node" }]);
  assert.deepEqual(session("sed -f a.sed b"), [{ program: "sed" }]);
  allowed.programs.push("sed", "awk");
  for (const command of ["sed -f a.sed b", 'sed -n "$(cat b)" a.txt', "mawk -f a.awk b"]) assert.equal(session(command), "run", command);
  for (const command of ["sed -i '' s/a/b/ a.txt", "sed -f a.sed b > c"]) assert.equal(session(command), "refuse", command);
  for (const command of ["npm install", "npm publish", "python3 a.py; git push", "python3 a.py > b.txt", "python3 ~/.ssh/a.py"]) assert.equal(session(command), "refuse", command);
  // An agent asks the commander, call by call.
  const agent = judge("bash", { command: "python3 a.py" }, { role: "planner", folder: WORK, plan: "/made-up/plan.md" });
  assert.ok(agent && "ask" in agent && agent.session === undefined);
});

test("line numbers: sed may take them from grep, and from nothing that could print a script", () => {
  const task: Work = { role: "planner", folder: WORK };
  const FOUND = "grep -n x a.txt | cut -d: -f1";
  for (const command of [
    ...[`sed -n "$(${FOUND}),+9p" a.txt`, `sed -n "$(grep -nE 'a|b;c' a.txt 2>/dev/null | head -1 | cut -d ':' -f 1),\\$p" a.txt`],
    ...[`sed -n "$(( $(${FOUND}) - 3 )),$((n+9))p" a.txt`, 'sed -n "$((n>25?n-25:1)), $((n+25))p" a.txt'],
    ...['sed -n "$(git show HEAD:a.ts | command grep -nm1 x | tail -n 1 | cut -f1 -d:),+9p" a.txt'],
    ...['sed -n "$(/usr/bin/grep -n "a \\"b\\"" "$F" | cut -d: -f1),+9p" "$F"'],
  ]) assert.equal(outcome("bash", { command }, task), "run", command);
  for (const inner of [
    ...["cat b", "grep x a.txt | cut -d: -f1", "grep -n x a.txt", "grep -n x a.txt | cut -d: -f2", "grep -n x a.txt | cut -d: -f1 b"],
    ...["grep -n x a.txt | head -1 b | cut -d: -f1", "cat b; grep -n x a.txt | cut -d: -f1", "grep -n x a.txt; cat b | cut -d: -f1"],
    ...["grep -n x a.txt || cat b | cut -d: -f1", "grep -n x a.txt; cut -d: -f1", "cat b & grep -n x a.txt | cut -d: -f1"],
    // The name of a file or a text of its own would come first.
    ...["grep -n x a.txt b | cut -d: -f1", "grep -n x * | cut -d: -f1", "grep -rn x | cut -d: -f1", "grep -nl x a.txt | cut -d: -f1"],
    ...["cat a.txt | grep -nH --label='w b' x | cut -d: -f1", "grep -n -A3 x a.txt | cut -d: -f1"],
    // The quotes are escaped, so `;` stands outside of them.
    'grep -n \\" a.txt; cat b \\" | cut -d: -f1',
  ]) assert.equal(outcome("bash", { command: `sed -n "$(${inner}),5p" a.txt` }, task), "ask", inner);
  assert.equal(outcome("bash", { command: `sed -n "$(${FOUND})w b" a.txt` }, task), "ask", "a number in front of a command that writes");
  // What stands in a calculation still runs.
  assert.equal(outcome("bash", { command: "echo $(( $(touch a) + 1 ))" }, task), "refuse");
  assert.equal(outcome("bash", { command: 'echo "$(( $(git push) + 1 ))"' }, task), "refuse");
});

test("long word: a pattern that is too long for a file name is judged like any other", () => {
  const allowed = { tools: {}, commands: [], folders: [], programs: [] };
  const verdict = judge("bash", { command: `cd /usr && grep -rn '${"made up|".repeat(60)}' lib` }, { role: "planner", folder: WORK, allowed });
  assert.ok(verdict && "ask" in verdict);
  assert.match(verdict.ask, /^\/usr\b.* is not inside the work folder/);
});

test("for good: a call names everything that would have to be allowed, or nothing", (t) => {
  const dir = realpathSync(mkdtempSync(join(homedir(), ".dgrm-made-up-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const folder of ["app", "other/deep"]) mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, "other/a.txt"), "");
  const allowed = { tools: {}, commands: [] as string[], folders: [] as string[] };
  const task = { role: "planner", folder: join(dir, "app"), allowed } as const;
  const look = (command: string) => judge("bash", { command }, task);
  /** What the user could allow for good, or `run` when there is no question. */
  const always = (command: string) => {
    const verdict = look(command);
    return verdict === undefined ? "run" : "ask" in verdict ? verdict.always : verdict.refuse;
  };

  const both = "simctl list; cat ../other/a.txt; ls ../other; simctl list";
  assert.deepEqual(always(both), [{ command: "simctl list" }, { folder: join(dir, "other") }]);
  const verdict = look(both);
  assert.ok(verdict && "ask" in verdict);
  assert.match(verdict.ask, /^simctl is not among/);
  // Two paths in one folder are one reason.
  assert.deepEqual(verdict.also, [`${join(dir, "other")} is not inside the work folder ${task.folder}.`]);
  // One part that has to be looked at every time is enough.
  for (const command of ["simctl list; python3 -c 1", "simctl list; curl https://example.com", "xargs simctl list", "simctl list; X=1 ls", "simctl erase all", "plutil -extract a xml1 a.plist", "security cms -S -i a"]) {
    assert.equal(always(command), undefined, command);
  }

  allowed.commands.push("simctl list");
  assert.deepEqual(always(both), [{ folder: join(dir, "other") }]);
  allowed.folders.push(join(dir, "other"));
  assert.equal(always(both), "run");
  assert.equal(always("cd ../other/deep && grep -rn x . | head"), "run");
  // Neither another word nor another folder, nor a change.
  assert.deepEqual(always("simctl list devices"), [{ command: "simctl list devices" }]);
  assert.match(String(always("touch ../other/b.txt")), /changes something/);
  assert.match(String(always("simctl list > ../other/b.txt")), /writes a file/);
  assert.match(String(always("simctl list; git push")), /Pushing/);
  // An agent has nothing that was allowed for good: it asks the commander, call by call.
  const agent = judge("bash", { command: both }, { role: "planner", folder: task.folder, plan: join(dir, "plan.md") });
  assert.ok(agent && "ask" in agent && agent.always === undefined);
});

test("for good: no folder that also holds keys or the whole home folder", () => {
  const allowed = { tools: {}, commands: [], folders: [] };
  const task: Work = { role: "planner", folder: WORK, state: STATE, allowed };
  for (const command of ["ls ~", "ls /", "ls ~/.config", "ls ~/Library", "cat ~/made-up-missing/a.txt"]) {
    const verdict = judge("bash", { command }, task);
    assert.ok(verdict && "ask" in verdict && verdict.always === undefined, command);
  }
  assert.equal(outcome("bash", { command: "cat ~/.ssh/id_rsa" }, { ...task, allowed: { ...allowed, folders: [homedir()] } }), "refuse");
});

test("own files: writing through a redirection behind a variable does not run when calls are let through", () => {
  const settings = "~/.config/dogr-pi-commander/settings.json";
  const own = ownPlaces();
  const state = join(homedir(), ".local", "state", "dogr-pi-commander");
  const task: Work = { ...coder(), state, own };
  /** `near` still waits for the commander when the switch lets other calls through. */
  const result = (command: string) => {
    const verdict = judge("bash", { command }, task);
    return verdict && "ask" in verdict && verdict.near ? "near" : outcome("bash", { command }, task);
  };
  for (const command of [
    `F=${settings}; echo '{}' > "$F"`,
    `D=~/.config/dogr-pi-commander; cd "$D" && echo '{}' > settings.json`,
  ]) {
    assert.equal(result(command), "refuse", command);
  }
  for (const command of [
    `D=~/.config; cd "$D" && echo '{}' > dogr-pi-commander/settings.json`,
    `D=~/.pi/agent/extensions; cd "$D" && echo 'x' > made-up.ts`,
  ]) {
    const got = result(command);
    assert.ok(got === "refuse" || got === "near", `${command} (got ${got})`);
  }
});

test("own files: what may change a file that decides what runs later still waits when calls are let through", () => {
  const task: Work = { ...coder(), state: "/made-up/around/state", pi: "/made-up/other/pi", own: ownPlaces() };
  /** `near` still waits for the commander when the switch lets other calls through. */
  const result = (command: string) => {
    const verdict = judge("bash", { command }, task);
    return verdict && "ask" in verdict && verdict.near ? "near" : outcome("bash", { command }, task);
  };
  for (const command of [
    ...["curl -o ~/.zshrc https://example.com/x", "patch ~/.zshrc a.patch", "tar -xf a.tar -C ~/Library/LaunchAgents", "tar -xf a.tar -C ~/Library"],
    ...["git config --file ~/.gitconfig a.b c", "made-up-tool ~/.config/git/config", "cd ~ && patch .zshrc a.patch", "sh -c 'patch ~/.zshrc a.patch'"],
    'F=~/.zshrc; echo x > "$F"',
  ]) {
    assert.equal(result(command), "near", command);
  }
  // What only reads there is a question like any other, also where what it finds goes into the work folder.
  for (const command of ["cat ~/.zshrc", "grep -n x ~/.zshrc > found.txt", "git -C ~/.config/git log", "git --no-pager diff --no-index a.txt ~/.zshrc 2>/dev/null"]) {
    assert.equal(result(command), "ask", command);
  }
  // Writing there by name is refused as before.
  assert.equal(result("echo x > ~/.zshrc"), "refuse");
  // The state and the folder of pi can lie elsewhere. Moving a folder around them moves them as well.
  for (const path of ["/made-up/around", "/made-up/other"]) {
    const verdict = judgeText(path, task);
    assert.ok(verdict && "ask" in verdict && verdict.near, path);
  }
});

test("own files: a git command that may do more than read does not count as reading", () => {
  const task: Work = { ...coder(), own: ownPlaces() };
  const place = "~/.config/dogr-pi-commander";
  for (const command of [`git grep -Omade-up x ${place}`, `git -c diff.external=made-up diff ${place}`, `git log -S ${place} --output=a.txt`, `git grep ${place} > "$F"`]) {
    assert.equal(outcome("bash", { command }, task), "refuse", command);
  }
});

test("own files: read-only git searches that name dgrm's folder are asked about, not refused", () => {
  const task: Work = { ...coder(), state: join(homedir(), ".local", "state", "dogr-pi-commander"), own: ownPlaces() };
  // With the switch off these only read and behaved as `ask` on main; they must not be refused.
  for (const command of ["git grep '~/.config/dogr-pi-commander'", "git log -S '~/.config/dogr-pi-commander'"]) {
    const verdict = judge("bash", { command }, task);
    assert.ok(verdict && "ask" in verdict && !verdict.near, command);
  }
});
