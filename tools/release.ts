// Checks whether the commit that is checked out can be released, and with `--push` releases it.
//
//   node tools/release.ts          checks only: nothing is tagged, pushed or changed
//   node tools/release.ts --push   checks, then tags the commit and pushes it and the tag together
//
// A tag reaches everybody, so everything that can be found out before is found out here. The first thing that does not fit ends it.
// The packages come over the network; no model is called and the installed dgrm of the user is not touched.
// TEST:release.test.ts

import { type SpawnSyncOptions, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { NEWEST_PI } from "../src/launch.ts";
import { newestTag } from "../src/update.ts";
import { isNewer } from "../src/version.ts";

/** The package of pi. */
const PI = "@earendil-works/pi-coding-agent";

/** What went into the release. */
interface Checked {
  /** The commit that was checked. */
  commit: string;
  /** Its version, without the `v`. */
  version: string;
}

/**
 * Runs a program and shows what it says.
 *
 * @param program - the program
 * @param args - its arguments
 * @param options - where and with what environment it runs
 * @throws Error when it fails
 */
function run(program: string, args: string[], options: SpawnSyncOptions = {}): void {
  const done = spawnSync(program, args, { stdio: "inherit", ...options });
  if (done.error) throw done.error;
  if (done.status !== 0) throw new Error(`"${[program, ...args].join(" ")}" failed.`);
}

/**
 * Runs a program and takes what it says.
 *
 * @param program - the program
 * @param args - its arguments
 * @param cwd - the folder it runs in
 * @returns what it printed, without the space around it
 * @throws Error when it fails
 */
function ask(program: string, args: string[], cwd?: string): string {
  const done = spawnSync(program, args, { cwd, encoding: "utf8" });
  if (done.error) throw done.error;
  if (done.status !== 0) throw new Error(`"${[program, ...args].join(" ")}" failed: ${done.stderr.trim()}`);
  return done.stdout.trim();
}

/** @param what - the step that begins, for the person who watches */
const step = (what: string) => process.stdout.write(`\n== ${what}\n`);

/**
 * Makes sure that nothing is changed or new in the folder, because only what is committed is released.
 *
 * @param root - the repository
 * @throws Error when something is
 */
function requireClean(root: string): void {
  const changes = ask("git", ["status", "--porcelain"], root);
  if (changes) throw new Error(`There are changes that are not committed:\n${changes}`);
}

/**
 * Looks at the commit, its version and what the remote has.
 *
 * @param root - the repository
 * @param push - whether it is to be released, which only happens from `main`
 * @returns the commit and its version
 * @throws Error when it cannot be released
 */
function place(root: string, push: boolean): Checked {
  requireClean(root);
  const branch = ask("git", ["rev-parse", "--abbrev-ref", "HEAD"], root);
  if (push && branch !== "main") throw new Error(`Only main is released, but ${branch} is checked out.`);
  const commit = ask("git", ["rev-parse", "HEAD"], root);
  const refs = ask("git", ["ls-remote", "origin"], root).replaceAll("\t", " ");
  const main = refs.match(/^(\w+) refs\/heads\/main$/m)?.[1];
  // Otherwise the push would be refused, or what is checked here is not what main becomes.
  if (main && spawnSync("git", ["merge-base", "--is-ancestor", main, commit], { cwd: root }).status !== 0) {
    throw new Error("The main of origin has commits that are not in here. Fetch and merge them first.");
  }
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const newest = newestTag(refs);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`"${version}" is not a version.`);
  if (newest && !isNewer(version, newest)) throw new Error(`Version ${version} is not above the highest tag, v${newest}. Raise it in package.json.`);
  return { commit, version };
}

/**
 * Installs the commit as a user would, in a folder of its own, and has it checked with two versions of pi.
 *
 * @param root - the repository
 * @param dir - an empty folder
 * @param checked - what is to be released
 * @param env - the environment for the tests
 * @throws Error when it does not work
 */
