import fsPromises, { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Value } from "typebox/value";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  answerText,
  cancelledResult,
  collectAnswers,
  findQuestionsProblem,
  loadOptionImages,
  QuestionsSchema,
  sanitizeQuestions,
  type AnswerDraft,
  type Question,
  type Questions,
} from "../src/questions.ts";
import { pngBytes } from "./fixtures.ts";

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

function makeOptions(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    label: `Choice ${index + 1}`,
    description: "A possible answer.",
  }));
}

describe("QuestionsSchema", () => {
  it("accepts one to four questions with two to six options", () => {
    expect(Value.Check(QuestionsSchema, { questions: [question()] })).toBe(true);
    const questions = Array.from({ length: 4 }, () =>
      question({ multiSelect: true, options: makeOptions(6) }),
    );
    expect(Value.Check(QuestionsSchema, { questions })).toBe(true);
  });

  it("accepts an image with or without a preview", () => {
    const options = [
      { label: "Chart", description: "Bars.", image: "chart.png" },
      { label: "Table", description: "Rows.", image: "/tmp/table.png", preview: "| a |" },
    ];
    expect(Value.Check(QuestionsSchema, { questions: [question({ options })] })).toBe(true);
  });

  it("rejects a blank image path", () => {
    const options = [...question().options, { label: "Chart", description: "Bars.", image: " " }];
    expect(Value.Check(QuestionsSchema, { questions: [question({ options })] })).toBe(false);
  });

  it("rejects what Pi must report back to the model", () => {
    const invalid: [string, unknown][] = [
      ["no questions", { questions: [] }],
      ["five questions", { questions: Array.from({ length: 5 }, () => question()) }],
      ["one option", { questions: [question({ options: makeOptions(1) })] }],
      ["seven options", { questions: [question({ options: makeOptions(7) })] }],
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
      expect(Value.Check(QuestionsSchema, value), name).toBe(false);
    }
  });
});

describe("findQuestionsProblem", () => {
  it("accepts ordinary labels, including ones that start like a reserved label", () => {
    const labels = ["Otherwise", "Next steps", "Type it out"];
    const options = labels.map((label) => ({ label, description: "Fine." }));
    expect(findQuestionsProblem({ questions: [question({ options })] })).toBeUndefined();
  });

  it("rejects labels the dialog adds itself, ignoring case and punctuation", () => {
    for (const label of [
      "Other",
      "other:",
      "Type something.",
      "type something",
      "Next",
      "(Next)",
    ]) {
      const options = [...question().options, { label, description: "Reserved." }];
      expect(findQuestionsProblem({ questions: [question({ options })] }) ?? "", label).toMatch(
        /Do not author Other, Type something\., or Next options\./,
      );
    }
  });
});

