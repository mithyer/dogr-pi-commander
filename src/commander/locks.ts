// The locks as the commander handles them: how a call names them, who has one, and what a thread or an agent gets, waits for or gives back.
// The files behind them are in src/locks.ts.

import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { StillOpen } from "../ask.ts";
import type { Crew } from "../crew.ts";
import {
  type Holder, type KnownLock, type Looker, NO_LOCK, Taken, addLock, circleOf, claim, describeHolder, holdersOf, isNamed, knownLocks,
  noteRoot, ownLocks, projectLock, projectOf, readLocks, releaseLock, releaseNames, releaseOf, showLocks, takenFrom, waitersFor,
} from "../locks.ts";
import { purpose } from "../purpose.ts";
import type { SpaceScope } from "../scope.ts";
import { tasksPlace } from "../tasks.ts";
import { NONE, type Thread, nameThreads } from "../threads.ts";
import { oneLine } from "../world.ts";
import { locksOf } from "./texts.ts";
import type { Context, Parts } from "./context.ts";
import type { Messages } from "./messages.ts";

/** The longest text about what a lock protects, in characters. Every commander of the project reads it. */
const LONGEST_PROTECTS = 200;

/** How long a thread that is taken up again waits for somebody who is just taking over a lock of it, in milliseconds, and how often it looks. */
const [DECIDED_WITHIN, DECIDED_LOOK] = [2_000, 100];

/** A lock of a thread of this space that somebody is just taking over, and what is said about it. */
type BeingTaken = { thread: string; lock: string; text: string };

/**
 * Makes what handles the locks of the agents and threads of this commander.
 *
 * @param context - what the parts of the commander share
 * @param messages - what brings news and answers to the model
 * @returns what names, takes and gives back locks, and the parameters of tools that name them
 */
