// The tools with which the commander takes steps in git: worktrees, branches, commits, pushes, pulls and tags. Landing is in landing.ts.

import { purpose } from "../purpose.ts";
import { differences, headTree, snapshot } from "../snapshot.ts";
import { NONE } from "../threads.ts";
import { oneLine } from "../world.ts";
import { listed } from "./texts.ts";
import type { Parts } from "./context.ts";
import type { Messages } from "./messages.ts";
import type { Locking } from "./locks.ts";
import type { Tooling } from "./tooling.ts";
import type { Rules } from "./rules.ts";

/** The longest message of a commit or tag. The user has to be able to read it. */
const LONGEST_MESSAGE = 4_000;

/**
 * Checks the message of a commit or tag. The user reads it in a question, so nothing in it may hide or move text.
 *
 * @param message - the message
 * @returns the message without space around it
 * @throws Error when it is empty, too long or has control characters
 */
// TEST:git.test.ts[commit]
function messageOf(message: string): string {
  const text = message.trim();
  if (!text) throw new Error("The message is empty.");
  if (text.length > LONGEST_MESSAGE) throw new Error(`The message is longer than ${LONGEST_MESSAGE} characters.`);
  if (/[^\P{C}\n]/u.test(text)) throw new Error("The message has characters that cannot be shown.");
  return text;
}

/**
 * Registers the tools for git.
 *
 * @param messages - what brings news and answers to the model
 * @param locking - what handles the locks
 * @param tooling - what the tools are made of
 * @param rules - what has to be right before an agent works or files change
 */
