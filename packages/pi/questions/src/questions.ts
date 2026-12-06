import { readFile, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";

import { getImageDimensions, stripTerminalSequences } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";

export const MAX_QUESTIONS = 4;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 6;
/** The largest option image the dialog reads, in bytes. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Labels the dialog supplies itself. Authored options must not duplicate them. */
export const RESERVED_LABELS_TEXT = "Other, Type something., or Next";
// Ignore case and punctuation so `Other:` or `Type something` still match.
const RESERVED_LABEL = /^\W*(other|type\W*something|next)\W*$/iu;

// Pi validates arguments against this schema and reports problems to the model.
// The `\\S` pattern rejects blank text.
export const QuestionsSchema = Type.Object(
  {
    questions: Type.Array(
      Type.Object(
        {
          question: Type.String({ pattern: "\\S" }),
          header: Type.String({ pattern: "\\S", maxLength: 16 }),
          options: Type.Array(
            Type.Object(
              {
                label: Type.String({ pattern: "\\S", maxLength: 60 }),
                description: Type.String({ pattern: "\\S" }),
                preview: Type.Optional(
                  Type.String({ description: "Markdown, code, or a mockup for this option." }),
                ),
                image: Type.Optional(
                  Type.String({
                    pattern: "\\S",
                    description:
                      "Path to a local PNG, JPEG, GIF, or WebP file (at most 5 MB) shown with this option, such as a chart. Relative paths start at the working directory. Terminals without image support show the file name.",
                  }),
                ),
              },
              { additionalProperties: false },
            ),
            { minItems: MIN_OPTIONS, maxItems: MAX_OPTIONS },
          ),
          multiSelect: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: MAX_QUESTIONS },
    ),
  },
  { additionalProperties: false },
);

export type Questions = Static<typeof QuestionsSchema>;
export type Question = Questions["questions"][number];

export interface Answer {
  questionIndex: number;
  question: string;
  selected: string[];
  custom?: string;
  notes?: string;
}

export interface QuestionResult {
  answers: Answer[];
  cancelled: boolean;
  globalNote?: string;
  unanswered?: number[];
  message?: string;
  error?: "no_ui" | "invalid_questions" | "aborted";
}

/** The dialog's state for one question. */
export interface AnswerDraft {
  selected: Set<number>;
  custom: string;
  notes: string;
}

export type ImageMimeType = "image/png" | "image/jpeg" | "image/gif" | "image/webp";

/** An option's image after loading: its data, or why the dialog cannot show it. */
export type OptionImage =
  | { path: string; name: string; data: string; mimeType: ImageMimeType }
  | { path: string; name: string; problem: string };

/** Option images by their authored path. */
export type OptionImages = ReadonlyMap<string, OptionImage>;

/** Builds a result that carries no answers, optionally explaining why. */
export function cancelledResult(error?: QuestionResult["error"], message?: string): QuestionResult {
  return {
    answers: [],
    cancelled: true,
    ...(error ? { error } : {}),
    ...(message ? { message } : {}),
  };
}

/** Returns a model-readable problem the schema cannot express, or `undefined`. */
export function findQuestionsProblem(params: Questions): string | undefined {
  if (
    params.questions.some((question) =>
      question.options.some((option) => RESERVED_LABEL.test(option.label)),
    )
  )
    return `Do not author ${RESERVED_LABELS_TEXT} options. The UI provides custom answers and navigation.`;
  return undefined;
}

/** Removes terminal control sequences from every authored string before display. */
export function sanitizeQuestions(params: Questions): Questions {
  return {
    questions: params.questions.map((question) => ({
      ...question,
      question: stripTerminalSequences(question.question),
      header: stripTerminalSequences(question.header),
      options: question.options.map((option) => ({
        ...option,
        label: stripTerminalSequences(option.label),
        description: stripTerminalSequences(option.description),
        ...(option.preview == null ? {} : { preview: stripTerminalSequences(option.preview) }),
        ...(option.image == null ? {} : { image: stripTerminalSequences(option.image) }),
      })),
    })),
  };
}

/** The image type that the file's first bytes declare, whatever its extension says. */
function detectImageType(bytes: Buffer): ImageMimeType | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const header = bytes.toString("latin1", 0, 12);
  if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) return "image/gif";
  if (header.startsWith("RIFF") && header.endsWith("WEBP")) return "image/webp";
  return undefined;
}

/** A short reason for a failed file operation, such as `file not found`. */
function fileProblem(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return "file not found";
  if (code === "EACCES" || code === "EPERM") return "permission denied";
  return code ?? (error instanceof Error ? error.message : String(error));
}

/** Reads one option image, resolving a relative path against `cwd`. */
async function loadOptionImage(path: string, cwd: string): Promise<OptionImage> {
  const file = resolve(cwd, path);
  const name = basename(file);
  const unavailable = (problem: string): OptionImage => ({ path, name, problem });
  try {
    // Check before reading: reading a FIFO or a huge file would block or waste memory.
    const info = await stat(file);
    if (!info.isFile()) return unavailable("not a regular file");
    if (info.size > MAX_IMAGE_BYTES) return unavailable("larger than 5 MB");
    const bytes = await readFile(file);
    if (bytes.length > MAX_IMAGE_BYTES) return unavailable("larger than 5 MB");
    const mimeType = detectImageType(bytes);
    if (!mimeType) return unavailable("not a PNG, JPEG, GIF, or WebP image");
    const data = bytes.toString("base64");
    // The terminal sizes the image from these, so an image without them cannot be drawn.
    if (!getImageDimensions(data, mimeType)) return unavailable("unreadable image data");
    return { path, name, data, mimeType };
  } catch (error) {
    return unavailable(fileProblem(error));
  }
}

/**
 * Reads every option image once, before the dialog opens, so rendering never touches the disk.
 * A bad image does not fail the questionnaire. Its entry explains the problem instead.
 */
export async function loadOptionImages(params: Questions, cwd: string): Promise<OptionImages> {
  const paths = new Set(
    params.questions.flatMap((question) =>
      question.options.flatMap((option) => (option.image == null ? [] : [option.image])),
    ),
  );
  const images = await Promise.all([...paths].map((path) => loadOptionImage(path, cwd)));
  return new Map(images.map((image) => [image.path, image]));
}

export function collectAnswers(
  params: Questions,
  drafts: readonly AnswerDraft[],
  globalNote: string,
): QuestionResult {
  const answers: Answer[] = [];
  const unanswered: number[] = [];
  params.questions.forEach((question, questionIndex) => {
    const draft = drafts[questionIndex]!;
    const selected = question.options
      .filter((_option, index) => draft.selected.has(index))
      .map((option) => option.label);
    const custom = draft.custom.trim();
    const notes = draft.notes.trim();
    if (!selected.length && !custom) unanswered.push(questionIndex);
    if (!selected.length && !custom && !notes) return;
    answers.push({
      questionIndex,
      question: question.question,
      selected,
      ...(custom ? { custom } : {}),
      ...(notes ? { notes } : {}),
    });
  });
  const note = globalNote.trim();
  return {
    answers,
    cancelled: false,
    ...(note ? { globalNote: note } : {}),
    ...(unanswered.length ? { unanswered } : {}),
  };
}

export function answerText(answer: Answer): string {
  return [...answer.selected, answer.custom].filter(Boolean).join(", ") || "Not answered";
}
