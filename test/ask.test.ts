// The questions that stay open beside the work, with a stand-in for pi and the user.

import assert from "node:assert/strict";
import { test } from "node:test";
import { type Matter, OURS, OpenQuestions, StillOpen, TAKEN_BACK } from "../src/ask.ts";

/** Makes the questions with a user who answers when the test says so, and notes what happens. */
function asking(wait = 5) {
  const questions = new OpenQuestions(wait);
  /** The answers that pi waits for, the oldest first. */
  const open: ((yes: boolean) => void)[] = [];
  /** What the window was told. */
  const told: string[] = [];
  /** What became of the questions after their calls. */
  const became: string[] = [];
  const run = new AbortController();
  const ctx = {
    signal: run.signal,
    ui: {
      setStatus: (key: string, text?: string) => void told.push(key === OURS ? `asks ${JSON.parse(text!).beside}` : key === TAKEN_BACK ? `back ${text}` : key),
      confirm: (_title: string, _message: string, { signal }: { signal?: AbortSignal } = {}) =>
        new Promise<boolean>((resolve) => {
          open.push(resolve);
          // As pi does it: a question that is taken back counts as refused there.
          signal?.addEventListener("abort", () => resolve(false));
        }),
      select: async () => undefined,
    },
  };
  /** Asks about these facts, and gives the answer or "open". */
  const ask = (facts: unknown, { call = "land t1", step = "landing" }: Partial<Matter> = {}) =>
    questions
      .ask(ctx, "landing", `about ${facts}`, {
        ...{ call, step, facts, thread: call.split(" ")[1], open: `${facts} is open` },
        left: () => became.push(`left ${facts}`),
        answered: (yes) => became.push(`${yes ? "yes" : "no"} ${facts}`),
        dropped: () => became.push(`dropped ${facts}`),
      })
      .catch((error) => {
        assert.ok(error instanceof StillOpen);
        return error.message;
      });
  /** Lets what was answered arrive. */
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return { questions, open, told, became, run, ask, settle };
}

test("at once: an answer that comes soon is the answer of the call", async () => {
  const { questions, open, became, ask } = asking(10_000);
  const one = ask("a");
  open[0]!(true);
  assert.equal(await one, true);
  const two = ask("b");
  open[1]!(false);
  assert.equal(await two, false);
  assert.deepEqual([became, questions.threads], [[], []]);
});

test("later: the call ends, a yes lets the same call through once, and a no lets nothing through", async () => {
  const { questions, open, became, ask, settle } = asking();
  assert.equal(await ask("a"), "a is open");
  assert.deepEqual(questions.threads, ["t1"]);
  open[0]!(true);
  await settle();
  assert.deepEqual([became, questions.threads], [["left a", "yes a"], []]);
  assert.equal(await ask("a"), true);
  assert.equal(open.length, 1, "it was not asked again");

  questions.done("land t1");
  assert.equal(await ask("a"), "a is open", "it was used up");
  open[1]!(false);
  await settle();
  assert.equal(became.at(-1), "no a");
  assert.equal(await ask("a"), "a is open", "a no is no permission");
  assert.equal(open.length, 3);
});

test("once: a yes is there until the call did what it was for, also when that asks twice", async () => {
  const { questions, open, ask, settle } = asking();
  const first = ask("busy", { step: "moving" });
  open[0]!(true);
  assert.equal(await first, true);
  assert.equal(await ask("a"), "a is open");
  open[1]!(true);
  await settle();
  // The call is made once more, and git refuses for a moment.
  for (const _each of [1, 2]) assert.deepEqual([await ask("busy", { step: "moving" }), await ask("a")], [true, true]);
  questions.done("land t2");
  assert.equal(await ask("a"), true, "another call used up nothing of it");
  questions.done("land t1");
  assert.equal(await ask("busy", { step: "moving" }), "busy is open");
});

test("once: a no to one question of a call takes the yes to the other one along", async () => {
  const { open, ask, settle } = asking();
  const first = ask("busy", { step: "moving" });
  open[0]!(true);
  await first;
  await ask("a");
  open[1]!(false);
  await settle();
  assert.equal(await ask("busy", { step: "moving" }), "busy is open");
});

test("other facts: they are asked about anew, and what was agreed to before never counts again", async () => {
  const { open, told, became, ask, settle } = asking();
  await ask("a");
  open[0]!(true);
  await settle();
  assert.equal(await ask("b"), "b is open");
  assert.equal(await ask("a"), "a is open", "it is as it was, but the user saw something else since");
  assert.equal(open.length, 3);
  assert.deepEqual(told, ["asks 1", "asks 2", "back 2", "asks 3"]);
  assert.deepEqual(became, ["left a", "yes a", "left b", "dropped b", "left a"]);
  // An answer that was on its way to the question that is gone.
  open[1]!(true);
  await settle();
  assert.equal(became.length, 5);
});

test("twice: the same question is not asked again while it is open, and other calls ask beside it", async () => {
  const { questions, open, ask } = asking();
  await ask("a");
  assert.equal(await ask("a"), "a is open");
  assert.equal(open.length, 1);
  await ask("a", { call: "land t2" });
  assert.equal(open.length, 2);
  assert.deepEqual(questions.threads, ["t1", "t2"]);
});

test("taken back: nothing is answered by that, and only a commander that closes leaves word of it", async () => {
  for (const closes of [false, true]) {
    const { questions, open, told, became, ask, settle } = asking();
    await ask("a", { call: "land t2" });
    open[0]!(true);
    await settle();
    await ask("b");
    questions.clear(closes);
    await settle();
    assert.deepEqual(became, ["left a", "yes a", "left b", ...(closes ? [] : ["dropped b"])]);
    assert.equal(told.at(-1), "back 2");
    assert.equal(await ask("a", { call: "land t2" }), "a is open", "the yes is gone as well");
  }
});

test("taken back: a call that still waits for the answer does not take that for a no", async () => {
  const { questions, became, ask } = asking(10_000);
  const waiting = ask("a");
  questions.clear();
  assert.equal(await waiting, "a is open");
  assert.deepEqual(became, []);
});

test("interrupted: a run that the user stops leaves the question open", async () => {
  const { questions, open, became, run, ask, settle } = asking(10_000);
  const waiting = ask("a");
  run.abort();
  assert.equal(await waiting, "a is open");
  assert.deepEqual(questions.threads, ["t1"]);
  open[0]!(true);
  await settle();
  assert.deepEqual(became, ["left a", "yes a"]);
});

test("when: a yes tells when it was asked for, until it is used up", async () => {
  const { questions, open, ask, settle } = asking(30);
  const from = Date.now();
  assert.equal(questions.agreedTo("land t1"), undefined);
  await ask("a");
  const until = Date.now();
  assert.equal(questions.agreedTo("land t1"), undefined, "nobody answered");
  await new Promise((resolve) => setTimeout(resolve, 20));
  open[0]!(true);
  await settle();
  const asked = questions.agreedTo("land t1")!;
  assert.ok(asked >= from && asked <= until - 20, "not when the answer came");
  questions.done("land t1");
  assert.equal(questions.agreedTo("land t1"), undefined);
});
