// Whether a process of this computer still runs. An agent or a commander that is gone holds nothing, whatever its files say.

import { spawnSync } from "node:child_process";

/** How much later than a note a process may seem to have started and still be its writer, in milliseconds: the clock may move. */
const START_SLACK = 60_000;

/** How long the start of a process is trusted before it is asked for again, in milliseconds. */
const START_KEEP = 30_000;

/** The starts of processes as `ps` last told them, by process id, so that looking every second does not start a program each time. */
const starts = new Map<number, { asked: number; started: number | undefined }>();

/**
 * Tells when a process started.
 *
 * @param pid - its id
 * @returns the time, or nothing when `ps` cannot say
 */
function startOf(pid: number): number | undefined {
  const known = starts.get(pid);
  if (known && Date.now() - known.asked < START_KEEP) return known.started;
  // The age of the process, as `[[days-]hours:]minutes:seconds`; macOS and Linux write it the same way.
  const text = spawnSync("ps", ["-o", "etime=", "-p", String(pid)], { encoding: "utf8", timeout: 5_000 }).stdout?.trim();
  const found = text ? /^(?:(\d+)-)?([\d:]+)$/.exec(text) : null;
  const age = found && found[2]!.split(":").reduce((sum, part) => sum * 60 + Number(part), 0) + Number(found[1] ?? 0) * 86_400;
  const started = typeof age === "number" ? Date.now() - age * 1000 : undefined;
  starts.set(pid, { asked: Date.now(), started });
  return started;
}

/**
 * Tells whether a process of this computer still runs.
 *
 * @param pid - its id
 * @param since - a time at which it ran, to tell it from a later process that got the same id; left out when the id alone has to do
 * @returns true when it does
 */
// TEST:crew.test.ts[process id], locks.test.ts[later process]
export function processRuns(pid: number, since?: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    // The process is there, but it belongs to another user.
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  if (since === undefined) return true;
  const started = startOf(pid);
  return started === undefined || started <= since + START_SLACK;
}
