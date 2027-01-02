// The requests from the phone, as files that anybody could have written.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Replies, parseReply } from "../src/reply.ts";

/** A folder of a commander with the one for the requests in it. */
function made(t: TestContext, now?: () => number, user?: number) {
  const place = mkdtempSync(join(tmpdir(), "dgrm-reply-"));
  t.after(() => {
    // What a failed test left locked would stay behind otherwise.
    execFileSync("chmod", ["-R", "u+rwx", place]);
    rmSync(place, { recursive: true, force: true });
  });
  const inbox = new Replies(place, now, user);
  inbox.open();
  const folder = join(place, "replies");
  /** Puts a file there and gives the number of the request. */
  const put = (content: string | Uint8Array, request = randomUUID() as string) => (writeFileSync(join(folder, `${request}.json`), content), request);
  /** Waits until nothing is there: folders are deleted beside the window. */
  const empty = async () => {
    for (let i = 0; i < 200 && readdirSync(folder).length; i++) await sleep(10);
    assert.deepEqual(readdirSync(folder), []);
  };
  return { place, folder, inbox, put, empty };
}

const good = { schema: "dogr-pi-commander.reply/1", at: Date.now(), token: "made-up-token", ask: "made-up-id" };
const text = (more: object) => JSON.stringify({ ...good, at: Date.now(), ...more });
const parse = (value: unknown) => parseReply(Buffer.from(typeof value === "string" ? value : JSON.stringify(value)));

test("content: a button, the answers of a form, or the time", () => {
  const { schema: _schema, ...rest } = good;
  assert.deepEqual(parse({ ...good, button: 0 }), { ...rest, wish: { button: 0 } });
  const answers = [{ question: "a", chosen: [0, 1], own: "words" }, { question: "b", chosen: [] }];
  assert.deepEqual(parse({ ...good, answers }), { ...rest, wish: { answers } });
  assert.deepEqual(parse({ ...good, touch: true }), { ...rest, wish: { touch: true } });
});

test("content: the wish for a restart is about no question", () => {
  const { schema, ask, ...rest } = good;
  const wish = { ...rest, schema, renew: "99.0.0" };
  assert.deepEqual(parse(wish), { ...rest, renew: "99.0.0" });
  const wrong = [{ ask }, { button: 0 }, { touch: true }, { more: 1 }, { at: "1" }, { token: 1 }, ...[true, null, 1, "", "newest", "v99.0.0", ["99.0.0"]].map((renew) => ({ renew }))];
  for (const each of wrong) assert.equal(parse({ ...wish, ...each }), "invalid", JSON.stringify(each));
});

test("content: whatever is not exactly right is refused", () => {
  const answer = { question: "a", chosen: [0] };
  const { at: _at, ...timeless } = good;
  const wrong: unknown[] = [
    ...["", "{", "null", "[]", "7", '"text"', "\ufffd", "[".repeat(60_000)],
    ...[{}, { ...good }, { ...good, schema: 1, button: 0 }, { ...timeless, button: 0 }],
    ...[{ ...good, at: "1", button: 0 }, { ...good, at: 1.5, button: 0 }, { ...good, token: 1, button: 0 }, { ...good, ask: null, button: 0 }],
    ...[-1, 0.5, "0", null, [0], true, 1e300].map((button) => ({ ...good, button })),
    ...[false, 1, "true", null].map((touch) => ({ ...good, touch })),
    ...[{}, "a", null, [null], [[]], ["a"]].map((answers) => ({ ...good, answers })),
    ...[{ ...answer, chosen: 0 }, { ...answer, chosen: ["0"] }, { ...answer, chosen: [-1] }, { chosen: [0] }, { ...answer, own: 1 }, { ...answer, own: null }, { ...answer, more: 1 }, { ...answer, question: 1 }].map((each) => ({ ...good, answers: [each] })),
    ...[{ ...good, button: 0, touch: true }, { ...good, button: 0, answers: [answer] }, { ...good, button: 0, touch: false }, { ...good, button: 0, more: 1 }],
    `{"schema":"dogr-pi-commander.reply/1","at":1,"token":"a","ask":"b","button":0,"__proto__":{}}`,
  ];
  for (const each of wrong) assert.equal(parse(each), "invalid", JSON.stringify(each)?.slice(0, 200));
  // Everything else about it is right, so only the byte that is no UTF-8 can be the reason.
  const bytes = Buffer.from(JSON.stringify({ ...good, answers: [{ ...answer, chosen: [], own: "x~y" }] }));
  assert.equal(typeof parseReply(bytes), "object");
  bytes[bytes.indexOf("~")] = 0xff;
  assert.equal(parseReply(bytes), "invalid");
  // A later form may have other fields, so it is told apart from a mistake.
  assert.equal(parse({ schema: "dogr-pi-commander.reply/2", other: 1 }), "schema");
});

