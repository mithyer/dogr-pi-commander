// What the commander is reminded of, with stand-ins for the agents.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentFacts, News } from "../src/crew.ts";
import { type Known, Reminders } from "../src/reminders.ts";

/** An agent as the reminders see it. */
interface Made {
  state: string;
  outcome?: string;
  undecided?: boolean;
  asks?: number[];
}

/** Stands in for the crew: these agents and nothing else. */
const crewOf = (agents: Record<string, Made>): Known =>
  ({
    report: (id: string) => {
      if (!agents[id]) throw new Error("made-up: no such task");
      return { agent: { task: id, role: "coder", ...agents[id] } };
    },
    undecided: (id: string) => (agents[id]?.undecided ? { task: id } : undefined),
    unansweredAsks: (id: string) => agents[id]?.asks ?? [],
  }) as unknown as Known;

/** News of an agent. */
const news = (task: string, more: object = {}) => ({ agent: { task }, ...more }) as unknown as News;

/** What is taken out, in short. */
const taken = (reminders: Reminders, agents: Record<string, Made>) => {
  const { changes, questions } = reminders.take(crewOf(agents));
  return [changes.map(({ task }) => task), questions.map(({ agent, asks }) => [agent.task, ...(asks ?? ["report"])].join(" "))];
};

test("news: what is still open comes once, and what is dealt with or cannot be read does not", () => {
  const reminders = new Reminders();
  assert.equal(reminders.any, false);
  for (const id of ["c1", "c2", "c3", "c9"]) reminders.told(news(id, { undecided: {} }));
  for (const id of ["d1", "d2", "d3"]) reminders.told(news(id, { outcome: "question" }));
  reminders.told(news("p1", { questions: [1, 2] }));
  reminders.answered("d2");
  reminders.replied("p1", 1, 1);
  const agents: Record<string, Made> = {
    ...{ c1: { state: "report", undecided: true }, c2: { state: "working", undecided: true }, c3: { state: "report" } },
    ...{ d1: { state: "report", outcome: "question" }, d2: { state: "report", outcome: "question" }, d3: { state: "working" } },
    p1: { state: "working", asks: [1, 2] },
  };
  assert.equal(reminders.any, true);
  assert.deepEqual(taken(reminders, agents), [["c1"], ["p1 2", "d1 report"]]);
  assert.equal(reminders.any, false);
  assert.deepEqual(taken(reminders, agents), [[], []]);
});

test("form: the questions the commander knew of wait until the user sent it, a later one does not", () => {
  const reminders = new Reminders();
  const agents = { d1: { state: "report", outcome: "question" }, d2: { state: "report", outcome: "question" } };
  reminders.told(news("d1", { outcome: "question" }));
  reminders.asked();
  reminders.told(news("d2", { outcome: "question" }));
  assert.equal(reminders.goalDue, false);
  assert.deepEqual(taken(reminders, agents), [[], ["d2 report"]]);
  reminders.wrote();
  assert.equal(reminders.goalDue, true);
  assert.deepEqual(taken(reminders, agents), [[], ["d1 report"]]);
  reminders.begin(true);
  assert.equal(reminders.goalDue, false, "a form that a conversation ends with still waits");
});

test("stop: everything is forgotten, and nothing starts until the user writes", () => {
  const reminders = new Reminders();
  reminders.told(news("c1", { undecided: {} }));
  reminders.stop();
  assert.deepEqual([reminders.halted, reminders.any, reminders.goalDue], [true, false, false]);
  reminders.begin(false);
  assert.equal(reminders.halted, true, "another conversation changes nothing about it");
  reminders.wrote();
  assert.deepEqual([reminders.halted, reminders.goalDue], [false, true]);
});

test("last answer: the turn ends with it only when the model was woken for that agent alone", () => {
  const reminders = new Reminders();
  assert.equal(reminders.replied("c1", 1, 0), false, "it was not woken for it");
  reminders.told(news("c1", { questions: [1, 2] }));
  assert.equal(reminders.replied("c1", 1, 1), false);
  assert.equal(reminders.replied("c1", 2, 0), true);
  assert.equal(reminders.replied("c1", 3, 0), false, "the run went on all the same");
  reminders.settled(false);
  reminders.told(news("c1", { questions: [4] }));
  reminders.told(news("c2"));
  assert.equal(reminders.replied("c1", 4, 0), false, "there is news of another one");
});

test("goal: it is reminded of once until something happens, and not after a turn that failed or was interrupted", () => {
  const reminders = new Reminders();
  reminders.remindGoal();
  assert.equal(reminders.goalDue, false);
  reminders.told(news("c1"));
  assert.equal(reminders.goalDue, true);
  reminders.ran(true);
  assert.equal(reminders.settled(false), false);
  reminders.ran(false);
  assert.deepEqual([reminders.settled(true), reminders.settled(false)], [false, true]);
});

test("found: a commander that goes on is reminded of what the one before left open", () => {
  const agents: Record<string, Made> = {
    ...{ c1: { state: "report", undecided: true }, c2: { state: "working", undecided: true }, c3: { state: "stopped", undecided: true }, c4: { state: "gone", undecided: true } },
    ...{ d1: { state: "report", outcome: "question" }, d2: { state: "report", outcome: "done" }, p1: { state: "working", asks: [3] } },
  };
  const facts = Object.entries(agents).map(([task, { asks, ...more }]) => ({ task, ...more, asks: asks?.map((id) => ({ id })) })) as unknown as AgentFacts[];
  const reminders = new Reminders();
  reminders.begin(false);
  reminders.find(facts, crewOf(agents));
  assert.deepEqual(taken(reminders, agents), [["c1", "c4"], ["p1 3", "d1 report"]]);
  assert.deepEqual(taken(reminders, agents), [[], []]);

  // The form that is open may be about these very questions.
  reminders.begin(true);
  reminders.find(facts, crewOf(agents));
  assert.deepEqual(taken(reminders, agents), [["c1", "c4"], []]);
  reminders.wrote();
  assert.deepEqual(taken(reminders, agents), [[], ["p1 3", "d1 report"]]);

  reminders.begin(false, true);
  assert.equal(reminders.halted, true);
});
