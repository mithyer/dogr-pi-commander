// Takes along the pictures that the user names in a text. The commander has no tool that opens one, so without this it would get the path
// alone. pi makes them smaller where the model needs that.

import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { filesIn } from "./links.ts";

/** A picture as pi takes it with a text. */
export interface Picture {
  type: "image";
  /** What kind of picture it is, such as "image/png". */
  mimeType: string;
  /** The file in base64. */
  data: string;
}

/** The most pictures that go with one text. */
export const MOST_PICTURES = 10;

/** The largest file that is taken, in bytes. */
export const LARGEST_PICTURE = 20_000_000;

/** The endings of files that the user takes for a picture, so that one that cannot be sent is told. */
const ENDINGS = /\.(?:png|apng|jpe?g|gif|webp|heic|heif|avif|bmp|tiff?|svg)$/i;

/** How the files of each kind begin; a dot stands for any byte. What the ending says does not count. */
const KINDS: [string, RegExp][] = [
  ["image/png", /^\x89PNG\r\n\x1a\n/],
  ["image/jpeg", /^\xff\xd8\xff/],
  ["image/gif", /^GIF8[79]a/],
  ["image/webp", /^RIFF[^]{4}WEBP/],
];

/**
 * Reads the pictures that a text names.
 *
 * @param text - what the user wrote; never what a model wrote, which could have a picture sent that way that nobody allowed it to read
 * @returns the pictures, and the names of files that look like one and cannot be sent
 */
// TEST:pictures.test.ts, ui.test.ts[pictures]
export function picturesIn(text: string): { pictures: Picture[]; left: string[] } {
  const pictures: Picture[] = [];
  const left: string[] = [];
  for (const path of filesIn(text)) {
    let picture: Picture | undefined;
    try {
      const about = statSync(path);
      // A folder can have such a name, too, and reading a pipe would never end.
      if (!about.isFile()) continue;
      if (about.size <= LARGEST_PICTURE && pictures.length < MOST_PICTURES) {
        const file = readFileSync(path);
        const kind = KINDS.find(([, begin]) => begin.test(file.toString("latin1", 0, 16)))?.[0];
        if (kind) picture = { type: "image", mimeType: kind, data: file.toString("base64") };
      }
    } catch {
      // It is told below.
    }
    if (picture) pictures.push(picture);
    else if (ENDINGS.test(path)) left.push(basename(path));
  }
  return { pictures, left };
}