function tryOut(root: string, dir: string, { commit, version }: Checked, env: NodeJS.ProcessEnv): void {
  step("A clean installation");
  const [archive, home, bin] = [join(dir, "dgrm.tar.gz"), join(dir, "program"), join(dir, "bin")];
  run("git", ["archive", "--format=tar.gz", "--prefix=dgrm/", "-o", archive, commit], { cwd: root });
  run("sh", [join(root, "install.sh"), `v${version}`], { env: { ...env, DGRM_HOME: home, DGRM_BIN: bin, DGRM_ARCHIVE: pathToFileURL(archive).href } });
  const own = join(dir, "home");
  mkdirSync(own);
  const program = join(bin, "dgrm");
  const told = ask(program, ["--version"]);
  if (told !== `dgrm ${version}`) throw new Error(`The installed program calls itself "${told}".`);
  const check = (pi: string) => run(program, ["--check"], { env: { ...env, HOME: own, DOGR_PI: pi } });
  check(join(root, "node_modules/.bin/pi"));

  step("The newest pi");
  const place = join(dir, "pi");
  run("npm", ["install", "--prefix", place, "--ignore-scripts", "--no-audit", "--no-fund", `${PI}@latest`], { env });
  const pi = join(place, "node_modules/.bin/pi");
  const newest = ask(pi, ["--version"]);
  process.stdout.write(`pi ${newest}\n`);
  check(pi);
  run(process.execPath, ["--test", "--test-timeout=120000", "--test-force-exit", "test/worker.test.ts"], { cwd: root, env: { ...env, DGRM_TEST_PI: pi } });
  // It does not stop the release: until then the window only tells the user that nobody tried this pi.
  if (isNewer(newest, NEWEST_PI)) process.stdout.write(`\npi ${newest} passed. NEWEST_PI in src/launch.ts still says ${NEWEST_PI} and can be raised.\n`);
}

/**
 * Tags the commit and pushes it as `main` together with the tag: either both arrive or none.
 *
 * @param root - the repository
 * @param checked - what was checked
 * @throws Error when it is refused; then the tag is gone here, too
 */
function release(root: string, { commit, version }: Checked): void {
  const tag = `v${version}`;
  run("git", ["tag", tag, commit], { cwd: root });
  try {
    run("git", ["push", "--atomic", "origin", `${commit}:refs/heads/main`, `refs/tags/${tag}`], { cwd: root });
  } catch (error) {
    run("git", ["tag", "-d", tag], { cwd: root });
    throw error;
  }
}

/**
 * Does the whole job.
 *
 * @param args - the options from the command line
 * @throws Error for the first thing that does not fit
 */
function main(args: string[]): void {
  const push = args[0] === "--push";
  if (args.length > (push ? 1 : 0)) throw new Error("Usage: node tools/release.ts [--push]");
  const root = ask("git", ["rev-parse", "--show-toplevel"]);
  // Tests compare colors, which the first two switch off. The terminal of an agent has them set. The third would have the worker tests
  // run with another pi than that of node_modules.
  const { NO_COLOR: _none, FORCE_COLOR: _forced, DGRM_TEST_PI: _pi, ...env } = process.env;
  step("The commit");
  const checked = place(root, push);
  process.stdout.write(`${checked.version} at ${checked.commit}\n`);
  step("English");
  run("python3", [join(root, "tools/check-english.py"), "--all"], { cwd: root });
  step("Types");
  run("npm", ["run", "check"], { cwd: root, env });
  step("Tests");
  run("npm", ["test"], { cwd: root, env });
  const dir = mkdtempSync(join(tmpdir(), "dgrm-release-"));
  try {
    tryOut(root, dir, checked, env);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  // Somebody may have worked here meanwhile.
  requireClean(root);
  if (ask("git", ["rev-parse", "HEAD"], root) !== checked.commit) throw new Error("Another commit is checked out by now.");
  if (push) release(root, checked);
  const files = ask("git", ["rev-parse", `${checked.commit}^{tree}`], root);
  process.stdout.write(
    push
      ? `\nReleased v${checked.version}.\n`
      : `\nEverything passed for ${checked.version}. Nothing was tagged or pushed.\nThis counts for commit ${checked.commit}, and for a merge of it with the same files (tree ${files}).\n`,
  );
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`\nNot released: ${(error as Error).message}\n`);
  process.exitCode = 1;
}