describe("sanitizeQuestions", () => {
  it("removes terminal sequences from every authored string", () => {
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

    expect(sanitizeQuestions(params)).toStrictEqual({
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
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "pi-questions-images-"));
    await mkdir(join(directory, "charts"));
    await writeFile(join(directory, "charts", "bars.png"), pngBytes(40, 20));
    // Image type comes from the file's bytes, not its extension.
    await writeFile(join(directory, "bars.jpg"), pngBytes(4, 4));
    await writeFile(join(directory, "notes.png"), "Not an image.");
    // A PNG signature with a cut-off header.
    await writeFile(join(directory, "broken.png"), pngBytes(4, 4).subarray(0, 12));
    // Sparse, so the test does not write 5 MB.
    await writeFile(join(directory, "huge.png"), pngBytes(40, 20));
    await truncate(join(directory, "huge.png"), 5 * 1024 * 1024 + 1);
  });
  afterAll(() => rm(directory, { recursive: true, force: true }));

  // A Map would hide duplicate reads. Count the real calls through the named import.
  beforeEach(() => {
    vi.spyOn(fsPromises, "readFile");
    syncBuiltinESMExports();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  });

  function load(path: string) {
    const options = [
      { label: "Chart", description: "Bars.", image: path },
      { label: "Text", description: "No image." },
    ];
    return loadOptionImages(
      { questions: [question({ options }), question({ options })] },
      directory,
    );
  }

  it("resolves a shared relative path to one entry in the image map", async () => {
    const path = "charts/bars.png";
    const images = await load(path);
    expect(fsPromises.readFile).toHaveBeenCalledTimes(1);
    expect(images.size).toBe(1);
    expect(images.get(path)).toStrictEqual({
      path,
      name: "bars.png",
      mimeType: "image/png",
      data: pngBytes(40, 20).toString("base64"),
    });
  });

  it("reads an absolute path and detects the image type from the bytes", async () => {
    const path = join(directory, "bars.jpg");
    expect((await load(path)).get(path)).toMatchObject({
      mimeType: "image/png",
      data: pngBytes(4, 4).toString("base64"),
    });
  });

  it.each([
    ["a missing file", "missing.png", "file not found"],
    ["a path through a file", "notes.png/chart.png", "file not found"],
    ["a directory", "charts", "not a regular file"],
    ["a file over 5 MB", "huge.png", "larger than 5 MB"],
    ["a file of another type", "notes.png", "not a PNG, JPEG, GIF, or WebP image"],
    ["a truncated image", "broken.png", "unreadable image data"],
  ])("explains why it cannot show %s", async (_name, path, problem) => {
    const images = await load(path);
    expect(images.get(path)).toStrictEqual({ path, name: path.split("/").at(-1), problem });
    if (path === "huge.png") expect(fsPromises.readFile).not.toHaveBeenCalled();
  });

  it("reads nothing without images", async () => {
    expect((await loadOptionImages({ questions: [question()] }, directory)).size).toBe(0);
    expect(fsPromises.readFile).not.toHaveBeenCalled();
  });
});

describe("collectAnswers", () => {
  const params: Questions = {
    questions: [
      question({ multiSelect: true }),
      question({ question: "Which files should change?" }),
      question({ question: "When should we start?" }),
      question(),
    ],
  };

  it("keeps option order, trims text, and lists questions without an answer", () => {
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

    expect(result).toStrictEqual({
      answers: [
        {
          questionIndex: 0,
          question: "How much do you want to change?",
          selected: ["Small change", "Full feature"],
        },
        {
          questionIndex: 1,
          question: "Which files should change?",
          selected: [],
          custom: "Only the docs",
          notes: "Ask me again later.",
        },
        // Notes alone keep the answer but do not answer the question.
        {
          questionIndex: 2,
          question: "When should we start?",
          selected: [],
          notes: "Unsure",
        },
      ],
      cancelled: false,
      unanswered: [2, 3],
    });
  });

  it("keeps a trimmed global note and leaves out unanswered when all are answered", () => {
    const result = collectAnswers({ questions: [question()] }, [draft([0])], "  Thanks!  ");
    expect(result.globalNote).toBe("Thanks!");
    expect("unanswered" in result).toBe(false);
  });
});

describe("answerText and cancelledResult", () => {
  it("joins choices and a custom answer, or says it was not answered", () => {
    const base = { questionIndex: 0, question: "Scope?" };
    expect(answerText({ ...base, selected: ["Small change"], custom: "Docs too" })).toBe(
      "Small change, Docs too",
    );
    expect(answerText({ ...base, selected: [], notes: "Unsure" })).toBe("Not answered");
  });

  it("adds an error and message only when given", () => {
    expect(cancelledResult()).toStrictEqual({ answers: [], cancelled: true });
    expect(cancelledResult("aborted")).toStrictEqual({
      answers: [],
      cancelled: true,
      error: "aborted",
    });
    expect(cancelledResult("no_ui", "Questions need the terminal.")).toStrictEqual({
      answers: [],
      cancelled: true,
      error: "no_ui",
      message: "Questions need the terminal.",
    });
  });
});
