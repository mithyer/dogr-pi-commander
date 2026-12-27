// Keeps a space to one commander. The claims are a document of the backend: writing it names the version that was read, so of two
// commanders that start at the same moment only one can win. All spaces of a machine share one document, because Dogr Desktop follows
// documents by a fixed name and shows from this one which spaces have a commander. Changing its form means changing the reader there
// (crates/dogr-app/src/commander.rs).

import { DgrsError } from "./backend.ts";

/** Marks the document as ours and names its form. */
const SCHEMA = "dogr-pi-commander.claims/1";

/** How often a write is tried again after somebody else wrote in between: commanders of other spaces write the same document. */
const ROUNDS = 5;

/** Who holds a space. */
export interface Claim {
  /** The id of the commander's terminal. */
  terminal: string;
  /** The process id of the start command. */
  pid: number;
  /**
   * A random text that tells this claim from every other, also from one of the same terminal. The extension compares it to see that
   * the start command claimed the space for it. It is not a secret: whoever reads the documents of the backend can read it.
   */
  token: string;
  /** When the space was claimed, in milliseconds since 1970. */
  since: number;
  /**
   * The folder where this commander writes its open question for the phone (`ask.json`, see phone.ts), without links in its path. A
   * reader cannot work it out: the backend can give its terminals another state folder. It is missing in a claim of a version before,
   * without a window, and when the folder cannot be used.
   */
  folder?: string;
}

/** The document that holds the claims, seen from one space. */
export interface ClaimDoc {
  /** The id of that space. */
  space: string;
  /** Reads the document. Version 0 means that it was never written. */
  get(): Promise<{ version: number; value: unknown }>;
  /** Writes the document; rejects with the kind `conflict` when somebody wrote it after `version`. */
  set(version: number, value: unknown): Promise<void>;
}

/** The space has a commander that is still running. */
export class SpaceTaken extends Error {
  /** @param holder - the claim that is in the way */
  constructor(holder: Claim) {
    super(`This space already has a commander, in terminal ${holder.terminal}.`);
    this.name = "SpaceTaken";
  }
}

/** The claims of all spaces, by the id of the space. */
type Claims = Record<string, Claim>;

/**
 * Reads the value of the document.
 *
 * @param value - what the backend returned
 * @returns the claims
 * @throws Error when the document has a form this version does not know; it is never overwritten then
 */
function readClaims(value: any): Claims {
  if (value === null || value === undefined) return {};
  if (value.schema !== SCHEMA) throw new Error("The claims of this machine were written by another version of the commander.");
  return value.spaces ?? {};
}

/**
 * Changes the claims. When somebody else wrote in between, the change is made again on what is there then.
 *
 * @param doc - the document
 * @param change - gets the present claims and returns the new ones, or undefined when there is nothing to write
 */
async function update(doc: ClaimDoc, change: (claims: Claims) => Promise<Claims | undefined>): Promise<void> {
  for (let round = 0; round < ROUNDS; round++) {
    const { version, value } = await doc.get();
    const spaces = await change(readClaims(value));
    if (!spaces) return;
    try {
      return await doc.set(version, { schema: SCHEMA, spaces });
    } catch (error) {
      if (!(error instanceof DgrsError && error.kind === "conflict")) throw error;
    }
  }
  throw new Error("The claims of this machine keep changing. Try again.");
}

/**
 * Claims the space. A claim whose commander is gone is taken over; those of other spaces are cleared away, so that they do not pile up.
 *
 * @param doc - the document
 * @param mine - the claim to write
 * @param isAlive - tells whether the commander of an older claim still runs
 * @throws SpaceTaken when another commander holds the space
 */
// TEST:claim.test.ts[claimSpace]
export async function claimSpace(doc: ClaimDoc, mine: Claim, isAlive: (holder: Claim) => Promise<boolean>): Promise<void> {
  await update(doc, async (claims) => {
    const alive: Claims = {};
    for (const [space, holder] of Object.entries(claims)) if (await isAlive(holder)) alive[space] = holder;
    const holder = alive[doc.space];
    if (holder) throw new SpaceTaken(holder);
    return { ...alive, [doc.space]: mine };
  });
}

/**
 * Tells whether the space is held with this token.
 *
 * @param doc - the document
 * @param token - the token of the commander that asks
 * @returns true when it holds the space
 */
// TEST:claim.test.ts[holdsSpace]
export async function holdsSpace(doc: ClaimDoc, token: string): Promise<boolean> {
  return readClaims((await doc.get()).value)[doc.space]?.token === token;
}

/**
 * Gives the space back. Does nothing when somebody else holds it by now.
 *
 * @param doc - the document
 * @param token - the token of the commander that leaves
 */
// TEST:claim.test.ts[releaseSpace]
export async function releaseSpace(doc: ClaimDoc, token: string): Promise<void> {
  await update(doc, async ({ [doc.space]: holder, ...others }) => (holder?.token === token ? others : undefined));
}
