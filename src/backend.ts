// Finds the backend this terminal lives in and runs `dgrs shell` against exactly that one.
//
// Take care: terminal ids are short (`t1`) and every backend counts from the start. Asking the connection that `dgrs use` made
// current could therefore answer about another terminal with the same id. The backend is always named by the socket that it put
// into this terminal's own environment.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/** The environment variables of a process. */
export type Env = Record<string, string | undefined>;

/** A kind of backend and the variables it uses. */
interface BackendKind {
  /** The name used in messages and in `DOGR_COMMANDER_BACKEND`. */
  name: string;
  /** The option of `dgrs shell` that chooses this kind. */
  flag: string;
  /** The variable with the id of the terminal a program runs in. */
  idVar: string;
  /** The variable with the socket of the backend that owns this terminal. */
  socketVar: string;
  /** The variable through which `dgrs` is told which socket to use. */
  overrideVar: string;
}

/** The backends that can hold a commander. Rex has no labels and no documents, so it is not one of them. */
const KINDS: BackendKind[] = [
  {
    name: "herdr",
    flag: "--herdr",
    idVar: "HC_TERMINAL_ID",
    socketVar: "HC_TERMINAL_SOCKET",
    overrideVar: "HC_SOCKET",
  },
  {
    name: "dogr-backend",
    flag: "--dogr-backend",
    idVar: "DGRN_TERMINAL_ID",
    socketVar: "DGRN_TERMINAL_SOCKET",
    overrideVar: "DGRN_SOCKET",
  },
];

/** Where this process runs. */
export interface Location {
  /** The kind of the backend, for messages. */
  backend: string;
  /** The option of `dgrs shell` for this backend. */
  flag: string;
  /** The id of this process's own terminal. */
  terminal: string;
  /** Variables that point `dgrs` at the backend of this terminal. */
  env: Env;
}

/**
 * Finds out which terminal of which backend this process runs in.
 *
 * @param env - the environment of the process
 * @returns the terminal and how to reach its backend
 * @throws Error when the process is in no terminal of a known backend, or when two backends claim it
 */
// TEST:backend.test.ts[locate]
export function locate(env: Env): Location {
  const wanted = env.DOGR_COMMANDER_BACKEND;
  const found = KINDS.filter((kind) => env[kind.idVar] && env[kind.socketVar] && (!wanted || kind.name === wanted));
  const kind = found[0];
  if (!kind) {
    throw new Error("This is not a terminal of herdr-core or dogr-backend. Start the commander in a pane of Dogr Desktop.");
  }
  if (found.length > 1) {
    // One backend was started from inside a terminal of the other, so the variables of both are here.
    throw new Error(
      `Two backends claim this terminal. Set DOGR_COMMANDER_BACKEND to ${found.map((k) => k.name).join(" or ")}.`,
    );
  }
  return {
    backend: kind.name,
    flag: kind.flag,
    terminal: env[kind.idVar]!,
    env: { [kind.overrideVar]: env[kind.socketVar] },
  };
}

/**
 * Finds the `dgrs` program: `DOGR_DGRS`, then `PATH`, then the copy that Dogr Desktop keeps on macOS.
 *
 * @param env - the environment of the process
 * @param exists - tells whether a file exists; replaced in tests
 * @returns the path of the program
 * @throws Error when there is none
 */
// TEST:backend.test.ts[findDgrs]
export function findDgrs(env: Env, exists: (path: string) => boolean = existsSync): string {
  if (env.DOGR_DGRS) return env.DOGR_DGRS;
  const home = env.HOME ?? homedir();
  const places = (env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .map((folder) => join(folder, "dgrs"));
  places.push(join(home, "Library", "Application Support", "dev.dogr.desktop", "bin", "dgrs"));
  const path = places.find(exists);
  if (!path) throw new Error("dgrs was not found. Install Dogr Desktop, or set DOGR_DGRS to the path of dgrs.");
  return path;
}

/** A command of `dgrs` that failed. */
export class DgrsError extends Error {
  /** The kind that dgrs named (`conflict`, ...), or `failed` when it named none. */
  readonly kind: string;

  /**
   * @param kind - the kind of the failure
   * @param message - what went wrong, for a person
   */
  constructor(kind: string, message: string) {
    super(message);
    this.name = "DgrsError";
    this.kind = kind;
  }
}

/** Runs one `dgrs shell` command and returns the JSON it printed. It may take `limit` seconds, 15 when none is given. */
export type RunDgrs = (args: string[], limit?: number) => Promise<unknown>;

/**
 * Makes the function that runs `dgrs shell` commands against the backend of this terminal.
 * Only `src/scope.ts` may use it: `dgrs` itself does not keep a command inside a space.
 *
 * @param program - the path of `dgrs`
 * @param location - the terminal and its backend
 * @param env - the environment the command starts with
 * @returns the function; it rejects with a {@link DgrsError}
 */
// TEST:backend.test.ts[dgrsRunner]
export function dgrsRunner(program: string, location: Location, env: Env): RunDgrs {
  return (args, limit = 15) =>
    new Promise((resolve, reject) => {
      const options = { env: { ...env, ...location.env }, timeout: limit * 1_000, maxBuffer: 32 * 1024 * 1024 };
      // Behind `--` stand the words of another program, so the backend is named in front of it.
      const end = args.includes("--") ? args.indexOf("--") : args.length;
      const words = ["shell", ...args.slice(0, end), location.flag, ...args.slice(end)];
      execFile(program, words, options, (error, stdout, stderr) => {
        let answer: any;
        try {
          answer = JSON.parse(stdout);
        } catch {
          answer = undefined;
        }
        // A refused command still prints JSON that names the kind, so that is looked at before the exit status.
        if (answer?.ok === false) {
          reject(new DgrsError(answer.error?.kind ?? "failed", answer.error?.message ?? "dgrs refused the command"));
        } else if (answer?.ok !== true && (error || answer === undefined)) {
          // With `ok: true` the exit status belongs to the program that `exec` ran, for example git in a folder without a repository.
          reject(new DgrsError("failed", stderr.trim() || error?.message || "dgrs printed no JSON"));
        } else {
          resolve(answer);
        }
      });
    });
}
