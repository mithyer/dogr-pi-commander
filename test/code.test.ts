// Which commands code in Python and JavaScript starts, as far as they are written out in the call.

import assert from "node:assert/strict";
import { test } from "node:test";
import { type Language, languageOf, startedCommands } from "../src/code.ts";

/** The commands that a code starts. */
const commands = (code: string, language: Language = "python") => startedCommands(code, language).map(({ command }) => command);

test("language: programs with a version and languages by their names, and no others", () => {
  for (const name of ["python", "python3", "python3.12", "pypy3"]) assert.equal(languageOf(name), "python", name);
  for (const name of ["javascript", "typescript", "node", "bun", "deno", "tsx", "ts-node"]) assert.equal(languageOf(name), "javascript", name);
  for (const name of ["ruby", "shell", "python-config", "nodemon", "", "constructor"]) assert.equal(languageOf(name), undefined, name);
});

test("calls: a command is read as a text or as a list of words, up to what is not written out", () => {
  const python: [string, string[]][] = [
    ['import os\nos.system("git push")', ["git push"]],
    ["os . popen ( 'git log', 'r' )", ["git log"]],
    ['import subprocess as sp\nsp.run(["git", "push"], check=True)', ["'git' 'push'"]],
    ['import subprocess\nsubprocess.run(\n    # a comment (with a bracket\n    args=[\n        "git",  # one\n        "push",\n    ],\n)', ["'git' 'push'"]],
    ['from subprocess import run\nrun(("git", "push"))', ["'git' 'push'"]],
    ['subprocess.check_output(shlex.split("git push"))', ["git push"]],
    ['subprocess.getoutput("git " "push")', ["git push"]],
    ['os.system("git " + "push")', ["git push"]],
    ['os.system("""\ngit push\n""")', ["\ngit push\n"]],
    ["os.system(r'grep \\d a')", ["grep \\d a"]],
    ["os.system('echo \\'a\\'')", ["echo 'a'"]],
    ['asyncio.create_subprocess_exec("git", "push", stdout=PIPE)', ["'git' 'push'"]],
    ['asyncio.create_subprocess_shell("git push")', ["git push"]],
    // What touches the part that is missing could be half a word.
    ['os.system(f"git push {remote}")', ["git push "]],
    ['os.system(f"rm -rf /tmp/{name}")', ["rm -rf "]],
    ['os.system(f"echo {{}} a{b}")', ["echo {} "]],
    ['os.system("git push " + remote)', ["git push "]],
    ['subprocess.run(["git", "-C", folder, "push"])', ["'git' '-C'"]],
    ['subprocess.run(["git", *more])', ["git"]],
    ['subprocess.run(["bash", "-c", "it\'s"])', ["'bash' '-c' 'it'\\''s'"]],
  ];
  for (const [code, expected] of python) assert.deepEqual(commands(code), expected, code);
  const javascript: [string, string[]][] = [
    ['const { execSync } = require("child_process");\nexecSync("git push", { stdio: "inherit" })', ["git push"]],
    ['import { spawnSync } from "node:child_process";\nspawnSync("git", ["push"] as const)', ["'git' 'push'"]],
    ['child_process.exec("git push", (error) => {})', ["git push"]],
    ['execFile("git", /* one */ ["push"], // two\n done)', ["'git' 'push'"]],
    ['spawn("git push", { shell: true })', ["git push"]],
    ['spawn("git push", ["--tags"], { shell: true })', ["git push --tags"]],
    ["execSync(`git push`)", ["git push"]],
    ["execSync(`git push ${remote}`)", ["git push "]],
    ["execSync('git ' + 'push')", ["git push"]],
  ];
  for (const [code, expected] of javascript) assert.deepEqual(commands(code, "javascript"), expected, code);
  // Nothing before a call can hide it: no pattern, no apostrophe and no open quote.
  const before = ["const a = /['\"`]/g.test(b) ? 1 / 2 : 3;", "// don't", "const c = `${d.map((e) => `'${e}`)}`;", "/* ` */"].join("\n");
  assert.deepEqual(commands(`${before}\nexecSync("git push")`, "javascript"), ["git push"]);
  assert.deepEqual(commands("# don't\na = f\"{b['c']!r:>{d}}\"\nos.system('git push')"), ["git push"]);
});

test("halves: what is written out of a word is told apart from the command", () => {
  const begun = (code: string, language: Language = "python") => startedCommands(code, language).map((each) => [each.command, each.begun]);
  assert.deepEqual(begun('os.system(f"cat ~/.ssh/{key}")'), [["cat ", "cat ~/.ssh/"]]);
  assert.deepEqual(begun('os.system("cat ~/.ssh/" + key)'), [["cat ", "cat ~/.ssh/"]]);
  assert.deepEqual(begun('import subprocess\nsubprocess.run(["bash", "-c", f"git push {remote}"])'), [["'bash' '-c' 'git push '", "git push "]]);
  assert.deepEqual(begun('import subprocess\nsubprocess.run(["rm", "-rf", f"build/{name}"])'), [["'rm' '-rf'", undefined]]);
  assert.deepEqual(begun("spawn('sh', ['-c', `git push ${remote}`])", "javascript"), [["'sh' '-c' 'git push '", "git push "]]);
});

test("parameters: the command is found behind others, and what follows a text for a shell is none of its words", () => {
  const python: [string, string[]][] = [
    ['os.popen("env", "r")', ["env"]],
    ['import subprocess\nsubprocess.run(check=True, args=["git", "push"])', ["'git' 'push'"]],
    ['import subprocess\nsubprocess.run(shell=True, args="git push")', ["git push"]],
    ["import subprocess\nsubprocess.run(check=True)\nargs = ['git', 'push']", []],
  ];
  for (const [code, expected] of python) assert.deepEqual(commands(code), expected, code);
  for (const before of ["/* x */ cp.", "/* x */cp.", "1/cp.", "cp/* x */.", "/* x */"]) {
    assert.deepEqual(commands(`import * as cp from "child_process";\n${before}exec("git push")`, "javascript"), ["git push"], before);
  }
  assert.deepEqual(commands('1/cp.execSync("git push")', "javascript"), ["git push"]);
});

test("no calls: other functions of the same name, and a command that is not written out", () => {
  for (const code of ["platform.system()", "subprocess.run(command)", 'app.run("git push")', 'system = "git push"', "os.system(f'{program} push')", 'my_system("git push")', 'os.system("git push']) {
    assert.deepEqual(commands(code), [], code);
  }
  for (const code of ["/x/.exec(text)", 'import "child_process";\n/git/g.exec("git push")', 'pattern.exec("git push")', "spawn(program, ['push'])", 'respawn("git push")']) {
    assert.deepEqual(commands(code, "javascript"), [], code);
  }
});

test("folder: a command may run in another one when the call or the code names one", () => {
  const moved = (code: string, language: Language = "python") => startedCommands(code, language).map((each) => each.moved);
  assert.deepEqual(moved('import subprocess\nsubprocess.run(["ls"], env={"A": ")"}, cwd=folder)\nsubprocess.run(["ls"])'), [true, false]);
  assert.deepEqual(moved('execSync("ls", { cwd });\nexecSync("ls");', "javascript"), [true, false]);
  // A bracket in a comment does not end the call.
  assert.deepEqual(moved('import subprocess\nsubprocess.run(["ls"],  # a) b\n  cwd=folder)'), [true]);
  assert.deepEqual(moved('execSync("ls", // a) don\'t\n /* ) */ { cwd })', "javascript"), [true]);
  assert.deepEqual(moved('os.chdir(folder)\nos.system("ls")'), [true]);
});
