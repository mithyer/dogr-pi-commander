// What the commander still has to deal with, and whether it may be reminded of that: the changes without a decision, the questions without an
// answer, and the goals nobody works on. It is only in memory; `find` works it out again from the files of the tasks.

import type { AgentFacts, Crew, News } from "./crew.ts";
import type { Undecided } from "./review.ts";

/** An agent that still waits for the commander to answer tool-call permissions or a report question. */
export interface OpenQuestion {
  /** The agent. */
  agent: Pick<AgentFacts, "task" | "role">;
  /** The tool-call question numbers still waiting for `agent_answer`, if any. */
  asks?: number[];
  /** Whether the agent rests on a report with the outcome `question`. */
  report?: true;
}

/** What the reminders need to know of the agents. */
export type Known = Pick<Crew, "report" | "undecided" | "unansweredAsks">;

/** Something the model has to deal with that is no question of an agent. */
const OTHER = "other";

/** Keeps what the model was told and did not act on yet. */
export class Reminders {
  /** The coders whose change the model was told of and that it was not reminded of since. */
  readonly #toDecide = new Set<string>();
  /** The agents whose report had the outcome `question` and that the model was not reminded of since. */
  readonly #toAnswer = new Set<string>();
  /** The tool-call questions (`task:number`) that the model was told of and not reminded of since. */
  readonly #toReply = new Set<string>();
  /** Questions already tracked when the commander opened `ask_user`, held until the user replies so the open form is not interrupted. */
  readonly #waitingUser = new Set<string>();
  /** Whether the model failed in the last run, so that it could not decide anything. */
  #unanswered = false;
  /** Whether the user stopped everything. Until they write again no news starts a turn, or the work would go on by itself. */
  #halted = false;
  /** Whether an `ask_user` form waits for the user's answer, so an active goal does not nag while waiting. */
  #formOpen = false;
  /** Whether the commander was already reminded once about its open goals during the current idle spell. */
  #goalReminded = false;
  /** What the model has to deal with in the present run: a question of an agent as `task:number`, everything else as {@link OTHER}. */
  #errands: string[] = [];

  /** @returns whether the user stopped everything and did not write since */
  get halted(): boolean {
    return this.#halted;
  }

  /** @returns whether a form waits for the user */
  get formOpen(): boolean {
    return this.#formOpen;
  }

  /** @returns whether there is a change or a question that the model may have to be reminded of */
  get any(): boolean {
    return this.#toDecide.size + this.#toAnswer.size + this.#toReply.size > 0;
  }