test("files: a request is taken once and nothing stays", (t) => {
  const { folder, inbox, put } = made(t);
  assert.equal(statSync(folder).mode & 0o777, 0o700);
  assert.deepEqual(inbox.take(), []);
  const now = Date.now();
  // The newest is written first, and there are so many that the order of the folder cannot be the right one by chance.
  const sent = Array.from({ length: 12 }, (_each, i) => [put(JSON.stringify({ ...good, at: now - i, button: i })), { button: i }]);
  assert.deepEqual(inbox.take().map(({ request, reply }) => [request, (reply as any).wish]), sent.reverse());
  assert.deepEqual([inbox.take(), readdirSync(folder)], [[], []]);
});

test("files: too large, a link, a folder, a pipe and another owner are refused, and all of them are deleted", async (t) => {
  const { place, folder, inbox, put, empty } = made(t);
  const whys = () => Object.fromEntries(inbox.take().map(({ request, reply }) => [request, typeof reply === "string" ? reply : "good"]));
  const large = put(text({ button: 0 }) + " ".repeat(64 * 1024));
  const target = join(place, "plan.md");
  writeFileSync(target, text({ button: 0 }));
  const [link, directory, pipe, dangling] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as string[];
  symlinkSync(target, join(folder, `${link}.json`));
  symlinkSync(join(place, "nothing"), join(folder, `${dangling}.json`));
  mkdirSync(join(folder, `${directory}.json`, "deep"), { recursive: true });
  symlinkSync(place, join(folder, `${directory}.json`, "deep", "link"));
  execFileSync("mkfifo", [join(folder, `${pipe}.json`)]);
  const began = Date.now();
  assert.deepEqual(whys(), { [large]: "large", [link!]: "file", [dangling!]: "file", [directory!]: "file", [pipe!]: "file" });
  assert.ok(Date.now() - began < 1_000, "nobody waited for the pipe");
  await empty();
  assert.ok(existsSync(target), "what the link led to is still there");
  const other = made(t, undefined, process.getuid!() + 1);
  other.put(text({ button: 0 }));
  assert.deepEqual(other.inbox.take().map(({ reply }) => reply), ["file"]);
  await other.empty();
});

test("files: one that is too old or from the future is refused", (t) => {
  const { inbox, put } = made(t);
  const at = (by: number) => (put(JSON.stringify({ ...good, at: Date.now() + by, button: 0 })), inbox.take().map(({ reply }) => (typeof reply === "string" ? reply : "good")));
  assert.deepEqual([at(-16_000), at(-13_000), at(0), at(60_000), at(-1e15)], [["late"], ["good"], ["good"], ["late"], ["late"]]);
});

