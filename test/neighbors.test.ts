import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { Crew } from "../src/crew.ts";
import { around, nameSpace, neighbors } from "../src/neighbors.ts";
import type { Role } from "../src/roles.ts";
import { openScope } from "../src/scope.ts";
import { tasksPlace } from "../src/tasks.ts";
import { type Rig, crewRig, repository, submodule, until } from "./fixture.ts";

/** Opens the space of a terminal of a rig, with a crew whose agents are the stand-in: t1 is in `sp-home`, t4 in `sp-other`. */
async function commanderIn(r: Rig, terminal: string) {
  const env = { ...r.env, HC_TERMINAL_ID: terminal };
  const scope = await openScope(env);
  const crew = new Crew(scope, { pi: r.env.DOGR_PI!, extension: "/made-up/worker.ts", prompts: "/made-up", env });
  const start = (folder: string, instruction: string, role: Role = "coder") =>
    crew.start({ role, title: "made-up", instruction, folder, models: [{ model: "made-up/fake" }], limits: { agents: 3, rounds: 3, minutes: 30 } });
  return { scope, crew, start };
}

test("neighbors: the open tasks of other spaces, with the name of the space; its own and gone ones are left out", async (t) => {
  const r = crewRig(t);
  const mine = await commanderIn(r, "t1");
  const theirs = await commanderIn(r, "t4");
  assert.deepEqual(neighbors(r.env, mine.scope.key), []);
  await theirs.start(r.dir, "work");
  const list = () => neighbors(r.env, mine.scope.key).map(({ key, space, agent, files }) => [key, space, agent.task, agent.state, files]);
  // Without a name written down, as by an older commander.
  assert.deepEqual(list(), [[`${theirs.scope.key}/c1`, undefined, "c1", "working", []]]);
  nameSpace(r.env, theirs.scope.key, "made-up space");
  assert.equal(list()[0]![1], "made-up space");
  assert.deepEqual(neighbors(r.env, theirs.scope.key), [], "the own space is left out");

  // A task that cannot be read is left out instead of stopping this commander.
  const broken = join(dirname(tasksPlace(r.env, mine.scope.key)), "made-up-space", "c1");
  mkdirSync(join(broken, "task.json"), { recursive: true });
  assert.equal(list().length, 1);
  rmSync(broken, { recursive: true });

  await theirs.crew.end("c1");
  assert.deepEqual(list(), []);
});

test("around: the same checkout, another one of the repository, and nothing of other work", async (t) => {
  const r = crewRig(t);
  const { folder, git } = repository(r.dir);
  const tree = join(dirname(folder), "tree");
  git("worktree", "add", "--quiet", "-b", "made-up", tree);
  const elsewhere = join(dirname(folder), "elsewhere");
  mkdirSync(join(elsewhere, "sub"), { recursive: true });
  const mine = await commanderIn(r, "t1");
  const theirs = await commanderIn(r, "t4");
  const at = async (from: string) => (await around(r.env, mine.scope, from)).map(({ agent, here }) => [agent.task, agent.folder, here]);

  await theirs.start(folder, "work");
  await theirs.start(tree, "work");
  await theirs.start(elsewhere, "work");
  await until(() => neighbors(r.env, mine.scope.key).length === 3);
  assert.deepEqual(await at(folder), [["c1", folder, true], ["c2", tree, false]]);
  assert.deepEqual(await at(tree), [["c1", folder, false], ["c2", tree, true]]);
  // Without git, folders that contain one another are the same checkout.
  assert.deepEqual(await at(join(elsewhere, "sub")), [["c3", elsewhere, true]]);
});

test("around: a submodule and the project around it are one place, two submodules are not", async (t) => {
  const r = crewRig(t);
  const project = repository(r.dir);
  const [one, two] = [submodule(project, "one"), submodule(project, "two")];
  const mine = await commanderIn(r, "t1");
  const theirs = await commanderIn(r, "t4");
  const at = async (from: string) => (await around(r.env, mine.scope, from)).map(({ agent, here }) => [agent.task, here]);
  await theirs.start(one.folder, "work");
  await until(() => neighbors(r.env, mine.scope.key).length === 1);
  assert.deepEqual(await at(project.folder), [["c1", true]]);
  assert.deepEqual(await at(one.folder), [["c1", true]]);
  assert.deepEqual(await at(two.folder), []);
});
