// Stand-in for an agent that takes a device again and again: `node fake-locker.mjs TASK DEVICE ROUNDS FILE`. While it has the device it
// makes FILE, which must not be there. It says at the end how often it had the device. With 0 rounds it takes the device and keeps it.
import { rmSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { Devices, deviceLock } from "../src/locks.ts";
import { TaskFolder } from "../src/tasks.ts";

const [path, device, rounds, file] = process.argv.slice(2);
const devices = new Devices(new TaskFolder(path), process.env);
const lock = [deviceLock(device)];

if (rounds === "0") {
  console.log((await devices.take(lock)) ?? "has it");
  setInterval(() => {}, 1000);
} else {
  let had = 0;
  while (had < Number(rounds)) {
    if (!(await devices.take(lock))) {
      // Fails when the other one has it as well.
      writeFileSync(file, "", { flag: "wx" });
      await wait(Math.random() * 2);
      rmSync(file);
      devices.release();
      had++;
    }
    await wait(Math.random() * 4);
  }
  console.log(had);
}
