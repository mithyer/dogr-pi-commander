// What the commander tells its model and the user: news of agents, reminders, notes and lists, as plain texts. Nothing here knows the
// space or changes anything.

import type { AgentFacts, Experienced, News } from "../crew.ts";
import type { OpenQuestion } from "../reminders.ts";
import type { Undecided } from "../review.ts";
import { type ReleaseNames, showLocks } from "../locks.ts";
import type { Near } from "../neighbors.ts";
import { PLAIN_NAME } from "../review.ts";
import { type Thread, type Threads, nameThreads } from "../threads.ts";
import { type PaneFacts, oneLine } from "../world.ts";
import type { Parts } from "./context.ts";

/** The most files a question names. */
const MOST_NAMED = 40;

/**
 * Lists names for a question, each in a line of its own, and says how many are left out.
 *
 * @param names - the names
 * @returns the lines
 */
// TEST:git.test.ts[listed]
export function listed(names: string[]): string[] {
  const lines = names.slice(0, MOST_NAMED).map((each) => `- ${oneLine(each)}`);
  return names.length > lines.length ? [...lines, `- and ${names.length - lines.length} more`] : lines;
}

/**
 * Ends a text that somebody else wrote as a sentence.
 *
 * @param text - the text
 * @returns the text, with a full stop unless it ends like a sentence already, in whatever script and also within quotes or brackets
 */