test("files: what is no request goes, at once or when nobody can still be writing it", async (t) => {
  let now = Date.now();
  const { folder, inbox, put, empty } = made(t, () => now);
  for (const name of ["x.json", ".json", `${randomUUID().toUpperCase()}.json`, "made-up.gone"]) writeFileSync(join(folder, name), text({ button: 0 }));
  writeFileSync(join(folder, "half.tmp"), "{");
  // Its writer was ended while it took this one back.
  const request = put(JSON.stringify({ ...good, at: now, button: 0 }));
  writeFileSync(join(folder, `${request}.taken`), "");
  assert.deepEqual(inbox.take(), []);
  assert.deepEqual(readdirSync(folder).sort(), [`${request}.json`, `${request}.taken`, "half.tmp"].sort());
  now += 16_000;
  const late = [...inbox.take(), ...inbox.take()];
  assert.deepEqual(late, [{ request, reply: "late" }]);
  await empty();
  writeFileSync(join(folder, "future.tmp"), "{");
  utimesSync(join(folder, "future.tmp"), new Date(now + 1e9), new Date(now + 1e9));
  inbox.take();
  await empty();
});

test("files: many at once are taken bit by bit, and none is lost", (t) => {
  const { folder, inbox, put } = made(t);
  const sent = Array.from({ length: 500 }, () => put(text({ touch: true })));
  const got: string[] = [];
  const first = inbox.take();
  assert.ok(first.length > 0 && first.length <= 32, `${first.length} in one look`);
  got.push(...first.map(({ request }) => request));
  for (let i = 0; i < 100 && readdirSync(folder).length; i++) got.push(...inbox.take().map(({ request }) => request));
  assert.deepEqual(got.sort(), sent.sort());
});

test("files: whatever else lies there keeps no request waiting, and one look stays short", (t) => {
  const { folder, inbox, put } = made(t);
  for (let i = 0; i < 3_000; i++) writeFileSync(join(folder, `${i}.tmp`), "{");
  for (let i = 0; i < 200; i++) writeFileSync(join(folder, `${i}.json`), "{");
  for (let round = 0; round < 5; round++) {
    const sent = Array.from({ length: 10 }, () => put(text({ touch: true })));
    const began = Date.now();
    assert.deepEqual(inbox.take().map(({ request }) => request).sort(), sent.sort());
    assert.ok(Date.now() - began < 1_000, "the window goes on");
  }
  // What is over goes bit by bit, wherever it stands among the others.
  for (let i = 0; i < 1_000 && readdirSync(folder).some((name) => name.endsWith(".json")); i++) inbox.take();
  assert.equal(readdirSync(folder).length, 3_000);
});

test("files: in a folder with more than one look can read every request has its turn", (t) => {
  const { folder, inbox, put } = made(t);
  for (let i = 0; i < 12_000; i++) writeFileSync(join(folder, `${i}.tmp`), "");
  const sent = Array.from({ length: 20 }, () => put(text({ touch: true })));
  const got: string[] = [];
  for (let i = 0; i < 4; i++) got.push(...inbox.take().map(({ request }) => request));
  assert.deepEqual(got.sort(), sent.sort());
});

test("files: folders that may not be written go as well, also at the start and at the end", async (t) => {
  const { folder, inbox, put, empty } = made(t);
  /** Makes a folder that nothing can be deleted from. */
  const locked = (name: string) => {
    mkdirSync(join(folder, name, "deep"), { recursive: true });
    writeFileSync(join(folder, name, "deep", "file"), "");
    for (const each of [join(name, "deep"), name]) chmodSync(join(folder, each), 0o500);
  };
  for (let i = 0; i < 40; i++) locked(`${i}.json`);
  // With what is added to its name it would be too long.
  locked(`${"x".repeat(250)}.json`);
  locked("before.gone");
  const request = put(text({ touch: true }));
  assert.deepEqual(inbox.take().map((one) => one.request), [request]);
  for (let i = 0; i < 100 && readdirSync(folder).length; i++) {
    inbox.take();
    await sleep(10);
  }
  await empty();
  locked("a.json");
  inbox.open();
  assert.deepEqual(readdirSync(folder), []);
  locked("b.json");
  chmodSync(folder, 0o500);
  inbox.remove();
  assert.equal(existsSync(folder), false);
});

