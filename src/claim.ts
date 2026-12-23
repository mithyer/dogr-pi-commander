// Keeps a space to one commander. The claim is a document of the backend: writing it names the version that was read, so of two
// commanders that start at the same moment only one can win.

import { DgrsError } from "./backend.ts";

/** Marks the document as ours and names its form. */
const SCHEMA = "dogr-pi-commander.claim/1";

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
}

/** The one document that holds the claim. */
export interface ClaimDoc {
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

/**
 * Reads the value of the document.
 *
 * @param value - what the backend returned
 * @returns the claim, or null when nobody holds the space
 * @throws Error when the document has a form this version does not know; it is never overwritten then
 */
function readClaim(value: any): Claim | null {
  if (value === null || value === undefined) return null;
  if (value.schema !== SCHEMA) throw new Error("The claim of this space was written by another version of the commander.");
  return value.holder ?? null;
}

/**
 * Claims the space. A claim whose commander is gone is taken over.
 *
 * @param doc - the document of the space
 * @param mine - the claim to write
 * @param isAlive - tells whether the commander of an older claim still runs
 * @throws SpaceTaken when another commander holds the space
 */
// TEST:claim.test.ts[claimSpace]
export async function claimSpace(
  doc: ClaimDoc,
  mine: Claim,
  isAlive: (holder: Claim) => Promise<boolean>,
): Promise<void> {
  // A conflict means that somebody else wrote in between. Reading again then shows who, so a few rounds are enough.
  for (let round = 0; round < 3; round++) {
    const { version, value } = await doc.get();
    const holder = readClaim(value);
    if (holder && (await isAlive(holder))) throw new SpaceTaken(holder);
    try {
      await doc.set(version, { schema: SCHEMA, holder: mine });
      return;
    } catch (error) {
      if (!(error instanceof DgrsError && error.kind === "conflict")) throw error;
    }
  }
  throw new Error("The claim of this space keeps changing. Try again.");
}

/**
 * Tells whether the space is held with this token.
 *
 * @param doc - the document of the space
 * @param token - the token of the commander that asks
 * @returns true when it holds the space
 */
// TEST:claim.test.ts[holdsSpace]
export async function holdsSpace(doc: ClaimDoc, token: string): Promise<boolean> {
  return readClaim((await doc.get()).value)?.token === token;
}

/**
 * Gives the space back. Does nothing when somebody else holds it by now.
 *
 * @param doc - the document of the space
 * @param token - the token of the commander that leaves
 */
// TEST:claim.test.ts[releaseSpace]
export async function releaseSpace(doc: ClaimDoc, token: string): Promise<void> {
  const { version, value } = await doc.get();
  if (readClaim(value)?.token !== token) return;
  await doc.set(version, { schema: SCHEMA, holder: null });
}
