import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { Value } from "typebox/value";

import {
  answerText,
  cancelledResult,
  collectAnswers,
  findQuestionsProblem,
  loadOptionImages,
  MAX_IMAGE_BYTES,
  QuestionsSchema,
  sanitizeQuestions,
  type AnswerDraft,
  type Question,
  type Questions,
} from "../src/questions.ts";
import { pngBytes, writePng } from "./fixtures.ts";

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

  test("accepts an image with or without a preview", () => {
    const options = [
      { label: "Chart", description: "Bars.", image: "chart.png" },
      { label: "Table", description: "Rows.", image: "/tmp/table.png", preview: "| a |" },
    ];
    assert.equal(Value.Check(QuestionsSchema, { questions: [question({ options })] }), true);
  });

  test("rejects a blank image path", () => {
    const options = [...question().options, { label: "Chart", description: "Bars.", image: " " }];
    assert.equal(Value.Check(QuestionsSchema, { questions: [question({ options })] }), false);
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
            { label: "B", description: "Second.", image: red("chart.png") },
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
            { label: "B", description: "Second.", image: "chart.png" },
          ],
        },
      ],
    });
  });
});

describe("loadOptionImages", () => {
  let directory = "";
  before(async () => {
    directory = await mkdtemp(join(tmpdir(), "pi-questions-images-"));
    await mkdir(join(directory, "charts"));
    await writePng(join(directory, "charts", "bars.png"));
    // Image type comes from the file's bytes, not its extension.
    await writeFile(join(directory, "bars.jpg"), pngBytes(4, 4));
    await writeFile(join(directory, "notes.png"), "Not an image.");
    // A PNG signature with a cut-off header.
    await writeFile(join(directory, "broken.png"), pngBytes(4, 4).subarray(0, 12));
    // Sparse, so the test does not write 5 MB.
    await writePng(join(directory, "huge.png"));
    await truncate(join(directory, "huge.png"), MAX_IMAGE_BYTES + 1);
  });
  after(() => rm(directory, { recursive: true, force: true }));

  /** Loads one option image with `path`, from the temporary directory. */
  async function load(path: string) {
    const options = [
      { label: "Chart", description: "Bars.", image: path },
      { label: "Text", description: "No image." },
    ];
    const images = await loadOptionImages({ questions: [question({ options })] }, directory);
    assert.equal(images.size, 1);
    return images.get(path)!;
  }

  test("resolves a relative path against the working directory", async () => {
    const image = await load("charts/bars.png");
    assert.equal(image.name, "bars.png");
    assert.ok("data" in image);
    assert.equal(image.mimeType, "image/png");
    assert.deepEqual(Buffer.from(image.data, "base64"), pngBytes(40, 20));
  });

  test("reads an absolute path as is", async () => {
    const image = await load(join(directory, "charts", "bars.png"));
    assert.ok("data" in image);
  });

  test("detects the type from the file's bytes", async () => {
    const image = await load("bars.jpg");
    assert.ok("mimeType" in image);
    assert.equal(image.mimeType, "image/png");
  });

  test("reads a path shared by several options once", async () => {
    const options = [
      { label: "A", description: "First.", image: "charts/bars.png" },
      { label: "B", description: "Second.", image: "charts/bars.png" },
    ];
    const images = await loadOptionImages(
      { questions: [question({ options }), question({ options })] },
      directory,
    );
    assert.deepEqual([...images.keys()], ["charts/bars.png"]);
  });

  const problems: [name: string, path: string, problem: string][] = [
    ["a missing file", "missing.png", "file not found"],
    ["a path through a file", "notes.png/chart.png", "file not found"],
    ["a directory", "charts", "not a regular file"],
    ["a file over 5 MB", "huge.png", "larger than 5 MB"],
    ["a file of another type", "notes.png", "not a PNG, JPEG, GIF, or WebP image"],
    ["a truncated image", "broken.png", "unreadable image data"],
  ];
  for (const [name, path, problem] of problems) {
    test(`explains why it cannot show ${name}`, async () => {
      assert.deepEqual(await load(path), {
        path,
        name: path.split("/").at(-1),
        problem,
      });
    });
  }

  test("reads nothing without images", async () => {
    assert.equal((await loadOptionImages({ questions: [question()] }, directory)).size, 0);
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
