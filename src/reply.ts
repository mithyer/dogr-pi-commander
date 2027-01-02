// Answers from the phone: the bridge behind the phone app (Collie) puts each one as a file into a folder next to `ask.json`. Everything here
// comes from outside. What is not exactly as described is refused and never guessed, and nothing may throw, block the window or stay behind.
// Whether an answer fits the question that is open is judged in phone.ts.

import { randomUUID } from "node:crypto";
import { type Dir, chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, opendirSync, readSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { chmod, lstat, readdir, rmdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { oneLine } from "./ui/talk.ts";

/** Marks a request and names its form. */
const SCHEMA = "dogr-pi-commander.reply/1";

/** The name of the folder. While it is there, answers are taken in. */
export const REPLIES = "replies";

/** The most bytes of a request. Four questions with the most own words fit, also in Chinese and with every character escaped. */
const LARGEST = 64 * 1024;

/** The most characters of own words, counted as JavaScript does (UTF-16). */
export const MOST_OWN = 2_000;

/** How old a request may be, in milliseconds: whoever wrote it was ended before it could be taken back. Both clocks are the same one. */
const OLDEST = 15_000;

/** The most requests that are taken in one go, and the most other files that are looked at. The rest waits for the next look, so that the
 * window goes on. */
const AT_ONCE = 32;

/** The most names that are read in one go. That costs little, so other files keep no request waiting. In a folder with more the next look
 * goes on where this one ended. */
const NAMES_AT_ONCE = 5_000;

/** The number of a request, which is the name of its file: a UUID in small letters. */
const REQUEST = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.json$/;

/**
 * What the name of the mark ends with that a request belongs to one side: to this window, which takes it in, or to its writer, who takes it
 * back. Only one can make it. To delete or to rename the request itself would not do: on APFS both can succeed at the same time.
 */
const MARK = ".taken";

/** What the name of a folder ends with that is being deleted. */
const GONE = ".gone";

/**
 * Why a request was refused.
 *
 * - `file`: no regular file of this user, or one that cannot be read
 * - `large`: too many bytes
 * - `schema`: another form than the one that is known here
 * - `invalid`: no JSON, a field that is missing, unknown or of the wrong type, or not exactly one thing to do
 * - `token`: written for another start of the commander
 * - `late`: too old, or from the future
 * - `closed`: the question is over; `closed` in `ask.json` says how
 * - `covered`: the question is still there, but another one is on top of it
 * - `unknown`: a question that was never written down, or one that was over long ago
 * - `computer`: it can only be answered at the computer
 * - `unfit`: the answer does not belong to the question, such as a number out of range
 * - `open`: no restart while something waits for an answer, because what was filled in would be lost
 * - `none`: no restart, because no newer version is installed
 */
export type Why = "file" | "large" | "schema" | "invalid" | "token" | "late" | "closed" | "covered" | "unknown" | "computer" | "unfit" | "open" | "none";

/** The answer to one question of a form, as it was sent. The options are named by their numbers. */
export interface Filled {
  question: string;
  chosen: number[];
  own?: string;
}

/** What a request wants of a question: a button, the answers of a form, or only that the time starts anew. */
export type Wish = { button: number } | { answers: Filled[] } | { touch: true };

/** A request whose form is right. `ask` is the id of the question; a restart is about none, and `renew` is the version that was offered. */
export type Reply = {
  /** When it was written, in milliseconds since 1970. */
  at: number;
  /** The token of the claim. */
  token: string;
} & ({ ask: string; wish: Wish } | { renew: string });

/** What a version begins with. */
const A_VERSION = /^\d+\.\d+\.\d+/;

/** Whether a value is an object with no other fields than these. */
function has(value: unknown, fields: string[]): value is Record<string, unknown> {
  return isObject(value) && Object.keys(value).every((key) => fields.includes(key));
}

/** Whether a value is an object and no list. */
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a value can be the number of an option or a button. */
const isNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** Whether a value is the answer to one question. */
function isFilled(value: unknown): value is Filled {
  if (!has(value, ["question", "chosen", "own"]) || typeof value.question !== "string") return false;
  return Array.isArray(value.chosen) && value.chosen.every(isNumber) && (!("own" in value) || typeof value.own === "string");
}

/** Finds out what a request wants; undefined unless it is exactly one thing. */
function wishOf({ button, answers, touch, ...others }: Record<string, unknown>): Wish | undefined {
  // The fields that every request has are four, so there is only one more.
  if (Object.keys(others).length !== 4) return undefined;
  const wishes: Wish[] = [
    ...(isNumber(button) ? [{ button }] : []),
    ...(Array.isArray(answers) && answers.every(isFilled) ? [{ answers }] : []),
    ...(touch === true ? [{ touch: true as const }] : []),
  ];
  return wishes.length === 1 && [button, answers, touch].filter((each) => each !== undefined).length === 1 ? wishes[0] : undefined;
}

/**
 * Reads the content of a request.
 *
 * @param bytes - the content
 * @returns the request, or why it is refused
 */
// TEST:reply.test.ts[content]
export function parseReply(bytes: Uint8Array): Reply | Why {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return "invalid";
  }
  if (!isObject(value) || typeof value.schema !== "string") return "invalid";
  // Before the fields: a later form may have others.
  if (value.schema !== SCHEMA) return "schema";
  const { at, token, ask, renew } = value;
  if (!Number.isSafeInteger(at) || typeof token !== "string") return "invalid";
  if ("renew" in value) {
    const fits = has(value, ["schema", "at", "token", "renew"]) && typeof renew === "string" && A_VERSION.test(renew);
    return fits ? { at: at as number, token, renew } : "invalid";
  }
  if (!has(value, ["schema", "at", "token", "ask", "button", "answers", "touch"])) return "invalid";
  const wish = wishOf(value);
  return wish && typeof ask === "string" ? { at: at as number, token, ask, wish } : "invalid";
}

/**
 * Makes own words from the phone safe: one line without control characters, so that they cannot pass for another line of the message.
 *
 * @param text - the words
 * @returns the line
 */
// TEST:phone.test.ts[own words]
export const ownWords = (text: string): string => oneLine(text.replace(/\p{Cs}/gu, "\ufffd"));

/** The folders that are being deleted, so that the next look does not begin with them once more. */
const going = new Set<string>();

/** Deletes whatever is there. A folder may hold much, so nobody waits for that. */
function discard(path: string): void {
  try {
    if (!lstatSync(path).isDirectory()) return rmSync(path, { force: true });
    // A name of its own: one that is made from the old one could be too long, or be there already.
    const gone = path.endsWith(GONE) ? path : join(dirname(path), `${randomUUID()}${GONE}`);
    if (going.has(gone)) return;
    if (gone !== path) renameSync(path, gone);
    going.add(gone);
    void removeFolder(gone)
      .catch(() => {})
      .finally(() => going.delete(gone));
  } catch {
    // It is gone, or the next look tries again.
  }
}

/** Deletes a folder with everything in it, also where its permissions are against that. Links are not followed. */
async function removeFolder(folder: string): Promise<void> {
  await chmod(folder, 0o700);
  for (const name of await readdir(folder)) {
    const path = join(folder, name);
    if ((await lstat(path)).isDirectory()) await removeFolder(path);
    else await unlink(path);
  }
  await rmdir(folder);
}

/** Lets this user delete what is in a folder. Links are not followed. */
// TEST:reply.test.ts[vanishes]
function unlock(folder: string): void {
  try {
    if (!lstatSync(folder).isDirectory()) return;
    chmodSync(folder, 0o700);
    for (const each of readdirSync(folder, { withFileTypes: true })) if (each.isDirectory()) unlock(join(folder, each.name));
  } catch {
    // It is gone by now, or it is not ours. The others go on.
  }
}

/** The folder with the requests. */
// TEST:reply.test.ts
export class Replies {
  readonly #folder: string;
  readonly #now: () => number;
  readonly #user: number | undefined;
  /** The folder while it is being read, when it holds more than one look reads. */
  #reading?: Dir;
  /** Where the next look begins among the files that are no requests, so that each of them has its turn. */
  #turn = 0;

  /**
   * @param place - the folder that holds `ask.json`
   * @param now - the clock; only tests give another
   * @param user - the number of the user whose files count; only tests give another
   */
  constructor(place: string, now = Date.now, user = process.getuid?.()) {
    this.#folder = join(place, REPLIES);
    this.#now = now;
    this.#user = user;
  }

  /** Makes the folder anew, without what was left for an earlier commander. */
  open(): void {
    this.remove();
    this.#make();
  }

  /** Takes the folder away with everything in it. Without it nobody can send an answer. */
  remove(): void {
    this.#stopReading();
    for (const prepare of [() => {}, () => unlock(this.#folder)]) {
      try {
        prepare();
        return rmSync(this.#folder, { recursive: true, force: true });
      } catch {
        // Once more after its permissions were changed. What stays then has the token of a claim that is over.
      }
    }
  }

  /** Makes the folder if it is not there, and sees to it that it is for this user alone, whatever the umask says. */
  #make(): void {
    try {
      mkdirSync(this.#folder, { mode: 0o700 });
    } catch {
      // It is there, or no phone can answer. The question can still be answered here.
    }
    try {
      const about = lstatSync(this.#folder);
      if (about.isDirectory() && (about.mode & 0o777) !== 0o700) chmodSync(this.#folder, 0o700);
    } catch {
      // As above.
    }
  }

  /** Forgets how far the folder was read. */
  #stopReading(): void {
    try {
      this.#reading?.closeSync();
    } catch {
      // Nothing more can be done about it.
    }
    this.#reading = undefined;
  }

  /**
   * Takes the requests that lie there and deletes them. Whoever wrote one takes it back in the same way: first the mark, then the request
   * is deleted, then the mark. Who has the mark and finds no request came too late. Nothing here throws, because a timer calls it.
   *
   * @returns the requests, the oldest first, those that are refused already before the others
   */
  // TEST:reply.test.ts[files, cannot be deleted, taken back]
  take(): { request: string; reply: Reply | Why }[] {
    const found: { request: string; reply: Reply | Why }[] = [];
    const { requests, others } = this.#names();
    this.#turn = others.length > AT_ONCE ? (this.#turn + AT_ONCE) % others.length : 0;
    for (const name of [...others.slice(this.#turn), ...others.slice(0, this.#turn)].slice(0, AT_ONCE)) this.#tidy(join(this.#folder, name), name);
    for (const request of requests) {
      const path = join(this.#folder, `${request}.json`);
      const mark = join(this.#folder, `${request}${MARK}`);
      try {
        writeFileSync(mark, "", { flag: "wx", mode: 0o600 });
      } catch {
        // It is being taken back. Or nothing can be written here, and then it is not taken.
        continue;
      }
      try {
        if (lstatSync(path, { throwIfNoEntry: false })) {
          const reply = this.#read(path);
          // An answer counts only once its file is gone: this throws when it stays. Else its writer could still take it back.
          if (typeof reply === "string") discard(path);
          else unlinkSync(path);
          found.push({ request, reply });
        }
      } catch {
        // Nobody knows what is there, or it cannot be deleted. Without the mark the next look tries again, and its writer can take it back.
      }
      discard(mark);
    }
    const at = ({ reply }: (typeof found)[number]) => (typeof reply === "string" ? 0 : reply.at);
    return found.sort((one, other) => at(one) - at(other));
  }

  /** What is in the folder: the numbers of the requests, not more than one look takes, and the names of everything else. */
  // TEST:reply.test.ts[whatever else, more than one look]
  #names(): { requests: string[]; others: string[] } {
    const requests: string[] = [];
    const others: string[] = [];
    try {
      const about = lstatSync(this.#folder);
      // A link would lead out of the folder of the commander.
      if (!about.isDirectory()) {
        this.open();
        return { requests, others };
      }
      if ((about.mode & 0o777) !== 0o700) this.#make();
      this.#reading ??= opendirSync(this.#folder, { bufferSize: 512 });
      while (requests.length < AT_ONCE && requests.length + others.length < NAMES_AT_ONCE) {
        const entry = this.#reading.readSync();
        if (!entry) {
          this.#stopReading();
          break;
        }
        const request = REQUEST.exec(entry.name)?.[1];
        if (request === undefined) others.push(entry.name);
        else requests.push(request);
      }
    } catch {
      this.#stopReading();
      this.#make();
    }
    return { requests, others };
  }

  /** Deletes what is no request. One that is still being written gets the time a request has, and so does a mark: by then its request is
   * too old. */
  #tidy(path: string, name: string): void {
    try {
      const isOver = name.endsWith(".json") || name.endsWith(GONE);
      if (isOver || Math.abs(this.#now() - lstatSync(path).mtimeMs) > OLDEST) discard(path);
    } catch {
      // It has its name by now, or it is gone.
    }
  }

  /** Reads a file that was taken. */
  #read(path: string): Reply | Why {
    let file: number | undefined;
    try {
      // Neither does it follow a link nor wait for the other end of a pipe.
      file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const about = fstatSync(file);
      if (!about.isFile() || (this.#user !== undefined && about.uid !== this.#user)) return "file";
      if (about.size > LARGEST) return "large";
      const bytes = Buffer.alloc(about.size);
      const reply = parseReply(bytes.subarray(0, readSync(file, bytes)));
      if (typeof reply === "string") return reply;
      return Math.abs(this.#now() - reply.at) > OLDEST ? "late" : reply;
    } catch {
      return "file";
    } finally {
      try {
        if (file !== undefined) closeSync(file);
      } catch {
        // It was read all the same.
      }
    }
  }
}
