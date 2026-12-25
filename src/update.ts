// `dgrm update`: looks for the newest version tag and lets the install.sh of that tag put it beside the present one.

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readlinkSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isNewer, versionOf } from "./version.ts";

/** The list of all branches and tags, as git itself asks for it. Unlike GitHub's API it has no hourly limit, and it needs no git here. */
const REFS = "https://github.com/mithyer/dogr-pi-commander/info/refs?service=git-upload-pack";

/** Where the files of a tag are. */
const FILES = "https://raw.githubusercontent.com/mithyer/dogr-pi-commander";

/**
 * Downloads a text. curl does it, as for install.sh, so that both follow the same proxy settings.
 *
 * @param url - its address
 * @param env - the environment
 * @returns the whole text
 * @throws Error when it cannot be had
 */
function download(url: string, env: NodeJS.ProcessEnv): string {
  const got = spawnSync("curl", ["-fsSL", "--max-time", "30", url], { encoding: "utf8", env });
  if (got.error) throw new Error(`curl cannot be started: ${got.error.message}`);
  if (got.status !== 0) throw new Error(`The download of ${url} failed: ${got.stderr.trim() || `curl ended with ${got.status}`}`);
  return got.stdout;
}

/**
 * Finds the newest version among the tags. Only `v1.2.3` counts, so a tag for a trial is never offered.
 *
 * @param refs - the list of branches and tags
 * @returns the version without the `v`, or undefined when there is none
 */
// TEST:install.test.ts[newest tag]
export function newestTag(refs: string): string | undefined {
  const versions = [...refs.matchAll(/ refs\/tags\/v(\d+\.\d+\.\d+)(?:\^\{\})?$/gm)].map((found) => found[1]!);
  return versions.reduce<string | undefined>((best, version) => (!best || isNewer(version, best) ? version : best), undefined);
}

/**
 * Updates the installed program when a newer version is tagged. Commanders that run keep their files and offer the restart themselves.
 *
 * @param env - the environment
 * @param started - the path this program was started as; the link `dgrm` when it was installed
 * @param root - the folder of the running version
 * @returns the exit status
 * @throws Error when install.sh did not make this copy, or when a download fails
 */
// TEST:install.test.ts[update]
export function update(env: NodeJS.ProcessEnv, started = process.argv[1] ?? "", root = fileURLToPath(new URL("..", import.meta.url))): number {
  // install.sh compares the link with the path it wrote, so the folder is named as there and not with its links resolved.
  const program = lstatSync(started, { throwIfNoEntry: false })?.isSymbolicLink() ? resolve(dirname(started), readlinkSync(started)) : started;
  const home = program.endsWith("/current/bin/dgrm.js") ? resolve(program, "../../..") : dirname(root);
  if (!existsSync(join(home, "current"))) {
    throw new Error(`install.sh did not install this copy, so it is not updated from here. In a clone use "git pull" and "npm install --omit=dev --ignore-scripts": ${root}`);
  }
  const installed = versionOf(join(home, "current")) ?? "0.0.0";
  const version = newestTag(download(REFS, env));
  if (!version) throw new Error("No published version was found.");
  if (!isNewer(version, installed)) {
    process.stdout.write(`dgrm ${installed} is up to date.\n`);
    return 0;
  }
  process.stdout.write(`Updating dgrm ${installed} to ${version}.\n`);
  // The script of that tag and not the one that is here: only that one knows what the new version needs. It is run once it is whole.
  const script = download(`${FILES}/v${version}/install.sh`, env);
  // An installation in other places than the usual ones stays there.
  const places = { DGRM_HOME: home, ...(basename(started) === "dgrm" ? { DGRM_BIN: dirname(started) } : {}) };
  const done = spawnSync("sh", ["-c", script, "install.sh", `v${version}`], { stdio: ["ignore", "inherit", "inherit"], env: { ...env, ...places } });
  if (done.error) throw done.error;
  if (done.status === 0) process.stdout.write('A commander that runs goes on with it after "Restart dgrm" (Ctrl+R) in its window.\n');
  return done.status ?? 1;
}
