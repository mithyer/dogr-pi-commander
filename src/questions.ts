// Questions of the commander that the user answers in a form: what the model hands over, what is checked, and how the answers are written
// for it. The commander does not stand still meanwhile: the form belongs to the window, and the answers come back as a message of the user.

import { aloneText } from "./unattended.ts";

/** The tool with which the commander asks. */
export const ASK_USER = "ask_user";

/** One way to answer a question. */
export interface Option {
  /** The answer in a few words. It is what the commander gets back. */
  label: string;
  /** What happens when it is chosen. */
  what: string;
  /** What speaks for it, and what against it. */
  pros: string[];
  cons: string[];
  /** Why the commander recommends it. Only the recommended one has it. */
  recommended?: string;
}

/** One question of the form. */
export interface Asked {
  /** One or two words for the tab. */
  topic: string;
  question: string;
  /** What the user has to know to decide. */
  background?: string;
  /** Whether several options can be chosen together. */
  several?: boolean;
  options: Option[];
}

/** What the user answered to one question. */
export interface Answer {
  /** The labels of the chosen options. */
  chosen: string[];
  /** What the user wrote in their own words. */
  own?: string;
}

/** The most questions of one call, and the fewest and most options of a question. More could not be weighed against each other. */
const MOST_QUESTIONS = 4;
const FEWEST_OPTIONS = 2;
const MOST_OPTIONS = 5;

const text = (description: string, maxLength: number) => ({ type: "string", minLength: 1, maxLength, description });
const points = (description: string) => ({ type: "array", maxItems: 3, items: { type: "string", minLength: 1, maxLength: 160 }, description });

/** The parameters of the tool, as a JSON schema. */
export const ASK_PARAMETERS = {
  questions: {
    type: "array",
    minItems: 1,
    maxItems: MOST_QUESTIONS,
    items: {
      type: "object",
      properties: {
        topic: text("One or two words that name the matter, for the tab", 24),
        question: text("The question in one sentence", 300),
        background: text("What the user has to know to decide, in one or two sentences", 600),
        several: { type: "boolean", description: "true when several options can be chosen together" },
        options: {
          type: "array",
          minItems: FEWEST_OPTIONS,
          maxItems: MOST_OPTIONS,
          items: {
            type: "object",
            properties: {
              label: text("The answer in a few words", 60),
              what: text("What happens then, in one sentence", 300),
              pros: points("What speaks for it, a few words each"),
              cons: points("What speaks against it, a few words each. Be honest, also about the one you recommend"),
              recommended: text("Only for the option you recommend: why, in one sentence", 300),
            },
            required: ["label", "what", "pros", "cons"],
            additionalProperties: false,
          },
        },
      },
      required: ["topic", "question", "options"],
      additionalProperties: false,
    },
  },
};

/**
 * Checks what the schema cannot: that no two answers look the same and that the advice is clear.
 *
 * @param questions - the questions of a call
 * @throws Error that tells the model what to change
 */
// TEST:questions.test.ts[check]
export function checkQuestions(questions: Asked[]): void {
  const asked = new Set<string>();
  for (const { question, several, options } of questions) {
    if (asked.has(question)) throw new Error(`The question "${question}" is there twice.`);
    asked.add(question);
    if (new Set(options.map(({ label }) => label.trim())).size < options.length) throw new Error(`Two options of "${question}" have the same label.`);
    if (!several && options.filter(({ recommended }) => recommended).length > 1) {
      throw new Error(`Recommend one option of "${question}", or set several when they go together.`);
    }
  }
}

/** What the model reads when a question was left open. Silence must not pass for a yes. */
const OPEN = "(no answer: decide yourself, but take this for no permission)";

/**
 * Writes the answers as the message of the user.
 *
 * @param questions - the questions
 * @param answers - the answer to each, in the same order
 * @param alone - how long the form waited in seconds, when the user did not send it
 * @returns the text, which the conversation shows as well
 */
// TEST:questions.test.ts[answers]
export function answersText(questions: Asked[], answers: Answer[], alone?: number): string {
  const lines = questions.flatMap(({ question }, at) => {
    const { chosen = [], own } = answers[at] ?? {};
    const said = [...chosen, ...(own ? [own] : [])];
    return [`${questions.length > 1 ? `${at + 1}. ` : ""}${question}`, ...(said.length ? said : [OPEN]).map((each) => `   → ${each}`)];
  });
  const head = questions.length > 1 ? "My answers:" : "My answer:";
  return [alone === undefined ? head : aloneText(alone), ...lines].join("\n");
}
