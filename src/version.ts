// Which version runs and which one is installed. install.sh gives every version a folder of its own and points the link `current` beside
// them at the newest, so a commander keeps the files it was started with until it restarts.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The folder this program runs from. Node.js resolves links, so it is the folder of one version and never `current`. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The link to the installed version, beside the folders of the versions. */
const CURRENT = "current";

/** The folder inside a version with one file for each process that uses it: named after its id, with the time as the content. */
const USERS = "users";

/** The file inside a version whose commander has answered once. Only such a version is worth going back to. */
const WORKED = "worked";

/**
 * Reads the version of a copy of this program.
 *
 * @param folder - the folder of the copy
 * @returns the version, or undefined when there is no copy or its package.json cannot be read
 */
// TEST:version.test.ts[versionOf]
export function versionOf(folder: string): string | undefined {
  try {
    const { version } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    return typeof version === "string" ? version : undefined;
  } catch {
    // An installation may be changing at this moment; the next look finds it.
    return undefined;
  }
}

/** The version that runs. */
export const VERSION = versionOf(ROOT) ?? "unknown";

/**
 * Tells where install.sh put this program.
 *
 * @param root - the folder of the running version
 * @returns the folder with every version; undefined for a copy that install.sh did not make
 */
// TEST:version.test.ts[startProgram]
export const installedIn = (root = ROOT): string | undefined => (existsSync(join(dirname(root), CURRENT)) ? dirname(root) : undefined);

/**
 * Compares two versions by their three numbers.
 *
 * @param one - a version such as `0.2.0`
 * @param other - another one
 * @returns whether the first is newer; false when one of them is no version
 */
// TEST:version.test.ts[isNewer]
export function isNewer(one: string, other: string): boolean {
  const read = (text: string) => text.match(/^(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number);
  const [first, second] = [read(one), read(other)];
  if (!first || !second) return false;
  const differs = first.findIndex((part, at) => part !== second[at]);
  return differs >= 0 && first[differs]! > second[differs]!;
}

/**
 * Looks for an installed version that is newer than a running one. It only reads a file, so it can be asked again and again.
 *
 * @param root - the folder of the running version
 * @returns the newer version; undefined when there is none, and for a copy that install.sh did not make
 */
// TEST:version.test.ts[newerInstalled]
export function newerInstalled(root = ROOT): string | undefined {
  const [installed, own] = [versionOf(join(dirname(root), CURRENT)), versionOf(root)];
  return installed && own && isNewer(installed, own) ? installed : undefined;
}

/**
 * Names the program to start this commander with again. The path through `current` stays right after an update, while the folder of the
 * running version is removed at some time.
 *
 * @param root - the folder of the running version
 * @returns the path of `dgrm.js`
 */
// TEST:version.test.ts[startProgram]
export function startProgram(root = ROOT): string {
  const installed = join(dirname(root), CURRENT, "bin", "dgrm.js");
  return existsSync(installed) ? installed : join(root, "bin", "dgrm.js");
}

/**
 * Notes that this process uses the running version, so that its files stay while it runs. The names of processes do not tell it: pi
 * replaces its own. A copy that install.sh did not make is never removed, so nothing is noted there.
 *
 * @param root - the folder of the running version
 * @returns takes the note back
 */
// TEST:version.test.ts[removeUnused]
export function useVersion(root = ROOT): () => void {
  const note = join(root, USERS, String(process.pid));
  try {
    if (existsSync(join(dirname(root), CURRENT))) {
      mkdirSync(dirname(note), { recursive: true });
      writeFileSync(note, String(Date.now()));
    }
  } catch {
    // Without the note the files may go too early, which is no reason not to work now.
  }
  return () => rmSync(note, { force: true });
}

/**
 * Takes back the note of another process that has ended and could not do it itself.
 *
 * @param pid - the id of the process
 * @param root - the folder of the running version
 */
// TEST:probe.test.ts[check: the real pi]
export const forgetUser = (pid: number, root = ROOT): void => rmSync(join(root, USERS, String(pid)), { force: true });

/**
 * Finds the version to go back to: the newest older one whose commander has answered once. Versions up to 0.9.48 did not note that, so
 * without such a note it is the newest older one.
 *
 * @param than - the version it has to be older than
 * @param home - the folder with every version
 * @returns the folder of that version, or undefined when there is none
 */
// TEST:version.test.ts[versionBefore]
export function versionBefore(than = VERSION, home = dirname(ROOT)): string | undefined {
  if (!existsSync(join(home, CURRENT))) return undefined;
  // install.sh adds a number when the same version is installed beside one that is in use.
  const again = (name: string) => Number(name.split("-")[1] ?? 1);
  const older = readdirSync(home)
    .filter((name) => isNewer(than, name))
    .sort((one, other) => (isNewer(one, other) ? -1 : isNewer(other, one) ? 1 : again(other) - again(one)));
  const found = older.find((name) => existsSync(join(home, name, WORKED))) ?? older[0];
  return found && join(home, found);
}

/**
 * Notes that the commander of the running version has answered, see {@link versionBefore}.
 *
 * @param root - the folder of the running version
 */
// TEST:version.test.ts[versionBefore]
export function noteWorks(root = ROOT): void {
  try {
    if (existsSync(join(dirname(root), CURRENT))) writeFileSync(join(root, WORKED), "");
  } catch {
    // Then the newest older version is the one to go back to.
  }
}

/**
 * Removes the versions that are older than the installed one and that nobody uses any more. The one to go back to always stays.
 *
 * @param runs - tells whether a process that ran at a time still runs
 * @param root - the folder of the running version
 */
// TEST:version.test.ts[removeUnused]
export function removeUnused(runs: (pid: number, since: number) => boolean, root = ROOT): void {
  const home = dirname(root);
  const installed = versionOf(join(home, CURRENT));
  if (!installed) return;
  try {
    const before = versionBefore(installed, home);
    for (const version of readdirSync(home)) {
      // A newer one than the installed one is just being put there.
      if (!isNewer(installed, version) || join(home, version) === before) continue;
      const users = join(home, version, USERS);
      const inUse = (existsSync(users) ? readdirSync(users) : []).some((pid) => runs(Number(pid), Number(readFileSync(join(users, pid), "utf8"))));
      if (!inUse) rmSync(join(home, version), { recursive: true, force: true });
    }
  } catch {
    // Another commander may be at it, too. What is left goes the next time.
  }
}
