import assert from "node:assert/strict";
import { test } from "node:test";
import { DgrsError } from "../src/backend.ts";
import { type Claim, type ClaimDoc, SpaceTaken, claimSpace, holdsSpace, releaseSpace } from "../src/claim.ts";

/** A document in memory with the version check of the backend, seen from the space `one`. */
function memory(value: unknown = null): ClaimDoc & { value: any } {
  let version = value === null ? 0 : 1;
  return {
    space: "one",
    value,
    async get() {
      return { version, value: this.value };
    },
    async set(expected, next) {
      if (expected !== version) throw new DgrsError("conflict", "changed");
      version++;
      this.value = next;
    },
  };
}

/** A claim with this token. */
const by = (token: string): Claim => ({ terminal: `t-${token}`, pid: 1, token, since: 0 });
const alive = async () => true;
const dead = async () => false;

test("claimSpace: the second commander is refused, a claim left behind is taken over", async () => {
  const doc = memory();
  await claimSpace(doc, by("a"), alive);
  await assert.rejects(claimSpace(doc, by("b"), alive), (e) => e instanceof SpaceTaken && /t-a/.test(e.message));
  assert.equal(await holdsSpace(doc, "a"), true);
  await claimSpace(doc, by("b"), dead);
  assert.equal(await holdsSpace(doc, "b"), true);
});

test("claimSpace: of two at the same moment exactly one wins", async () => {
  const doc = memory();
  const results = await Promise.allSettled([claimSpace(doc, by("a"), alive), claimSpace(doc, by("b"), alive)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
});

test("claimSpace: a claim of an unknown form is not overwritten", async () => {
  const doc = memory({ schema: "dogr-pi-commander.claim/9" });
  await assert.rejects(claimSpace(doc, by("a"), dead), /another version/);
  assert.deepEqual(doc.value, { schema: "dogr-pi-commander.claim/9" });
});

test("spaces: each has a commander of its own in the same document, and what is left behind is cleared away", async () => {
  const one = memory();
  const two: ClaimDoc = { space: "two", get: () => one.get(), set: (version, value) => one.set(version, value) };
  await Promise.all([claimSpace(one, by("a"), alive), claimSpace(two, by("b"), alive)]);
  // This form is what Dogr Desktop reads.
  assert.deepEqual(one.value, { schema: "dogr-pi-commander.claims/1", spaces: { one: by("a"), two: by("b") } });
  await Promise.all([releaseSpace(one, "a"), claimSpace({ ...two, space: "three" }, by("c"), async (holder) => holder.token === "a")]);
  assert.deepEqual(Object.keys(one.value.spaces), ["three"]);
});

test("folder: it stands beside what older readers know, and a claim without it stays as it is", async () => {
  const doc = memory({ schema: "dogr-pi-commander.claims/1", spaces: { two: by("b") } });
  await claimSpace(doc, { ...by("a"), folder: "/made-up/state/dogr-pi-commander/0123456789abcdef" }, alive);
  // Dogr Desktop and Collie know this name of the form, and read the terminal alone.
  assert.equal(doc.value.schema, "dogr-pi-commander.claims/1");
  assert.deepEqual(doc.value.spaces, { two: by("b"), one: { ...by("a"), folder: "/made-up/state/dogr-pi-commander/0123456789abcdef" } });
  assert.equal(await holdsSpace(doc, "a"), true);
  await releaseSpace(doc, "a");
  assert.deepEqual(doc.value.spaces, { two: by("b") });
});

test("holdsSpace: nobody holds an unwritten document", async () => {
  assert.equal(await holdsSpace(memory(), "a"), false);
});

test("releaseSpace: gives back only what is ours", async () => {
  const doc = memory();
  await claimSpace(doc, by("a"), alive);
  await releaseSpace(doc, "b");
  assert.equal(await holdsSpace(doc, "a"), true);
  await releaseSpace(doc, "a");
  assert.equal(await holdsSpace(doc, "a"), false);
  await claimSpace(doc, by("b"), alive);
});
