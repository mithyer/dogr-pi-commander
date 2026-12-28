import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";
import { setCapabilityOverrides, stripTerminalSequences } from "@earendil-works/pi-tui";
import { grey } from "../src/ui/colors.ts";
import { linked, worksIn } from "../src/ui/links.ts";
import { markdown, marked, named, wrapped } from "../src/ui/text.ts";

/** Makes a folder with some files, and a terminal that knows links until the test is over. */
function place(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dgrm-links-")));
  for (const file of ["docs/design.md", "app-ios/Herdogr/a.swift", "home.md", "with space/a (1).png", "图/截图.png", "test/a.ts"]) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), "");
  }
  setCapabilityOverrides({ hyperlinks: true });
  t.after(() => {
    setCapabilityOverrides({});
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** The links in a drawn text, each as what is shown and the file it opens. A link that goes on in the next line is there twice. */
const linksIn = (text: string) =>
  [...text.matchAll(/\x1b\]8;;([^\x07\x1b]+)(?:\x07|\x1b\\)(.*?)\x1b\]8;;(?:\x07|\x1b\\)/gs)].map(([, url, shown]) => [
    stripTerminalSequences(shown!),
    fileURLToPath(url!),
  ]);

test("linked: files and folders that exist, whatever stands beside them", (t) => {
  const dir = place(t);
  const at = (path: string) => join(dir, path);
  for (const [text, ...links] of [
    ["See docs/design.md, home.md and app-ios/Herdogr now.", ["docs/design.md", at("docs/design.md")], ["home.md", at("home.md")], ["app-ios/Herdogr", at("app-ios/Herdogr")]],
    ["It is in docs/.", ["docs/", at("docs/")]],
    [`文件在${dir}/home.md，请看`, [`${dir}/home.md`, at("home.md")]],
    [`打开${dir}/docs就行`, [`${dir}/docs`, at("docs")]],
    ["见 图/截图.png。", ["图/截图.png", at("图/截图.png")]],
    [`'${dir}/with space/a (1).png' is it, don't ask`, [`${dir}/with space/a (1).png`, at("with space/a (1).png")]],
    ["docs/design.md:12:5: error", ["docs/design.md:12:5", at("docs/design.md")]],
    ["(docs/design.md#L10-L20)", ["docs/design.md#L10-L20", at("docs/design.md")]],
    ["--out=docs/design.md main:home.md", ["docs/design.md", at("docs/design.md")], ["home.md", at("home.md")]],
  ] as [string, ...[string, string][]][]) {
    const drawn = linked(text, dir);
    assert.deepEqual(linksIn(drawn), links, text);
    assert.equal(stripTerminalSequences(drawn), text);
  }
});

test("linked: no link for a word, a web address, what is not there and other computers", (t) => {
  const dir = place(t);
  for (const text of [
    // Nothing tells where a Chinese path begins right behind other Chinese.
    "看图/截图.png。",
    ...["Run the test in docs and/or test.", "It is not in docs/none.md or none.md.", "/ . .. ./ ... 0.9.28 /new /resume", `https://example.com${dir}/home.md`],
    ...[`//example.com${dir}`, "/net/example/a.md", "/Network/a.md"],
  ]) {
    assert.equal(linked(text, dir), text);
  }
  const once = linked("home.md", dir);
  assert.equal(linked(once, dir), once, "a text is not marked twice");
  setCapabilityOverrides({ hyperlinks: false });
  assert.equal(linked("home.md", dir), "home.md", "this terminal would show the mark");
});

test("folder: paths start where the commander works, and those of an agent where the agent does", (t) => {
  const dir = place(t);
  const before = process.cwd();
  t.after(() => worksIn(before));
  worksIn(join(dir, "docs"));
  assert.deepEqual(linksIn(linked("design.md home.md")), [["design.md", join(dir, "docs/design.md")]]);
  assert.deepEqual(linksIn(marked("› ", "design.md home.md", 80, dir).join("\n")), [["home.md", join(dir, "home.md")]]);
});

test("wrapped: a path in several lines is one link, also with a color in the middle", (t) => {
  const dir = place(t);
  const long = join(dir, "docs/c1/a-rather-long-name/of-a-picture-that-does-not-fit-into-one-line.png");
  mkdirSync(dirname(long), { recursive: true });
  writeFileSync(long, "");
  const lines = wrapped(named(`c1 made ${long} and more`, grey), 40);
  const links = lines.flatMap(linksIn);
  assert.ok(links.length > 1);
  assert.equal(links.map(([shown]) => shown).join(""), long);
  for (const [, opened] of links) assert.equal(opened, long);
  // Neither the text before nor the one behind it belongs to the link.
  assert.match(stripTerminalSequences(lines.join("")), /^c1 made ?\/.*\.png and more$/);
});

test("markdown: in the text, in code, in a heading, in a table and behind a link", (t) => {
  const dir = place(t);
  const text = [
    ...["# About home.md", "", "我把`docs/design.md`改了, **home.md** too: `with space/a (1).png`.", "", "- [the design](docs/design.md)", ""],
    ...["```", "cat home.md", "```", "", "| File |", "|---|", "| home.md |", "", "> See `home.md`"],
  ].join("\n");
  const [home, design] = [["home.md", join(dir, "home.md")], ["docs/design.md", join(dir, "docs/design.md")]];
  const drawn = markdown(text, 1, 80, dir).join("\n");
  assert.deepEqual(linksIn(drawn), [home, design, home, ["with space/a (1).png", join(dir, "with space/a (1).png")], design, home, home, home]);
  assert.match(stripTerminalSequences(drawn), /the design \(docs\/design\.md\)/, "what a click opens can be read");
  setCapabilityOverrides({ hyperlinks: false });
  assert.equal(stripTerminalSequences(drawn), stripTerminalSequences(markdown(text, 1, 80, dir).join("\n")), "it looks as before");
});