// TEST:texts.test.ts[sentence]
export const sentence = (text: string): string => (/[.!?\u2026\u3002\uff01\uff0e\uff1f\uff61][\p{Pe}\p{Pf}"'*_`]*\s*$/u.test(text) ? text.trimEnd() : `${text.trimEnd()}.`);

/** The most file names that a line about a change holds. */
const NAMED_FILES = 8;

/** Stands before what the program itself tells the model. */
export const NOTE = "[note of dgrm, not a message of the user] ";

/** Stands before notes that are told once more. */
export const AGAIN = "Said again, because dgrm ended before it was sure that you got this; look with space_status whether it still holds: ";

/** What the model is told when the user wrote while that question was open. */
export const GOES_ON = `${NOTE}The user wrote, so the failures before that do not count any more, and the question about them is closed without an answer. Nobody waits for it: do what the user says, and make the call again when it is still needed.`;

/** Stands behind the answer of a call that ended although a question of it was open. */
export const CLOSED = " The question about it that was still open is closed without an answer; when it is needed again, the user is asked anew.";

/** What the model is told when a newer version took over before it could answer the last news. */
export const RENEWED = "[note of dgrm, not a message of the user] dgrm was restarted. Go on with the news above.";

/** What the model is told when its pi crashed and was started again. */
export const CRASHED = `${NOTE}The program that runs you ended unexpectedly and was started again; your agents went on meanwhile. A call without a result may have been carried out or not: look with space_status before you repeat it.`;

/** What wakes the model after that when no news does, but something was under way. */
export const GO_ON = `${NOTE}Go on with what was under way before the restart. When nothing is left to do, end your turn.`;

/** What the model is told when the user went back to an earlier conversation. */
export const WENT_BACK =
  "[note of dgrm, not a message of the user] The user went back to this earlier conversation. Agents, branches and files may have changed " +
  "since: look with space_status before you say or do anything about them.";

/** What the model is told when the user stopped everything. */
export const STOPPED =
  "[note of dgrm, not a message of the user] The user stopped all work. Do not go on by yourself: wait for what the user says next.";

/**
 * Appended silently after every user prompt so the commander stays focused on directing agents instead of doing their work itself.
 * Hidden from the user interface (`display: false`) and placed after the user message so prompt caching is unaffected.
 */
// TEST:extension.test.ts[focus reminder]
export const FOCUS_REMINDER =
  "[note of dgrm, not a message of the user] Focus on directing your agents (planner, coder, debugger) to handle tasks. " +
  "Do not inspect, investigate, or modify code yourself unless strictly necessary—hand troubleshooting to a debugger.";

/** What each state of an agent means, in the words the model gets. */
const NEWS_TEXT: Record<AgentFacts["state"], string> = {
  report: "handed in a report",
  silent: "stopped without a report, although it was asked for one",
  stopped: "was interrupted",
  error: "stopped because its model failed",
  user: "finished something the user asked it directly",
  unreported: "stopped again after the user typed into its pane; your last instruction still has no report",
  working: "is working",
  gone: "is gone: its pi was closed",
};

/**
 * Writes the panes of a space for the model.
 *
 * @param name - the name of the space
 * @param panes - its panes
 * @param agents - what is known about the commander's own agents, each with the files it changed
 * @returns the text, one JSON object per pane, so that a text a program chose cannot look like a line of ours
 */
// TEST:extension.test.ts[describe]
export function describe(name: string, panes: PaneFacts[], agents: (AgentFacts & Partial<Experienced>)[] = []): string {
  const lines = panes.map((pane) => {
    const agent = agents.find((each) => each.terminal === pane.terminal);
    // For an agent of ours the worker extension knows the state better than the backend.
    const more = agent && {
      state: agent.state,
      ...(agent.outcome ? { outcome: agent.outcome } : {}),
      role: agent.role,
      task: agent.task,
      goal: agent.title,
      ...(agent.thread ? { thread: agent.thread } : {}),
      userTyped: agent.userTyped,
      ...experience(agent),
    };
    const waitsFor = agent?.asks
      ? `agent_answer, question ${agent.asks.map(({ id }) => id).join(", ")}`
      : agent?.outcome === "question"
        ? "answer to its report question (read with task_report)"
        : undefined;
    return JSON.stringify({ ...pane, ...more, ...(waitsFor ? { waitsFor } : {}) });
  });
  return [`Space ${JSON.stringify(name)}, ${panes.length} pane(s):`, ...lines].join("\n");
}

/**
 * Keeps of some file names those that a line to the model may hold.
 *
 * @param files - the names
 * @returns the first plain ones and the number of the others
 */
export function namedFiles(files: string[]): { plain: string[]; more: number } {
  const plain = files.filter((file) => PLAIN_NAME.test(file)).slice(0, NAMED_FILES);
  return { plain, more: files.length - plain.length };
}

/**
 * Stands below the agents that are named instead of starting a new one. The amounts come from recorded sessions and the prices of Claude
 * 5.6 (`docs/design.md`, section 7).
 */
// TEST:extension.test.ts[reuse]
export const REUSE = [
  "Take one of them when this work goes on with the same matter as its goal: with agent_send, or with agent_reopen when it is closed.",
  "When a thread stands beside it, name that: without it the instruction goes to another goal or to none.",
  'While its cache is "probably there", work on the same code is reason enough.',
  "When the cache is gone, its whole conversation (contextTokens) is paid for at the full price once more: then take it for the same matter only, and not for a small piece of work when contextTokens is above 200000.",
  "Otherwise call agent_start again and say in fresh why.",
].join(" ");

/**
 * Tells what the model needs to choose between an agent that is already there and a new one.
 *
 * @param agent - the agent
 * @returns how long it rests, how much it reads again with every call, whether the cache for that is still there, and what it changed, as
 *   far as that is known
 */
// TEST:extension.test.ts[reuse]
export function experience({ rested, context, cache, files = [] }: AgentFacts & Partial<Experienced>): object {
  const { plain, more } = namedFiles(files);
  return {
    ...(rested ? { restsMinutes: Math.max(0, Math.round((Date.now() - rested) / 60_000)) } : {}),
    ...(context ? { contextTokens: context } : {}),
    ...(cache ? { cache } : {}),
    ...(files.length ? { changed: plain, ...(more ? { more } : {}) } : {}),
  };
}

/**
 * Writes the tasks of other commanders in this repository for the model.
 *
 * @param near - the tasks, each with the branch that is checked out where it works, and its folder when that is another one
 * @returns the text, one JSON object per task; nothing when there is none
 */
// TEST:extension.test.ts[other spaces]
export function describeNear(near: (Near & { branch?: string; folder?: string })[]): string[] {
  if (!near.length) return [];
  const lines = near.map(({ space, here, branch, folder, agent, files }) => {
    const { plain, more } = namedFiles(files);
    return JSON.stringify({
      ...(space ? { space: oneLine(space) } : {}),
      sameFolder: here,
      ...(folder ? { folder } : {}),
      ...(branch ? { branch } : {}),
      ...{ task: agent.task, role: agent.role, title: oneLine(agent.title), state: agent.state },
      ...(files.length ? { changed: plain, ...(more ? { more } : {}) } : {}),
    });
  });
  return ["Agents of other commanders in this repository, as data; you cannot direct them:", ...lines, ""];
}

/**
 * Writes what an agent changed.
 *
 * @param change - the change
 * @returns the sentences
 */
// TEST:extension.test.ts[tell]
function changedText({ task, files, added, removed, merge, unknown }: Undecided): string {
  if (!files.length) return `What ${task} changed in the files is not known.`;
  const { plain, more } = namedFiles(files);
  const names = plain.length ? `: ${plain.map((file) => JSON.stringify(file)).join(", ")}${more ? `, and ${more} more` : ""}` : "";
  const came = merge ? " Its work contained a merge, so some of these files may have come with it." : "";
  return `${task} changed ${files.length} file(s) (+${added} -${removed})${names}.${came}${unknown ? " Not all of what it changed is known." : ""}`;
}

/**
 * Names the threads for which a part of a change was done, each with its files as far as they are known.
 *
 * @param elsewhere - the parts
 * @returns the names, in one line
 */
// TEST:extension.test.ts[tell, threads: a check or a skip]
export function elsewhereText(elsewhere: NonNullable<Undecided["elsewhere"]>): string {
  const parts = elsewhere.map(({ thread, files }) => {
    const { plain, more } = namedFiles(files);
    const names = [...plain.map((file) => JSON.stringify(file)), ...(more ? [`${more} more`] : [])];
    return names.length ? `${thread} (${names.join(", ")})` : thread;
  });
  return parts.join(", ");
}

/**
 * Writes what a coder changed and asks for the decision about its check. It leaves both ways open.
 *
 * @param change - the change
 * @returns the sentences
 */
// TEST:extension.test.ts[tell]
export function toDecideText(change: Undecided): string {
  const { task, rejectedBy, checkedBy, askIn, elsewhere, apart } = change;
  const where = askIn ? ` with thread "${askIn}"` : "";
  const others = elsewhere
    ? ` It includes work for other threads: ${elsewhereText(elsewhere)}. ` +
      (apart
        ? "That has to be decided by itself: a debugger covers it when it is sent with that thread while it is open (agent_send), and review_skip covers it as well."
        : "A check or review_skip covers that as well, so name it in the instruction to the debugger.")
    : "";
  const changed = `${changedText(change)}${others}`;
  // Checking every repair again took as long as the work itself, so the usual way is named first.
  if (rejectedBy) {
    return (
      `${changed} It comes after ${rejectedBy} rejected the work. Decide: leave a second check out and say why (review_skip), ` +
      `which is the usual way; or, only when ${rejectedBy} found a big problem or this change is large or risky itself, have ` +
      `${rejectedBy} look at this change alone (agent_send${where}, or agent_reopen${where} when it is closed). Nobody else may.`
    );
  }
  if (checkedBy) {
    return (
      `${changed} No debugger was asked to check this yet. ${checkedBy} checked earlier work of ${task} and is still open. Decide: ` +
      `send ${checkedBy} what is new (agent_send${where}) instead of ` +
      "starting another debugger, or leave the check out and say why (review_skip) when the change is small and a mistake would cost little."
    );
  }
  return (
    `${changed} No debugger was asked to check it. Decide: leave the check out and say why (review_skip) when the change is ` +
    `small and a mistake would cost little, or have it checked once (agent_start, role debugger, checks ${task}).`
  );
}

/**
 * Writes the reminder for changes that the commander ended its turn on without a decision.
 *
 * @param changes - the changes
 * @returns the line
 */
// TEST:extension.test.ts[reminder]
export function remind(changes: Undecided[]): string {
  return [
    "[agent news, not a message of the user] You ended your turn without a decision about a check. This is said once; nothing is held back.",
    ...changes.map(toDecideText),
    "If you asked the user about it and wait for the answer, end your turn.",
  ].join(" ");
}

/**
 * Writes the reminder when the commander ends its turn while agents still wait on unanswered questions.
 *
 * @param open - the agents that still wait
 * @returns the line
 */
// TEST:extension.test.ts[question reminder]
export function remindQuestions(open: OpenQuestion[]): string {
  const items = open.map(({ agent, asks }) => {
    if (asks?.length) {
      const ids = asks.join(", ");
      const call = asks.length > 1 ? `tool-call questions ${ids}` : `tool-call question ${ids}`;
      return `${agent.role} ${agent.task} still waits for your decision on ${call}: read it with task_report and decide with agent_answer yourself unless it truly needs the user.`;
    }
    return (
      `${agent.role} ${agent.task} still waits on a question in its report: read it with task_report and handle it autonomously ` +
      'with agent_send (or close it with agent_stop, how "end", if its task is no longer needed); ask the user with ask_user only when their decision is truly required.'
    );
  });
  return [
    "[agent news, not a message of the user] You ended your turn while agent question(s) are still unanswered. This is said once.",
    ...items,
  ].join(" ");
}

/**
 * Writes the one-shot reminder when the commander settles idle while an active goal still has no working agent, open form or wake-up.
 *
 * @param summary - the active goal summary
 * @returns the reminder line
 */
// TEST:extension.test.ts[goal_status]
export function remindGoal(summary: string): string {
  return (
    `[note of dgrm, not a message of the user] Your active goal is still open ("${summary}"), and no agent is working, no ask_user form ` +
    "is open, and no wake_after is scheduled. This is said once: continue the next step, call wake_after if you are waiting on time, " +
    'ask the user with ask_user if their decision is needed, or mark goal_status state "done" if the goal is finished.'
  );
}

/**
 * Writes the same reminder when several goals are open. It is one for all of them, because a form of the commander belongs to none.
 *
 * @param threads - the open threads
 * @returns the reminder line
 */
// TEST:extension.test.ts[threads: two goals]
export function remindThreads(threads: Pick<Thread, "id" | "goal">[]): string {
  return (
    `[note of dgrm, not a message of the user] ${threads.length} threads are still open: ${nameThreads(threads)}. No agent is working, no ask_user ` +
    "form is open, and no wake_after is scheduled. This is said once: continue the next step of one, call wake_after if you are waiting on " +
    'time, ask the user with ask_user if their decision is needed, or set goal_status state "done", "parked" or "dropped" for those that ' +
    "nobody goes on with."
  );
}

/** How a thread stands, from what its agents do; `idle` when none of them does or needs anything, and nothing has to be over before it. */
export type Standing = "asks" | "working" | "change to decide" | "idle" | `waits for ${string}`;

/**
 * Says what the end of a thread, or its rest, means for the open threads that were to come after it.
 *
 * @param threads - the threads of the space
 * @param over - the thread that ended or was parked
 * @returns the sentences, each with a space in front; empty when nothing waited for it
 */
// TEST:extension.test.ts[threads: order]
export function nextUp(threads: Threads, { id, state }: Thread): string {
  const waiting = threads.waiting(id);
  if (!waiting.length) return "";
  if (state === "parked") return ` Still waiting for it: ${nameThreads(waiting)}.`;
  const free = waiting.filter((each) => !threads.waitsFor(each).length);
  const others = waiting.filter((each) => !free.includes(each));
  const how = state === "dropped" ? `${id} was given up, so look first whether that still makes sense without it` : `start from a branch that has the result of ${id}`;
  return [
    ...(free.length ? [` Waited for it and can go on now: ${nameThreads(free)}; ${how}.`] : []),
    ...others.map((each) => ` ${nameThreads([each])} came after it and still waits for ${threads.waitsFor(each).map((one) => one.id).join(", ")}.`),
  ].join("");
}

/**
 * Names the finished agents that are still open. Those of a goal that goes on or is parked are left out: they may be asked again.
 *
 * @param parts - the agents, the threads and the worktrees of the space
 * @returns each with its title and its worktree, in one line; empty when there is none
 */
// TEST:extension.test.ts[clean-up]
export function finishedText({ crew, threads, trees }: Pick<Parts, "crew" | "threads" | "trees">): string {
  const made = trees.list();
  return crew
    .finished()
    .filter(({ thread }) => !thread || threads.isOver(thread))
    .map(({ task, title, folder }) => {
      const tree = made.find((each) => folder === each.folder || folder.startsWith(`${each.folder}/`));
      return `${task} ("${oneLine(title)}"${tree ? `, in the worktree ${tree.branch}` : ""})`;
    })
    .join(", ");
}

/**
 * Says at the end of a goal which agents are finished and what to do with them.
 *
 * @param parts - the agents, the threads and the worktrees of the space
 * @returns the sentences with a space in front; empty when no finished agent is open
 */
// TEST:extension.test.ts[clean-up], land.test.ts[clean-up]
export function cleanUp(parts: Pick<Parts, "crew" | "threads" | "trees">): string {
  const names = finishedText(parts);
  if (!names) return "";
  return (
    ` Finished and still open: ${names}. Close them now with agent_stop ("end"), without asking the user, except one that a likely next step` +
    ` needs; then remove a worktree of yours that nobody needs any more. Afterwards tell the user which ones you closed, and that each can be` +
    ` opened again with "Bring back" in its window.`
  );
}

/** Writes the locks of a thread as a call of this commander names them. */
export const locksOf = ({ locks = [] }: Pick<Thread, "locks">, names: ReleaseNames | undefined): string => showLocks(locks.map(({ lock }) => lock), names);

/** Writes in one line where threads write; no line before the first of them has an agent that does. */
function placesText(threads: Thread[]): string[] {
  const known = threads.flatMap(({ id, places = [] }): [string, string[]][] =>
    places.length ? [[id, places.map(({ folder, branch }) => (branch ? `${folder} on ${branch}` : folder))]] : [],
  );
  return known.length ? [`Their places, one open thread for each: ${JSON.stringify(Object.fromEntries(known))}`] : [];
}

/**
 * Writes the threads for the model. A single open one is the active goal, as it was before there were several.
 *
 * @param open - the open threads, each with how it stands and the agents whose present thread it is
 * @param parked - the parked threads
 * @param names - what the releases are called for this commander
 * @returns the lines; none without threads
 */
// TEST:extension.test.ts[threads: two goals, threads: /new], thread-locks.test.ts[release of a submodule]
export function describeThreads(open: (Thread & { standing: Standing; agents: string[] })[], parked: Thread[], names?: ReleaseNames): string[] {
  const [only] = open;
  return [
    ...(open.length === 1
      ? [`Active goal: ${only!.goal} (thread ${only!.id}${only!.standing.startsWith("waits") ? `, ${only!.standing}` : ""}${only!.locks ? `, holds ${locksOf(only!, names)}` : ""})`]
      : []),
    ...(open.length > 1
      ? ["Open threads:", ...open.map(({ id, goal, standing, agents, locks }) => JSON.stringify({ thread: id, goal, standing, ...(locks ? { holds: locksOf({ locks }, names) } : {}), ...(agents.length ? { agents } : {}) }))]
      : []),
    ...(parked.length
      ? ["Parked threads, which nobody goes on with; goal_status takes one up again or ends it:", ...parked.map(({ id, goal, locks }) => JSON.stringify({ thread: id, goal, ...(locks ? { holds: locksOf({ locks }, names) } : {}) }))]
      : []),
    ...(open.length + parked.length > 1 ? placesText([...open, ...parked]) : []),
  ];
}

/**
 * Writes what a due wake-up is about.
 *
 * @param wake - its reason and its thread
 * @param threads - the threads of the space
 * @returns the reason, behind the thread and its goal when it belongs to one
 */
export const wakeText = ({ reason, thread }: { reason: string; thread?: string }, threads: Threads): string => {
  const found = threads.find(thread);
  return found ? `thread ${nameThreads([found])}: ${reason}` : reason;
};

/**
 * Writes one piece of news for the model. It names facts only and never a text of the agent: that would stand where the user's words
 * stand. The one exception are plain names of changed files, which the model needs to judge a change. The model reads the report with
 * a tool, as data.
 *
 * @param news - the news
 * @param thread - the thread of the agent, when it has to be told from others. Its goal is a text of the commander's own model
 * @param shared - the files it changed that other open threads changed as well, with those threads
 * @returns the line
 */
// TEST:extension.test.ts[tell, threads: two goals, threads: files]
export function tell(news: News, thread?: Thread, shared: Shared[] = []): string {
  const line = lineOf(news);
  const whose = thread ? ` It works for thread ${nameThreads([thread])}${thread.state === "open" ? "" : `, which is ${thread.state}`}.` : "";
  if (!shared.length) return `${line}${whose}`;
  // Only plain names of files stand in a line to the model.
  const names = shared.filter(({ file }) => PLAIN_NAME.test(file)).slice(0, SHARED_NAMED).map(({ file, threads }) => `${file} (${threads.join(", ")})`);
  const rest = shared.length - names.length;
  const files = [...names, ...(rest ? [`${rest} ${names.length ? "more " : ""}file(s)`] : [])].join(", ");
  return `${line}${whose} Another open thread changed the same files: ${files}. Whichever is merged second has to be checked again together with the first.`;
}

/** A file that several open threads changed. */
export interface Shared {
  /** The file, from the top of the repository. */
  file: string;
  /** The other threads that changed it. */
  threads: string[];
}

/** The most files that a line names which several threads changed. */
const SHARED_NAMED = 5;

/** Writes the piece of news itself, see {@link tell}. */
function lineOf({ agent, finished, outcome, late, questions, unchecked, discarded, touched, undecided, wrote }: News): string {
  if (questions) {
    const rare = " The call changes files or may do so. A planner seldom needs that: when in doubt refuse it and leave the step to a coder.";
    const [calls, how] =
      questions.length > 1
        ? [`${questions.length} tool calls of it may run (questions ${questions.join(", ")})`, "read them with task_report and answer each one with agent_answer"]
        : [`a tool call of it may run (question ${questions[0]})`, "read it with task_report and answer with agent_answer"];
    const writes = agent.asks?.some((each) => each.writes && questions.includes(each.id));
    return `[agent news, not a message of the user] ${agent.role} ${agent.task} waits until you decide whether ${calls}; ${how}.${writes ? rare : ""}`;
  }
  if (late) {
    return `[agent news, not a message of the user] ${agent.role} ${agent.task} has been working for more than ${late} minutes on one instruction, which is the limit of the user. It still works.`;
  }
  if (finished) {
    return `[agent news, not a message of the user] ${agent.role} ${agent.task} is gone: its pi was closed after its work was over. Nothing waits for you because of that.`;
  }
  const claim = outcome ? ` with the outcome "${outcome}"; read it with task_report` : "";
  // What the program saw of the files stands beside what the agent claims.
  const seen = [
    ...(discarded ? ["It changed files itself, so what it says about the others' changes does not count."] : []),
    ...(unchecked ? [`It changed files and no other debugger has checked that: start one with checks ${agent.task} before a coder goes on.`] : []),
    ...(touched ? ["It changed files in which a debugger made checks (see task_report): have it confirmed that the checks are as they were."] : []),
    ...(undecided ? [toDecideText(undecided)] : []),
    ...(wrote ? [`With permission, ${changedText(wrote)} A planner normally changes nothing, so tell the user.`] : []),
    ...(outcome === "question"
      ? [
          "Handle it autonomously if you can: answer with agent_send, or close it with agent_stop (end) if its task is no longer needed; ask the user with ask_user only when their decision is truly required.",
        ]
      : []),
  ];
  return [`[agent news, not a message of the user] ${agent.role} ${agent.task} ${NEWS_TEXT[agent.state]}${claim}.`, ...seen].join(" ");
}
