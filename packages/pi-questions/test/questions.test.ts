import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { Value } from "typebox/value";

import {
  answerText,
  cancelledResult,
  collectAnswers,
  findQuestionsProblem,
  QuestionsSchema,
  sanitizeQuestions,
  type AnswerDraft,
  type Question,
  type Questions,
} from "../src/questions.ts";

function question(overrides: Partial<Question> = {}): Question {
  return {
    question: "How much do you want to change?",
    header: "Scope",
    options: [
      { label: "Small change", description: "Keep the implementation focused." },
      { label: "Full feature", description: "Include all planned behavior." },
    ],
    ...overrides,
  };
}

function draft(selected: number[] = [], custom = "", notes = ""): AnswerDraft {
  return { selected: new Set(selected), custom, notes };
}

/** Text colored red with terminal escape sequences. */
function red(text: string): string {
  return `\u001b[31m${text}\u001b[0m`;
}

describe("QuestionsSchema", () => {
  test("accepts one to four questions with two to six options", () => {
    assert.equal(Value.Check(QuestionsSchema, { questions: [question()] }), true);
    assert.equal(
      Value.Check(QuestionsSchema, { questions: [question({ multiSelect: true })] }),
      true,
    );
  });

  test("rejects what Pi must report back to the model", () => {
    const invalid: [string, unknown][] = [
      ["no questions", { questions: [] }],
      ["five questions", { questions: Array.from({ length: 5 }, () => question()) }],
      ["one option", { questions: [question({ options: [question().options[0]!] })] }],
      ["a header over 16 characters", { questions: [question({ header: "A very long header" })] }],
      [
        "a blank label",
        {
          questions: [
            question({ options: [...question().options, { label: "  ", description: "Blank." }] }),
          ],
        },
      ],
      ["an unknown field", { questions: [{ ...question(), required: true }] }],
    ];
    for (const [name, value] of invalid) {
      assert.equal(Value.Check(QuestionsSchema, value), false, name);
    }
  });
});

describe("findQuestionsProblem", () => {
  test("accepts ordinary labels, including ones that start like a reserved label", () => {
    const labels = ["Otherwise", "Next steps", "Type it out"];
    const options = labels.map((label) => ({ label, description: "Fine." }));
    assert.equal(findQuestionsProblem({ questions: [question({ options })] }), undefined);
  });

  test("rejects labels the dialog adds itself, ignoring case and punctuation", () => {
    for (const label of [
      "Other",
      "other:",
      "Type something.",
      "type something",
      "Next",
      "(Next)",
    ]) {
      const options = [...question().options, { label, description: "Reserved." }];
      assert.match(
        findQuestionsProblem({ questions: [question({ options })] }) ?? "",
        /Do not author Other, Type something\., or Next options\./,
        label,
      );
    }
  });
});

describe("sanitizeQuestions", () => {
  test("removes terminal sequences from every authored string", () => {
    const params: Questions = {
      questions: [
        {
          question: red("Which one?"),
          header: red("Pick"),
          options: [
            { label: red("A"), description: red("First."), preview: red("const a = 1;") },
            { label: "B", description: "Second." },
          ],
        },
      ],
    };

    assert.deepEqual(sanitizeQuestions(params), {
      questions: [
        {
          question: "Which one?",
          header: "Pick",
          options: [
            { label: "A", description: "First.", preview: "const a = 1;" },
            { label: "B", description: "Second." },
          ],
        },
      ],
    });
  });
});

describe("collectAnswers", () => {
  const params: Questions = {
    questions: [question(), question(), question(), question()],
  };

  test("keeps option order, trims text, and lists questions without an answer", () => {
    const result = collectAnswers(
      params,
      [
        // Chosen in reverse order. The answer lists them in option order.
        draft([1, 0]),
        draft([], "  Only the docs  ", "  Ask me again later. "),
        draft([], "", "Unsure"),
        draft(),
      ],
      "   ",
    );

    assert.deepEqual(result, {
      answers: [
        {
          questionIndex: 0,
          question: "How much do you want to change?",
          selected: ["Small change", "Full feature"],
        },
        {
          questionIndex: 1,
          question: "How much do you want to change?",
          selected: [],
          custom: "Only the docs",
          notes: "Ask me again later.",
        },
        // Notes alone keep the answer but do not answer the question.
        {
          questionIndex: 2,
          question: "How much do you want to change?",
          selected: [],
          notes: "Unsure",
        },
      ],
      cancelled: false,
      unanswered: [2, 3],
    });
  });

  test("keeps a trimmed global note and leaves out unanswered when all are answered", () => {
    const result = collectAnswers({ questions: [question()] }, [draft([0])], "  Thanks!  ");
    assert.equal(result.globalNote, "Thanks!");
    assert.equal("unanswered" in result, false);
  });
});

describe("answerText and cancelledResult", () => {
  test("joins choices and a custom answer, or says it was not answered", () => {
    const base = { questionIndex: 0, question: "Scope?" };
    assert.equal(
      answerText({ ...base, selected: ["Small change"], custom: "Docs too" }),
      "Small change, Docs too",
    );
    assert.equal(answerText({ ...base, selected: [], notes: "Unsure" }), "Not answered");
  });

  test("adds an error and message only when given", () => {
    assert.deepEqual(cancelledResult(), { answers: [], cancelled: true });
    assert.deepEqual(cancelledResult("no_ui", "Questions need the terminal."), {
      answers: [],
      cancelled: true,
      error: "no_ui",
      message: "Questions need the terminal.",
    });
  });
});