test("files: the folder is for this user alone, whatever it was before and whatever the umask says", (t) => {
  const { folder, inbox, put } = made(t);
  const mode = () => statSync(folder).mode & 0o777;
  for (const other of [0o755, 0o500, 0o000]) {
    chmodSync(folder, other);
    inbox.take();
    assert.equal(mode(), 0o700, other.toString(8));
  }
  const before = process.umask(0o277);
  try {
    inbox.open();
  } finally {
    process.umask(before);
  }
  assert.equal(mode(), 0o700);
  put(text({ touch: true }));
  assert.equal(inbox.take().length, 1);
});

test("files: an error of the disk ends nothing, and the request is taken once it is over", (t) => {
  const { folder, inbox, put } = made(t);
  const request = put(text({ touch: true }));
  const failing = ["lstatSync", "openSync", "fstatSync", "readSync", "closeSync", "opendirSync", "writeFileSync", "rmSync", "chmodSync"] as const;
  for (const name of failing) {
    // So that there is something to put right as well.
    chmodSync(folder, 0o755);
    const real = fs[name] as (...args: unknown[]) => unknown;
    const mock = t.mock.method(fs, name, (...args: unknown[]) => {
      // The look at the folder itself comes before that at the request.
      if (name === "lstatSync" && !String(args[0]).endsWith(".json")) return real(...args);
      throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
    });
    syncBuiltinESMExports();
    try {
      assert.doesNotThrow(() => inbox.take(), name);
      assert.ok(mock.mock.callCount() > 0, `${name} was not even called`);
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
    if (name === "lstatSync") {
      assert.deepEqual(readdirSync(folder), [`${request}.json`], "no mark stays that would keep it from being taken");
      assert.deepEqual(inbox.take().map((one) => one.request), [request]);
    }
    rmSync(folder, { recursive: true, force: true });
    inbox.open();
    put(text({ touch: true }));
  }
});

test("files: an answer whose file cannot be deleted is not carried out, and can still be taken or taken back", (t) => {
  let now = Date.now();
  const { folder, inbox, put } = made(t, () => now);
  /** Looks once while the deletion of files with one of these endings fails. */
  const failing = (endings: string[], first?: (path: string) => void) => {
    const mocks = (["rmSync", "unlinkSync"] as const).map((name) => {
      const real = fs[name] as (...args: unknown[]) => unknown;
      return t.mock.method(fs, name, (...args: unknown[]) => {
        if (!endings.some((ending) => String(args[0]).endsWith(ending))) return real(...args);
        first?.(String(args[0]));
        throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
      });
    });
    syncBuiltinESMExports();
    try {
      return inbox.take();
    } finally {
      for (const { mock } of mocks) mock.restore();
      syncBuiltinESMExports();
    }
  };
  const send = () => put(JSON.stringify({ ...good, at: now, button: 0 }));
  // The mark is gone, so its writer can take it back, and else the next look takes it.
  const one = send();
  assert.deepEqual(failing([".json"]), []);
  assert.deepEqual(readdirSync(folder), [`${one}.json`]);
  assert.deepEqual(inbox.take().map(({ request }) => request), [one]);
  assert.deepEqual(readdirSync(folder), []);
  // The mark stays as well: its writer is told that it is not known, and nothing is ever carried out.
  const two = send();
  assert.deepEqual(failing([".json", ".taken"]), []);
  assert.deepEqual(readdirSync(folder).sort(), [`${two}.json`, `${two}.taken`]);
  assert.deepEqual(inbox.take(), []);
  now += 16_000;
  assert.deepEqual([...inbox.take(), ...inbox.take()], [{ request: two, reply: "late" }]);
  assert.deepEqual(readdirSync(folder), []);
  // Only the mark stays: the answer is gone from the disk, so it counts.
  const three = send();
  assert.deepEqual(failing([".taken"]).map(({ request }) => request), [three]);
  assert.deepEqual(readdirSync(folder), [`${three}.taken`]);
  // What is refused is told all the same.
  const four = put("{");
  assert.deepEqual(failing([".json"]), [{ request: four, reply: "invalid" }]);
});

test("files: a folder that vanishes meanwhile keeps the others from being deleted no more", (t) => {
  const { folder, inbox } = made(t);
  for (const name of ["a", "b", "c"]) {
    mkdirSync(join(folder, name));
    writeFileSync(join(folder, name, "file"), "");
    chmodSync(join(folder, name), 0o500);
  }
  const real = fs.chmodSync;
  const mock = t.mock.method(fs, "chmodSync", (path: string, mode: number) => {
    real(path, mode);
    if (path !== join(folder, "a")) return;
    rmSync(path, { recursive: true });
    real(path, mode);
  });
  syncBuiltinESMExports();
  try {
    inbox.remove();
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(existsSync(folder), false);
});

test("files: a folder that is gone is made anew, and a link in its place is not followed", (t) => {
  const { place, folder, inbox, put } = made(t);
  rmSync(folder, { recursive: true });
  assert.deepEqual(inbox.take(), []);
  put(text({ button: 0 }));
  assert.equal(inbox.take().length, 1);
  rmSync(folder, { recursive: true });
  mkdirSync(join(place, "other"));
  const file = join(place, "other", `${randomUUID()}.json`);
  writeFileSync(file, text({ button: 0 }));
  symlinkSync(join(place, "other"), folder);
  assert.deepEqual(inbox.take(), []);
  assert.ok(existsSync(file));
  put(text({ button: 0 }));
  assert.equal(inbox.take().length, 1);
  // At the start whatever was left is gone, at the end the folder, too.
  put(text({ button: 0 }));
  inbox.open();
  assert.deepEqual(readdirSync(folder), []);
  inbox.remove();
  assert.equal(existsSync(folder), false);
});

test("taken back: either the writer gets a request back or it is taken, never both and never neither", async (t) => {
  const { place, folder, inbox } = made(t);
  // Another process, as Collie is one: it writes, waits for a moment that is different each time, and takes back.
  const writer = `
    const { writeFileSync, renameSync, unlinkSync } = require("node:fs");
    const { randomUUID } = require("node:crypto");
    const [folder, out] = process.argv.slice(1);
    const back = [], gone = [];
    for (let i = 0; i < 1500; i++) {
      const id = randomUUID();
      writeFileSync(folder + "/" + id + ".tmp", JSON.stringify({ schema: "dogr-pi-commander.reply/1", at: Date.now(), token: "a", ask: "b", touch: true }));
      renameSync(folder + "/" + id + ".tmp", folder + "/" + id + ".json");
      const until = process.hrtime.bigint() + BigInt(Math.floor(Math.random() * 300000));
      while (process.hrtime.bigint() < until);
      const mark = folder + "/" + id + ".taken";
      try { writeFileSync(mark, "", { flag: "wx" }); } catch { gone.push(id); continue; }
      try { unlinkSync(folder + "/" + id + ".json"); back.push(id); } catch { gone.push(id); }
      unlinkSync(mark);
    }
    writeFileSync(out, JSON.stringify({ back, gone }));
  `;
  const out = join(place, "out.json");
  const child = spawn(process.execPath, ["-e", writer, folder, out], { stdio: "inherit" });
  let over = false;
  child.on("close", () => (over = true));
  const taken: string[] = [];
  while (!over) {
    for (const { request, reply } of inbox.take()) {
      assert.equal(typeof reply, "object");
      taken.push(request);
    }
    await sleep(0);
  }
  taken.push(...inbox.take().map(({ request }) => request));
  const { back, gone } = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(taken.sort(), gone.sort());
  assert.ok(back.length > 0 && gone.length > 0, `both happened: ${back.length} and ${gone.length}`);
});