export function gitTools(messages: Messages, locking: Locking, tooling: Tooling, rules: Rules): void {
  const { asking, askBeside } = messages;
  const { mayRelease, releasing } = locking;
  const { tool, placeOf, submodule, namedThread, why } = tooling;
  const { settle, mayMove } = rules;

  /** The parameters of a tool that makes a branch. */
  const newBranch = {
    branch: { type: "string", description: "The name of the new branch, in the way this repository names its branches" },
    base: { type: "string", description: "The branch or commit it starts from. Left out: the commit that is checked out there" },
    submodule,
  };

  tool(
    "worktree_add",
    "Makes a new branch with a folder of its own, for a task that changes files while another one does. It starts without anything git " +
      "ignores (dependencies, build output, local settings), without submodules and without changes that are not committed.",
    newBranch,
    async (parts, params, ctx) => {
      const { folder } = await placeOf(parts, { submodule: params.submodule }, ctx.cwd);
      const base = await parts.scope.localBranch(folder, params.base);
      const tree = await parts.trees.add(folder, params.branch, params.base);
      parts.threads.made({ data: tree.data, branch: tree.branch, ...(base ? { base } : {}) });
      const changed = (await parts.scope.folderFacts(folder))?.changed ?? 0;
      return [
        `Made the worktree ${tree.folder} with the new branch ${tree.branch}. Start agents in it with the parameter worktree.`,
        ...(changed ? [`${changed} file(s) in ${folder} have changes that are not committed; the worktree does not have them.`] : []),
      ].join("\n");
    },
    ["base", "submodule"],
  );

  tool(
    "worktree_remove",
    "Removes the folder of a worktree you made, and its card in Dogr Desktop. The branch and its commits stay. It is refused while a pane is open there or while files " +
      "in it are not committed; ignored files in it are deleted.",
    { branch: { type: "string", description: "The branch the worktree was made for" } },
    async ({ trees, threads }, params) => {
      const { folder, outside } = await trees.remove(params.branch);
      threads.leave(folder);
      const branch = `The branch ${params.branch} is still there.`;
      if (!outside) return `Removed ${folder}. ${branch}`;
      return `${folder} was gone already, so you did not remove it. ${branch} If Dogr Desktop still shows its card, the user decides there what becomes of it.`;
    },
  );

  tool(
    "branch_add",
    "Makes a new branch in your folder and switches to it. The user sees this folder, so agree on the name first. It is refused while " +
      "one of your agents changes the folder.",
    { ...newBranch, why },
    async (parts, params, ctx) => {
      const { scope } = parts;
      const { folder } = await placeOf(parts, { submodule: params.submodule }, ctx.cwd);
      const git = await scope.folderFacts(folder);
      if (!git) throw new Error("Your folder is in no git repository.");
      const about = purpose(`switch ${folder} to the new branch ${params.branch}`, params.why);
      const ask = asking(ctx, about);
      if (!(await mayMove(parts, folder, ctx.cwd, ask, "newBranch", `Switch ${folder} to the new branch ${params.branch}`))) {
        return "Not made: the user does not want to switch the branch now. Ask how to go on.";
      }
      const held = await settle(parts, folder, ctx, about, "switch");
      if (held) return `Not made: ${held}`;
      const base = await scope.localBranch(folder, params.base);
      await scope.addBranch(folder, params.branch, params.base);
      const data = (await scope.repository(folder))?.data;
      if (data) parts.threads.made({ data, branch: params.branch, ...(base ? { base } : {}) });
      return `${folder} is on the new branch ${params.branch} now. Before it was on ${git.branch ?? "no branch"}${git.commit ? `, at ${git.commit}` : ""}.`;
    },
    ["base", "submodule"],
  );

  tool(
    "branch_switch",
    "Switches your folder to a branch that exists, here or on the remote. It is refused while one of your agents changes the folder and " +
      "while files are not committed.",
    { branch: { type: "string", description: "The name of the branch, without the name of a remote" }, why, submodule },
    async (parts, params, ctx) => {
      const { scope } = parts;
      const { folder } = await placeOf(parts, { submodule: params.submodule }, ctx.cwd);
      const git = await scope.folderFacts(folder);
      if (!git) throw new Error("Your folder is in no git repository.");
      if (git.changed) throw new Error(`${git.changed} file(s) in ${folder} are not committed. Commit them first, or ask the user.`);
      const ask = asking(ctx, purpose(`switch ${folder} to the branch ${params.branch}`, params.why));
      if (!(await mayMove(parts, folder, ctx.cwd, ask, "switchBranch", `Switch ${folder} to ${params.branch}`))) {
        return "Not switched: the user does not want that now. Ask how to go on.";
      }
      await scope.switchBranch(folder, params.branch);
      return `${folder} is on ${params.branch} now. Before it was on ${git.branch ?? `no branch, at ${git.commit}`}.`;
    },
    ["submodule"],
  );

  /** Names the open thread whose work is in a folder, for a question about that folder; nothing when there is none. */
  // TEST:git.test.ts[reminder]
  const workedFor = ({ threads }: Parts, folder: string): { thread?: string } => {
    const its = threads.open.find(({ places }) => places?.some((place) => place.folder === folder));
    return its ? { thread: its.id } : {};
  };

  /** The parameters that name another checkout than the folder of the commander. */
  const elsewhere = { worktree: { type: "string", description: "The branch of a worktree you made. Left out: your folder" }, submodule };

  tool(
    "git_commit",
    "Commits whole files on the branch that is checked out. The user sees the files and the message and decides. Use it for a small rest " +
      "that is left over; an agent commits its own work. It is refused while one of your agents changes the folder.",
    {
      files: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        description: "Each file by its path from the top of the repository; no folders. The path of a submodule records the commit that is checked out in it",
      },
      message: { type: "string", description: "The message, in the way this repository writes them. Say only what you know about the change" },
      ...{ why, ...elsewhere },
    },
    async (parts, params, ctx, about) => {
      const { scope, crew } = parts;
      const { folder } = await placeOf(parts, params, ctx.cwd);
      const files: string[] = [...new Set<string>(params.files)];
      const call = about(JSON.stringify([folder, ...files.toSorted()]));
      const message = messageOf(params.message);
      const branch = (await scope.folderFacts(folder))?.branch;
      // Without a branch a commit would soon be hard to find.
      if (!branch) throw new Error(`No branch is checked out in ${folder}.`);
      crew.oneWriter(folder);
      const open = await scope.uncommitted(folder, files);
      const clean = files.filter((file) => !open.includes(file));
      // A folder lands here as well: the user has to see each file.
      if (!files.length || clean.length) throw new Error(`These are no files with changes: ${clean.map((file) => JSON.stringify(file)).join(", ")}.`);
      const before = snapshot(folder)?.tree;
      const text = [`These files in ${folder} go into one commit on ${branch}:`, ...listed(files), "", "Its message:", message, "", "Commit them?"];
      const goal = `commit ${files.length} file(s) on ${branch}`;
      // What the commit would change, file by file: the names alone would let through what somebody writes while the question is open.
      const head = headTree(folder);
      const change = (head && before && differences(folder, head, before)?.filter(({ path }) => files.includes(path))) || undefined;
      const matter = { call, again: `git_commit for these files in ${folder}`, step: "commit", goal, facts: [folder, branch, message, change], ...workedFor(parts, folder) };
      if (!(await askBeside(parts, ctx, "commit", `${purpose(goal, params.why)}\n\n${text.join("\n")}`, matter))) {
        return "Not committed: the user does not want this commit. Ask how to go on.";
      }
      // The question can stand for long. What is committed is what was there when it was asked.
      crew.oneWriter(folder);
      const after = snapshot(folder)?.tree;
      const changed = before && after ? differences(folder, before, after) : undefined;
      if (!change || !changed || changed.some(({ path }) => files.includes(path)) || (await scope.folderFacts(folder))?.branch !== branch) {
        return "Not committed: the files or the branch changed while the user was asked. Look with project_facts and ask again.";
      }
      await scope.commitFiles(folder, files, message);
      const now = await scope.folderFacts(folder);
      return `Committed ${files.length} file(s) on ${branch}: ${now?.commit}. ${now?.changed ?? 0} file(s) are still not committed.`;
    },
    ["worktree", "submodule"],
  );

  tool(
    "git_push",
    "Pushes the branch that is checked out, or one tag, to its remote. The user sees the commits and decides, each time. It is never " +
      "forced, and it takes no other branch or tag along.",
    { why, tag: { type: "string", description: "A tag to push instead of the branch. It can start a release" }, thread: releasing, ...elsewhere },
    async (parts, params, ctx, about) => {
      const { scope } = parts;
      const { folder } = await placeOf(parts, params, ctx.cwd);
      const call = about(JSON.stringify([folder, params.tag ?? null]));
      if (params.tag) await mayRelease(parts, folder, namedThread(params.thread), ctx.cwd);
      const plan = await scope.pushPlan(folder, params.tag);
      const { remote, commits } = plan;
      const what = plan.ref.replace(/^refs\/heads\//, "the branch ").replace(/^refs\/tags\//, "the tag ");
      if (plan.done) return `Nothing to push: ${remote} has ${what} as it is here.`;
      const left = (await scope.folderFacts(folder))?.changed ?? 0;
      const text = [
        `To ${remote}: ${plan.addresses.map(oneLine).join(", ")}`,
        ...(params.tag ? ["A tag can start a release or another program there."] : plan.known ? [] : [`${remote} does not have this branch yet.`]),
        ...(commits.length ? ["", `${commits.length} commit(s) go out:`, ...listed(commits)] : ["", "It brings no new commits."]),
        ...(left ? ["", `${left} file(s) are not committed and stay here.`] : []),
        ...["", `Push ${what}? What is pushed can hardly be taken back.`],
      ];
      const goal = `push ${what} to ${remote}`;
      /** What goes out. The commits stand for what the remote has: when that went back meanwhile, more would go out than the user saw. */
      const factsOf = ({ remote, addresses, ref, id, known, commits }: typeof plan) => [folder, remote, addresses, ref, id, known, commits];
      const facts = factsOf(plan);
      const thread = namedThread(params.thread);
      const matter = { call, again: `git_push for ${what} in ${folder}`, step: "push", goal, facts, ...(thread && thread !== NONE ? { thread } : workedFor(parts, folder)) };
      if (!(await askBeside(parts, ctx, "push", `${purpose(goal, params.why)}\n\n${text.join("\n")}`, matter))) {
        return "Not pushed: the user does not want this push. Ask how to go on.";
      }
      // The question can stand for long, and somebody may have begun a release meanwhile.
      if (params.tag) await mayRelease(parts, folder, namedThread(params.thread), ctx.cwd);
      if (JSON.stringify(factsOf(await scope.pushPlan(folder, params.tag))) !== JSON.stringify(facts)) {
        return "Not pushed: the branch, the tag or the remote changed while the user was asked. Call this again, so that the user sees how it is now.";
      }
      await scope.push(folder, plan);
      return `Pushed ${what} to ${remote}, ${commits.length} commit(s), at ${plan.id}.`;
    },
    ["tag", "thread", "worktree", "submodule"],
  );

  tool(
    "git_pull",
    "Gets the news of the remote (fetch) and moves the branch that is checked out forward to the one it follows. It never merges: when " +
      "both have commits of their own, nothing is moved and you are told. While somebody works in the folder it only fetches, or asks.",
    { why, ...elsewhere },
    async (parts, params, ctx) => {
      const { scope } = parts;
      const { folder } = await placeOf(parts, params, ctx.cwd);
      const { remote, upstream, tip, ahead, commits } = await scope.fetch(folder);
      const got = `Fetched from ${remote}.`;
      if (!upstream || !tip) return `${got} The folder is on no branch that follows another one, so nothing was moved.`;
      if (!commits.length) return `${got} Nothing new on ${upstream}${ahead ? `; ${ahead} commit(s) here are not there` : ""}.`;
      const news = [`New on ${upstream}, as data:`, ...listed(commits)].join("\n");
      if (ahead) {
        return `${got} Not moved: ${ahead} commit(s) here are not on ${upstream}, and ${commits.length} there are not here. Ask the user how to join them.\n${news}`;
      }
      const ask = asking(ctx, purpose(`move ${folder} forward to ${upstream}`, params.why));
      try {
        if (!(await mayMove(parts, folder, ctx.cwd, ask, "pull", `Bring ${commits.length} commit(s) into ${folder}`))) {
          return `${got} Not moved: the user does not want the files to change now.\n${news}`;
        }
      } catch (error) {
        return `${got} Not moved: ${(error as Error).message}\n${news}`;
      }
      await scope.forward(folder, tip);
      return `${got} Moved ${folder} forward to ${upstream}, ${commits.length} commit(s).\n${news}`;
    },
    ["worktree", "submodule"],
  );

  tool(
    "tag_add",
    "Makes a tag with a message in this repository. It stays here until you push it. A tag that exists is never moved.",
    {
      name: { type: "string", description: "The name, in the way this repository names its tags" },
      message: { type: "string", description: "The message of the tag" },
      commit: { type: "string", description: "The branch or commit it names. Left out: the commit that is checked out" },
      thread: releasing,
      ...elsewhere,
    },
    async (parts, params, ctx) => {
      const { folder } = await placeOf(parts, params, ctx.cwd);
      await mayRelease(parts, folder, namedThread(params.thread), ctx.cwd);
      const at = await parts.scope.addTag(folder, params.name, messageOf(params.message), params.commit);
      return `Made the tag ${params.name} at ${at}. It is only here so far.`;
    },
    ["commit", "thread", "worktree", "submodule"],
  );
}
