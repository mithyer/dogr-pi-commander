// What moves in the window while somebody works. The pictures follow the clock, so that everything that moves does so together.

/** How long a picture of the spinner stays, in milliseconds. The window is drawn that often while somebody works. */
export const TICK = 125;

/** How many pictures of the spinner a word that blinks stays bright, and then pale. */
const BLINK = 4;

/** The pictures of the spinner, the same as those of pi. */
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/**
 * Gives the picture of the spinner for a moment.
 *
 * @param now - the time in milliseconds
 * @returns one character, one column wide
 */
// TEST:beat.test.ts
export const spinner = (now = Date.now()): string => FRAMES[Math.floor(now / TICK) % FRAMES.length]!;

/**
 * Tells whether a word that blinks is bright at a moment.
 *
 * @param now - the time in milliseconds
 * @returns whether it is bright; otherwise it is drawn as usual
 */
// TEST:beat.test.ts
export const bright = (now = Date.now()): boolean => Math.floor(now / (TICK * BLINK)) % 2 === 0;
