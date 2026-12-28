// Which pictures go with a text of the user.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { worksIn } from "../src/ui/links.ts";
import { LARGEST_PICTURE, MOST_PICTURES, picturesIn } from "../src/ui/pictures.ts";

/** The first bytes of a PNG file, which is all that is looked at. */
const PNG = Buffer.from("\x89PNG\r\n\x1a\nmade up", "latin1");

test("pictures: those that a text names go with it, by what is in the file", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dgrm-pictures-"));
  t.after(() => (worksIn(process.cwd()), rmSync(dir, { recursive: true, force: true })));
  worksIn(dir);
  /** Writes a file and returns its path. */
  const file = (name: string, content: Buffer | string) => (writeFileSync(join(dir, name), content), join(dir, name));
  const png = file("one.png", PNG);
  file("two words.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]));
  file("three", "GIF89a made up");
  file("four.webp", "RIFF\x01\x02\x03\x04WEBP made up");
  file("notes.md", "made up");
  mkdirSync(join(dir, "folder.png"));
  /** The kinds of the pictures and the files that were left. */
  const kinds = (text: string) => {
    const { pictures, left } = picturesIn(text);
    return [pictures.map(({ mimeType }) => mimeType), left];
  };

  assert.deepEqual(picturesIn(`${png}\nWhat is wrong here?`), { pictures: [{ type: "image", mimeType: "image/png", data: PNG.toString("base64") }], left: [] });
  assert.deepEqual(kinds(`看${png}，和'two words.jpg' ./three four.webp`), [["image/png", "image/jpeg", "image/gif", "image/webp"], []]);
  assert.deepEqual(kinds(join(dir, "two words.jpg")), [["image/jpeg"], []], "a text that is one path can hold spaces");
  assert.deepEqual(kinds(`${png} ${png} one.png`), [["image/png"], []], "each once");
  assert.deepEqual(kinds("See notes.md, folder.png and gone.png."), [[], []], "no pictures");
  assert.deepEqual(kinds("https://example.com/one.png"), [[], []]);

  file("photo.heic", "made up");
  truncateSync(file("large.png", PNG), LARGEST_PICTURE + 1);
  assert.deepEqual(kinds("photo.heic large.png one.png"), [["image/png"], ["photo.heic", "large.png"]]);
  const many = Array.from({ length: MOST_PICTURES + 1 }, (_, at) => (file(`many-${at}.png`, PNG), `many-${at}.png`));
  const { pictures, left } = picturesIn(many.join(" "));
  assert.deepEqual([pictures.length, left], [MOST_PICTURES, [`many-${MOST_PICTURES}.png`]]);
});