  /** @returns whether open goals may be reminded of now */
  get goalDue(): boolean {
    return !(this.#halted || this.#formOpen || this.#goalReminded);
  }

  /**
   * Begins with a conversation.
   *
   * @param formOpen - whether a form in it still waits for the user
   * @param stopped - whether the user stopped everything in it and did not write since
   */
  // TEST:reminders.test.ts[form, stop]
  begin(formOpen: boolean, stopped = false): void {
    this.#forget();
    this.#formOpen = formOpen;
    if (stopped) this.#halted = true;
  }

  /**
   * Finds what is still open for a commander that goes on with the work of the one before. The model heard of it there, so it is only
   * reminded of it when a turn ends, and only once.
   *
   * @param agents - the agents whose work is still wanted
   * @param crew - what is known of them
   */
  // TEST:reminders.test.ts[found], extension.test.ts[found again]
  find(agents: AgentFacts[], crew: Pick<Known, "undecided">): void {
    for (const { task, state, outcome, asks } of agents) {
      // A run that failed or was interrupted left no finished change to decide about.
      if ((state === "report" || state === "silent" || state === "gone") && crew.undecided(task)) this.#toDecide.add(task);
      if (state === "report" && outcome === "question") this.#toAnswer.add(task);
      for (const { id } of asks ?? []) this.#toReply.add(`${task}:${id}`);
    }
    if (this.#formOpen) this.asked();
  }

  /** The user stopped everything. */
  // TEST:reminders.test.ts[stop]
  stop(): void {
    this.#halted = true;
    this.#forget();
    this.#formOpen = false;
  }

  /** The user wrote, or sent the open form: questions held for that form can be looked at again when the turn ends. */
  // TEST:reminders.test.ts[form, stop]
  wrote(): void {
    this.#halted = false;
    this.#formOpen = false;
    this.#waitingUser.clear();
    this.busy();
  }

  /** The model gets something to deal with that is no question of an agent, so its goals count as looked after. */
  busy(): void {
    this.moved();
    this.#errands.push(OTHER);
  }

  /** The commander did something for its goals. */
  moved(): void {
    this.#goalReminded = false;
  }

  /**
   * The model is told news that starts a turn. Only that is reminded of: opening a commander must not cost by itself.
   *
   * @param news - the news
   */
  // TEST:reminders.test.ts[news]
  told({ agent, undecided, outcome, questions }: News): void {
    this.moved();
    if (undecided) this.#toDecide.add(agent.task);
    if (outcome === "question") this.#toAnswer.add(agent.task);
    const asked = questions?.map((id) => `${agent.task}:${id}`);
    for (const entry of asked ?? []) this.#toReply.add(entry);
    this.#errands.push(...(asked ?? [OTHER]));
  }

  /** The commander opened a form for the user. The questions of agents that it knows of wait until the user sent it. */
  // TEST:reminders.test.ts[form]
  asked(): void {
    this.#formOpen = true;
    for (const entry of [...this.#toAnswer, ...this.#toReply]) this.#waitingUser.add(entry);
  }

  /**
   * The question in the report of an agent is dealt with.
   *
   * @param task - the id of its task
   */
  // TEST:reminders.test.ts[news]
  answered(task: string): void {
    this.#toAnswer.delete(task);
    this.#waitingUser.delete(task);
  }

  /**
   * The commander decided about a tool call.
   *
   * @param task - the id of the task whose agent asked
   * @param question - the number of the question
   * @param left - how many questions of that agent are still open
   * @returns whether the model was woken for questions of this agent alone and this was the last one, so that nothing is left to say
   */
  // TEST:reminders.test.ts[last answer], extension.test.ts[agent_answer]
  replied(task: string, question: number, left: number): boolean {
    this.#toReply.delete(`${task}:${question}`);
    this.#waitingUser.delete(`${task}:${question}`);
    const last = !left && this.#errands.length > 0 && this.#errands.every((each) => each.startsWith(`${task}:`));
    // When the run goes on all the same, another call beside this one keeps it going, so the next answer must not end it.
    if (last) this.#errands.push(OTHER);
    return last;
  }

  /** @param failed - whether the model failed in the run that ended */
  ran(failed: boolean): void {
    this.#unanswered = failed;
  }

  /**
   * The commander came to rest.
   *
   * @param aborted - whether the user interrupted it
   * @returns whether it may be reminded of something now
   */
  settled(aborted: boolean): boolean {
    this.#errands = [];
    return !(this.#unanswered || aborted);
  }

  /**
   * Takes out what the model is to be reminded of. Each thing comes once. What waits for the user stays for later.
   *
   * @param crew - the agents, to leave out what is dealt with by now
   * @returns the changes without a decision and the agents that wait for an answer
   */
  // TEST:reminders.test.ts[news, form], extension.test.ts[reminder, question reminder]
  take(crew: Known): { changes: Undecided[]; questions: OpenQuestion[] } {
    const changes = [...this.#toDecide].flatMap((id) => {
      try {
        // While the coder works on there is nothing to decide yet; its next rest says so again.
        return crew.report(id).agent.state === "working" ? [] : (crew.undecided(id) ?? []);
      } catch {
        // A task that cannot be read is told by the watch already.
        return [];
      }
    });
    this.#toDecide.clear();

    const questions: OpenQuestion[] = [];
    /** The numbers of the tool-call questions by their task. */
    const byTask = new Map<string, number[]>();
    for (const entry of [...this.#toReply]) {
      if (this.#waitingUser.has(entry)) continue;
      this.#toReply.delete(entry);
      const colon = entry.lastIndexOf(":");
      const id = entry.slice(0, colon);
      byTask.set(id, [...(byTask.get(id) ?? []), Number(entry.slice(colon + 1))]);
    }
    for (const [id, numbers] of byTask) {
      try {
        const { agent } = crew.report(id);
        const still = crew.unansweredAsks(id).filter((number) => numbers.includes(number));
        if (still.length) questions.push({ agent, asks: still });
      } catch {
        // A task that cannot be read is told by the watch already.
      }
    }
    const named = new Set(questions.map(({ agent }) => agent.task));
    for (const id of [...this.#toAnswer]) {
      if (this.#waitingUser.has(id)) continue;
      this.#toAnswer.delete(id);
      if (named.has(id)) continue;
      try {
        const { agent } = crew.report(id);
        if (agent.state === "report" && agent.outcome === "question") questions.push({ agent, report: true });
      } catch {
        // A task that cannot be read is told by the watch already.
      }
    }
    return { changes, questions };
  }

  /** The model is reminded of something, which starts a turn. */
  remind(): void {
    this.#errands.push(OTHER);
  }

  /** The model is reminded of its open goals: once, until something happens. */
  // TEST:reminders.test.ts[goal]
  remindGoal(): void {
    this.#goalReminded = true;
    this.remind();
  }

  /** Forgets what the model was told. */
  #forget(): void {
    for (const each of [this.#toDecide, this.#toAnswer, this.#toReply, this.#waitingUser]) each.clear();
    this.#goalReminded = false;
  }
}
