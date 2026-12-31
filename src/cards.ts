// The cards of Dogr Desktop for worktrees that are gone. A space without a terminal is unknown to the backend; the desktop keeps its card
// all the same and shares it with its other windows in a document of the backend. There the card is an entry with the id of the space
// and `hollow`, the folder it stood for. Without that entry the desktop shows it no more. The form of the document belongs to the desktop
// (crates/dogr-app/src/store/layout.rs there): only whole cards are taken out here, and a form that is not known is left alone.

/** The document with the cards. Dogr Desktop names it. */
export const LAYOUT = "dogr-workspaces";

/** The forms of the document that are known. In both a card looks the same. */
const SCHEMAS = [1, 2];

/**
 * Lists every name and every text in the document, so that a space it knows in any way is found, also in a form that is not known.
 *
 * @param value - the document as the backend gave it, or a part of it
 * @returns the texts
 */
// TEST:cards.test.ts[textsIn]
export function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([name, part]) => [name, ...textsIn(part)]);
}

/** A worktree whose card is to go. */
export interface GoneCard {
  /** The id of its space. */
  space: string;
  /** The folder it had. */
  folder: string;
}

/**
 * Takes the cards of worktrees out of the document. Only a card that is kept without a terminal and for that very folder goes.
 *
 * @param value - the document as the backend gave it
 * @param gone - the worktrees
 * @returns the new document and the spaces whose cards are out of it, or undefined when there is nothing to change
 */
// TEST:cards.test.ts[withoutCards]
export function withoutCards(value: any, gone: GoneCard[]): { value: unknown; spaces: string[] } | undefined {
  const cards = value?.layout?.cards;
  if (!SCHEMAS.includes(value?.schema) || typeof cards !== "object" || cards === null) return undefined;
  const spaces = gone.flatMap(({ space, folder }) => {
    const kept = Object.hasOwn(cards, space) ? cards[space]?.hollow : undefined;
    // An agent can have gone into a folder below before the desktop noted where it was.
    return typeof kept === "string" && (kept === folder || kept.startsWith(`${folder}/`)) ? [space] : [];
  });
  if (!spaces.length) return undefined;
  const others = Object.fromEntries(Object.entries(cards).filter(([space]) => !spaces.includes(space)));
  return { value: { ...value, layout: { ...value.layout, cards: others } }, spaces };
}
