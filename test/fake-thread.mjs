// Stand-in for a commander whose thread takes a lock again and again: `node fake-thread.mjs KEY LOCK ROUNDS FILE`. While it has the lock it
// makes FILE, which must not be there. It says at the end how often it had the lock. With 0 rounds it takes the lock and keeps it.
import { rmSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { Taken, claim, describeHolder, holderOf } from "../src/locks.ts";
import { tasksPlace } from "../src/tasks.ts";
import { Threads } from "../src/threads.ts";

const [key, lock, rounds, file] = process.argv.slice(2);
const threads = new Threads(process.env, key);
const { id } = threads.activate("made-up");
const looker = { env: process.env, place: tasksPlace(process.env, key), thread: id, whole: true };

/** Tries once to get the lock, and tells whether it did. */
async function take() {
  try {
    await claim({
      look: () => {
        const holder = holderOf([lock], looker);
        return holder && describeHolder(holder);
      },
      take: () => threads.claimLocks(id, [lock], []),
      giveBack: () => threads.unclaimLocks(id),
    });
  } catch (error) {
    if (!(error instanceof Taken)) throw error;
    return false;
  }
  threads.keepLocks(id, [lock]);
  return true;
}

if (rounds === "0") {
  console.log((await take()) ? "has it" : "refused");
  setInterval(() => {}, 1000);
} else {
  let had = 0;
  while (had < Number(rounds)) {
    if (await take()) {
      // Fails when the other one has it as well.
      writeFileSync(file, "", { flag: "wx" });
      await wait(Math.random() * 2);
      rmSync(file);
      threads.keepLocks(id, []);
      had++;
    }
    await wait(Math.random() * 4);
  }
  console.log(had);
}