export function keepLocks(context: Context, messages: Messages) {
  const { askBeside } = messages;

  /** The circle that each thread was told of last. Only in memory: whether one was told at all stands with the thread. */
  const circles = new Map<string, string>();

  /** Writes locks as a call of this commander names them. */
  const lockText = (locks: string[]): string => showLocks(locks, context.releases);

  /** Writes the locks of a thread as a call of this commander names them. */
  const heldText = (thread: Pick<Thread, "locks">): string => locksOf(thread, context.releases);

  /** Says who holds a lock, with the name that a call of this commander uses. */
  const holderText = (holder: Holder): string => describeHolder(holder, context.releases);

  /**
   * Looks up what the releases are called for this commander: its submodules can change at any time.
   *
   * @param scope - the space
   * @param home - the folder of the commander
   */
  // TEST:thread-locks.test.ts[release of a submodule]
  const nameReleases = async (scope: SpaceScope, home: string): Promise<void> => {
    const inside: { path: string; data: string }[] = [];
    for (const { path, folder } of await scope.submodules(home)) {
      const data = (await scope.repository(folder))?.data;
      if (data) inside.push({ path, data });
    }
    context.releases = releaseNames((await scope.repository(home))?.data, inside);
  };

  /** Tells the commander what an agent has to itself now. */
  const lockLine = (locks: string[]): string[] => (locks.length ? [`It holds ${lockText(locks)} until it comes to rest.`] : []);

  /** Tells the commander what an agent that had come to rest does not have any more, because it may believe that the agent still worked. */
  const lostLine = (locks: string[]): string[] =>
    locks.length ? [`It had come to rest and does not hold ${lockText(locks)} any more. If it needs that for this, send the same again with locks.`] : [];

  /** Finds the project of the commander, which has the names of locks. A folder without git is a project of its own. */
  const projectAt = async (scope: SpaceScope, home: string): Promise<string> => projectOf((await scope.repository(home))?.data ?? home);

  /** Writes a name of the project with what it protects. */
  const knownText = ({ name, protects }: KnownLock): string => `${name}${protects ? ` (${JSON.stringify(protects)})` : ""}`;

  /**
   * Makes the full names of the locks in a call. A name that the project does not know is refused with those that it knows, because the same
   * thing under two names is not protected. Nothing is written by that.
   *
   * @param parts - the space
   * @param params - `locks` as the call has them, and `newLock`, which says what a new name protects
   * @param home - the folder of the commander
   * @param folder - the folder of the work, whose repository `release` means
   * @returns the full names, and `remember`, which adds the new ones to those of the project
   */
  // TEST:thread-locks.test.ts[a name, a name that is refused]
  const findLocks = async ({ scope }: Parts, params: { locks?: unknown; newLock?: string }, home: string, folder = home): Promise<{ full: string[]; remember: () => void }> => {
    const names = readLocks(params.locks);
    const named = names.filter(isNamed);
    const project = named.length ? await projectAt(scope, home) : "";
    const protects = oneLine(params.newLock ?? "");
    let fresh: string[] = [];
    if (named.length) {
      const known = knownLocks(process.env, project);
      fresh = named.filter((name) => !known.some((each) => each.name === name));
      if (fresh.length && !protects) {
        const there = known.length ? `Known: ${known.map(knownText).join(", ")}.` : "It has none yet.";
        throw new Error(
          `This project has no lock named ${fresh.join(", ")}. ${there} Take one of these when it is about the same thing. Otherwise call this again and say in ` +
            "newLock what the new name protects: every commander in this project sees it from then on.",
        );
      }
    }
    const full: string[] = [];
    for (const name of names) {
      const path = releaseOf(name);
      if (path === undefined) full.push(isNamed(name) ? projectLock(project, name) : name);
      else {
        const place = path ? (await scope.submodules(home)).find((each) => each.path === path)?.folder : folder;
        const data = place && (await scope.repository(place))?.data;
        if (!data) throw new Error(path ? `No submodule ${JSON.stringify(path)} is checked out in your folder.` : `${folder} is in no git repository, so there is no release to lock.`);
        full.push(releaseLock(data));
      }
    }
    // What is said about a release has to have its name, also for a submodule that came only now.
    if (names.some((name) => releaseOf(name) !== undefined)) await nameReleases(scope, home);
    const remember = () => {
      for (const name of fresh) addLock(process.env, project, name, protects.slice(0, LONGEST_PROTECTS), scope.key);
    };
    return { full: [...new Set(full)], remember };
  };

  /** Makes the full names of the locks for an agent, see `findLocks`. A new name is known from then on, also when the agent has to wait. */
  const lockNames = async (...args: Parameters<typeof findLocks>): Promise<string[]> => {
    const { full, remember } = await findLocks(...args);
    remember();
    return full;
  };

  /** From where a thread of this space looks at the locks. */
  const lookerFor = (scope: SpaceScope, thread: string | undefined) => ({ env: process.env, place: tasksPlace(process.env, scope.key), thread });

  /**
   * Looks how it stands with the locks that open threads wait for, and remembers what is told. Each thing is told once for as long as it stays
   * as it is. A thread whose locks are free does not wait any more.
   *
   * @param parts - the space with its threads
   * @param only - the one thread to look at; left out, all of them
   * @returns what is new, each with the words for the model and for the user
   */
  // TEST:thread-locks.test.ts[another commander, left behind, behind a parked thread, waiting behind a parked thread, a circle, two circles]
  const waitNews = ({ scope, threads }: Parts, only?: string): { free: boolean; text: string; shows: string }[] =>
    threads.open.flatMap((thread): { free: boolean; text: string; shows: string }[] => {
      if (!thread.waits || (only !== undefined && thread.id !== only)) return [];
      const { locks, told = [] } = thread.waits;
      const looker = lookerFor(scope, thread.id);
      const who = nameThreads([thread]);
      const names = lockText(locks);
      const holders = holdersOf(locks, looker);
      if (!holders.length) {
        const others = waitersFor(locks, looker);
        threads.wait(thread.id, []);
        const more = others.length ? ` Others wait for it as well: ${others.join(", ")}.` : "";
        const text = `${names} is free now, and thread ${who} waited for it: name it in locks again.${more}`;
        return [{ free: true, text, shows: `${names} is free, and ${who} waited for it.` }];
      }
      const left = holders.every(({ claim }) => claim?.left);
      // An open thread behind a parked one is not left behind, so nobody can take its lock over. But it does not go on by itself either.
      const stalled = !left && holders.every(({ claim }) => claim?.left || claim?.behind);
      const circle = circleOf(looker, context.releases);
      const now = [...(left ? (["left"] as const) : []), ...(stalled ? (["stalled"] as const) : []), ...(circle ? (["circle"] as const) : [])];
      if (now.join() !== told.join()) threads.wait(thread.id, locks, now);
      // Once one circle is open another one can be left, and that is news.
      const before = circles.get(thread.id);
      if (circle) circles.set(thread.id, circle.way);
      else circles.delete(thread.id);
      const inCircle = circle && (!told.includes("circle") || (before !== undefined && before !== circle.way)) ? circle : undefined;
      const nobody = (left && !told.includes("left")) || (stalled && !told.includes("stalled"));
      const news = [
        ...(left && !told.includes("left")
          ? [`Nobody goes on with what thread ${who} waits for: ${holders.map(holderText).join(" ")} goal_status, state "active", thread "${thread.id}" with locks can take it over; the program asks the user.`]
          : []),
        ...(stalled && !told.includes("stalled")
          ? [
              `What thread ${who} waits for does not come free by itself: ${holders.map(holderText).join(" ")} An open thread cannot lose its lock to another one. Its commander has to take up or ` +
                `end what is parked, end that order (after ["${NONE}"]), or give the lock back. When it is not yours, tell the user.`,
            ]
          : []),
        ...(inCircle
          ? [
              `These threads wait for each other, so none of them can go on: ${inCircle.way}. ${inCircle.gives} was the last of them to get what another one waits for (${inCircle.locks}) and should ` +
                `give way: its commander gives that back (goal_status with locks that leave it out, or ["${NO_LOCK}"]) or parks and lets it be taken over.`,
            ]
          : []),
      ];
      const shows = [
        ...(nobody ? [`${who} waits for ${names}, and nobody goes on there: ${holders.map(holderText).join(" ")}`] : []),
        ...(inCircle ? [`These threads wait for each other: ${inCircle.way}.`] : []),
      ];
      return news.length ? [{ free: false, text: news.join(" "), shows: shows.join(" ") }] : [];
    });

  /** Says what an end, a rest or a landing means for the threads that waited for a lock; each sentence with a space in front. */
  const waitText = (parts: Parts): string => waitNews(parts).map(({ text }) => ` ${text}`).join("");

  /**
   * Has a thread wait for locks that somebody else has.
   *
   * @param parts - the space with its threads
   * @param id - the thread, if any
   * @param locks - the full names of what it was refused
   * @param holders - who has them now
   * @returns who else waits, and what happens next
   */
  // TEST:thread-locks.test.ts[a thread, left behind]
  const waitFor = (parts: Parts, id: string | undefined, locks: string[], holders: Holder[] = []): string => {
    const others = waitersFor(locks, lookerFor(parts.scope, id));
    const also = others.length ? ` Also waiting for it: ${others.join(", ")}.` : "";
    // Others name whoever waits and look for circles, so they have to find these threads although nothing is held here.
    noteRoot(process.env, tasksPlace(process.env, parts.scope.key));
    if (!parts.threads.wait(id, locks)) {
      const left = holders.length > 0 && holders.every(({ claim }) => claim?.left);
      return left
        ? `${also} Nobody goes on with that. goal_status, state "active", with a summary and locks ${JSON.stringify([...new Set(holders.map(({ lock }) => lockText([lock])))])} can take it over for a thread; the program asks the user.`
        : `${also} Do something else meanwhile, or look again later (wake_after).`;
    }
    const [news] = waitNews(parts, id);
    return `${also} ${news ? news.text : `${id} waits for it: you are woken when it is free. Do something else meanwhile.`}`;
  };

  /**
   * Leaves out the locks that whoever wants them has already, or its own agents: they are not what it waits for.
   *
   * @param locks - the full names
   * @param wants - from where the one that wants them looks
   * @returns the others
   */
  // TEST:thread-locks.test.ts[waiting for more]
  const notItsOwn = (locks: string[], wants: Looker): string[] => {
    const own = ownLocks(locks, wants);
    return locks.filter((lock) => !own.includes(lock));
  };

  /**
   * Does a step that needs locks for an agent. When somebody has one of them the thread waits for it from then on.
   *
   * @param parts - the space with its threads
   * @param id - the thread of the instruction, if any
   * @param locks - the full names
   * @param step - the step
   * @param task - the task of the agent, when it is there already
   * @returns what the step returns
   */
  // TEST:thread-locks.test.ts[a thread]
  const orWait = async <T>(parts: Parts, id: string | undefined, locks: string[], step: () => T | Promise<T>, task?: string): Promise<T> => {
    try {
      return await step();
    } catch (error) {
      if (!(error instanceof Taken)) throw error;
      const looker = lookerFor(parts.scope, id);
      const wants = { ...looker, ...(task ? { self: join(looker.place, task) } : {}) };
      const held = holdersOf(locks, wants);
      // It was the folder, or whoever claimed the lock at the same moment gave it back.
      if (!held.length) throw error;
      throw new Error(`${error.message}${waitFor(parts, id, notItsOwn(locks, wants), held)}`);
    }
  };

  /** Ends the waiting of a thread whose agent got what it waited for. What the agent had before is not that: another one waits for it. */
  // TEST:thread-locks.test.ts[two agents of one thread]
  const gotLocks = ({ threads }: Parts, id: string | undefined, locks: string[]): void => {
    if (threads.find(id)?.waits?.locks.every((lock) => locks.includes(lock))) threads.wait(id, []);
  };

  /** Names the thread that takes a lock over, as seen from this space. */
  const takerText = ({ by, space }: { by: string; space?: string }): string =>
    `thread ${by}${space === undefined ? "" : ` of another commander (space ${JSON.stringify(oneLine(space))})`}`;

  /**
   * Removes the locks that others took over from threads of this space.
   *
   * @param parts - the space with its threads
   * @returns a sentence for each
   */
  // TEST:thread-locks.test.ts[taking over]
  const lostLocks = ({ scope, threads }: Parts): string[] => {
    if (![...threads.open, ...threads.parked].some(({ locks }) => locks)) return [];
    const { env, place } = lookerFor(scope, undefined);
    return takenFrom(env, place).flatMap(({ thread, lock, at, claiming, ...taker }) =>
      claiming || !threads.loseLock(thread, lock, at) ? [] : [`${thread} does not hold ${lockText([lock])} any more: with the yes of the user ${takerText(taker)} took it over.`],
    );
  };

  /** Finds which locks of this space somebody is just taking over; each with a sentence for the model and the user. */
  // TEST:thread-locks.test.ts[a taking over that stands still]
  const undecidedLocks = (scope: SpaceScope): BeingTaken[] => {
    const { env, place } = lookerFor(scope, undefined);
    return takenFrom(env, place).flatMap(({ thread, lock, claiming, ...taker }) =>
      claiming ? [{ thread, lock, text: `It is not decided yet whether ${thread} still holds ${lockText([lock])}: with the yes of the user ${takerText(taker)} is taking it over. Do not count on it before space_status says no more of that.` }] : [],
    );
  };

  /**
   * Waits until nobody is just taking over a lock of this space, so that a thread that goes on knows what it has. Whoever takes it over
   * may stand still, so it never waits longer than `DECIDED_WITHIN`.
   *
   * @param scope - the space
   * @returns what is still not decided then
   */
  // TEST:thread-locks.test.ts[taking over, a taking over that stands still]
  const decided = async (scope: SpaceScope): Promise<BeingTaken[]> => {
    context.deciding++;
    try {
      for (const end = Date.now() + DECIDED_WITHIN; ; await wait(DECIDED_LOOK)) {
        const left = undecidedLocks(scope);
        if (!left.length || Date.now() >= end) return left;
      }
    } finally {
      context.deciding--;
    }
  };

  /**
   * Gives a thread the locks that it wants from now on, all that are new or none, and gives back the others.
   *
   * @param parts - the space with its agents and threads
   * @param id - the thread, which is open
   * @param locks - the full names of all that it is to have
   * @param ctx - the context of the call
   * @param unsure - those of its locks that somebody may be taking over; they are not said to be held
   * @param call - the call, as in `Matter`
   * @returns what the model is told
   * @throws StillOpen when the user was asked and has not answered yet
   * @throws Error when it would give back a lock while an agent of it works
   */
  // TEST:thread-locks.test.ts[a thread, taking over]
  const holdLocks = async (parts: Parts, id: string, locks: string[], ctx: ExtensionContext, unsure: string[], call: string): Promise<string> => {
    const { scope, crew, threads } = parts;
    /** Leaves out what may be lost already. */
    const sure = (all: string[]) => all.filter((lock) => !unsure.includes(lock));
    const has = (threads.find(id)?.locks ?? []).map(({ lock }) => lock);
    const back = has.filter((lock) => !locks.includes(lock));
    if (back.length) mayGiveBack(crew, id, lockText(back));
    const missing = locks.filter((lock) => !has.includes(lock));
    const looker = { ...lookerFor(scope, id), whole: true };
    const holders = holdersOf(missing, looker);
    const claimOf = ({ lock, task, claim }: Holder) => `${claim?.place}\0${task}\0${lock}\0${claim?.at}`;
    /** What it waits for when it is refused: not for what its own agents use, which does not keep it from anything. */
    const wanted = () => notItsOwn(missing, looker);
    const nothing = `${id} did not get ${lockText(missing)}${sure(has).length ? ` and still has ${lockText(sure(has))}` : ""}.`;
    if (holders.some(({ claim }) => !claim?.left)) return `${nothing} ${holders.map(holderText).join(" ")}${waitFor(parts, id, wanted())}`;
    if (holders.length) {
      const text = [
        ...holders.map(holderText),
        "",
        `Something may be half done there, such as a release. Let ${nameThreads([threads.find(id)!])} take over ${lockText(missing)}? The other thread loses it and is told.`,
      ];
      /** Has it wait for the locks all the same: the other thread may give them back first. */
      const queue = () => {
        // Others have to find who waits, also when nothing is held here.
        noteRoot(process.env, looker.place);
        threads.wait(id, wanted(), ["left"]);
      };
      const goal = `let ${nameThreads([threads.find(id)!])} take over ${lockText(missing)}`;
      const about = {
        ...{ call, step: "takingOver", goal, thread: id, bound: true, facts: [missing, holders.map((each) => [claimOf(each), each.claim?.left])] },
        // The thread is there by now. With the parameters of the first call a second one could be opened.
        ...{ again: `goal_status for ${id}`, same: `with state "active", thread "${id}" and the same locks, and nothing else` },
      };
      let yes: boolean;
      try {
        yes = await askBeside(parts, ctx, "takingOver", `${purpose(`give locks to ${nameThreads([threads.find(id)!])}`)}\n\n${text.join("\n")}`, about);
      } catch (error) {
        if (!(error instanceof StillOpen)) throw error;
        if (threads.find(id)?.state === "open") queue();
        throw new StillOpen(`${nothing} ${error.message} The thread is ${id}; it waits for the lock meanwhile, and you are told when that is free without an answer.`);
      }
      if (threads.find(id)?.state !== "open") return `${nothing} ${id} is not open any more.`;
      if (!yes) {
        queue();
        return `${nothing} The user does not want it taken over. Ask how to go on; you are told when it is free.`;
      }
    }
    const agreed = new Set(holders.map(claimOf));
    if (missing.length) {
      noteRoot(process.env, looker.place);
      try {
        await claim({
          look: () => {
            // The other commander may have come back while the user was asked.
            const other = holdersOf(missing, looker).find((each) => !each.claim?.left || !agreed.has(claimOf(each)));
            return other && holderText(other);
          },
          take: () => threads.claimLocks(id, missing, holders.map(({ lock, task, claim }) => ({ place: claim!.place, thread: task, lock, at: claim!.at }))),
          giveBack: () => threads.unclaimLocks(id),
        });
      } catch (error) {
        if (!(error instanceof Taken)) throw error;
        return `${nothing} ${error.message}${waitFor(parts, id, wanted())}`;
      }
    }
    threads.keepLocks(id, locks);
    // Whoever says what it wants from now on does not wait for what it wanted before.
    threads.wait(id, []);
    return [
      ...(sure(locks).length ? [`${id} holds ${lockText(sure(locks))} until it gives that back or is over, also while it is parked.`] : locks.length ? [] : [`${id} holds no lock.`]),
      ...(holders.length ? [`Taken over, after the program asked the user and the user said yes: ${holders.map(({ lock, task, space }) => `${lockText([lock])} from ${task}${space === undefined ? "" : ` of the space ${JSON.stringify(oneLine(space))}`}`).join(", ")}. Look first what was left half done there.`] : []),
      ...(back.length ? [`Given back: ${lockText(back)}.`] : []),
    ].join(" ");
  };

  /** Makes sure that no agent of a thread works on what the locks protect while they are given back. */
  // TEST:thread-locks.test.ts[a thread]
  const mayGiveBack = (crew: Crew, id: string, locks: string): void => {
    const working = crew.list().filter((agent) => agent.thread === id && agent.state === "working").map(({ task }) => task);
    if (working.length) throw new Error(`${id} holds ${locks} and ${working.join(", ")} still works for it. Wait for the report, or interrupt it first.`);
  };

  /**
   * Makes sure that a step of a release does not go in between that of somebody else, an agent of the same thread included.
   *
   * @param parts - the space with its threads
   * @param folder - the folder of the repository
   * @param named - the thread that the call names, if any
   * @param home - the folder of the commander
   * @throws Error that says who holds the release
   */
  // TEST:thread-locks.test.ts[a tag, release of a submodule]
  const mayRelease = async ({ scope, threads }: Parts, folder: string, named: string | undefined, home: string): Promise<void> => {
    const id = named === undefined || named === NONE ? undefined : threads.mustBeOpen(named).id;
    const data = (await scope.repository(folder))?.data;
    if (!data || !holdersOf([releaseLock(data)], lookerFor(scope, id)).length) return;
    await nameReleases(scope, home);
    // Looked at last, so that nothing goes in between.
    const [holder] = holdersOf([releaseLock(data)], lookerFor(scope, id));
    if (!holder) return;
    const next = holder.claim?.left
      ? `goal_status with locks ${JSON.stringify([lockText([holder.lock])])} can have a thread take it over; the program asks the user.`
      : holder.claim && holder.space === undefined
        ? `When this belongs to that, name thread "${holder.task}".`
        : "A tag now could get into that release.";
    throw new Error(`${holderText(holder)} ${next}`);
  };

  /** The parameter with what an agent needs for itself during an instruction. */
  const locks = {
    type: "array",
    items: { type: "string" },
    description:
      'What this agent alone may use while it works on this instruction: a device as "device:" and the id, for example device:emulator-5554; "release" for ' +
      'version and tags of the repository it works in; or a name of the project for anything else there is only one of, for example "staging". ' +
      "A device is needed here when it is used with shell commands (xcodebuild, simctl, adb), which nobody can see. Calls of a tool with a device take it " +
      "by themselves. It is refused while another agent or thread on this computer, also of another commander, has it",
  };

  /** The parameter that says what a new name of a lock is for. */
  const newLock = {
    type: "string",
    description: "Only after a name in locks was refused as unknown and none of the known ones is about the same: what it protects, in one sentence",
  };

  /** The parameter that names the thread to which a tag belongs. */
  const releasing = { type: "string", description: 'The thread this tag belongs to, for example t1. Needed only while a thread holds the lock "release" of this repository' };

  return {
    lockText, heldText, nameReleases, lockLine, lostLine, projectAt, findLocks, lockNames, lookerFor, waitNews, waitText, orWait, gotLocks,
    lostLocks, undecidedLocks, decided, holdLocks, mayGiveBack, mayRelease, locks, newLock, releasing,
  };
}

/** What handles the locks, see {@link keepLocks}. */
export type Locking = ReturnType<typeof keepLocks>;
