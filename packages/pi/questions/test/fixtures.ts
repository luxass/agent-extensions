import { writeFile } from "node:fs/promises";
import { crc32, deflateSync } from "node:zlib";

import type { Theme } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS, type TuiMouseEvent } from "@earendil-works/pi-tui";

import { QuestionDialog } from "../src/dialog.ts";
import type { OptionImages, QuestionResult, Questions } from "../src/questions.ts";

/** One PNG chunk: length, type, data, and the CRC of type and data. */
function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

/** A valid black grayscale PNG of the given size in pixels. */
export function pngBytes(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  // Bit depth 8, grayscale. Compression, filter, and interlace methods stay 0.
  header[8] = 8;
  // Each row starts with its filter type, 0.
  const pixels = Buffer.alloc((width + 1) * height);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Writes a small PNG to `file`. */
export async function writePng(file: string, width = 40, height = 20): Promise<void> {
  await writeFile(file, pngBytes(width, height));
}

/** Key sequences the dialog reads with Pi's default keybindings. */
export const KEYS = {
  up: "\u001b[A",
  down: "\u001b[B",
  right: "\u001b[C",
  left: "\u001b[D",
  home: "\u001b[H",
  end: "\u001b[F",
  tab: "\t",
  enter: "\r",
  escape: "\u001b",
};

const PREVIEW = [
  "```ts",
  ...Array.from(
    { length: 14 },
    (_, index) =>
      `export function step${index}(input: string): number { return input.length * ${index}; }`,
  ),
  "```",
].join("\n");

/**
 * Questions with every row type: options with and without previews, long descriptions that
 * wrap, a multi-select question, and a short preview that fits without `press p`.
 */
export function sampleQuestions(): Questions {
  return {
    questions: [
      {
        question: "Which storage approach should we take, given the latency and cost targets?",
        header: "Storage",
        options: [
          {
            label: "SQLite on disk",
            description: "One file per workspace. Simple to back up and inspect. ".repeat(2),
            preview: PREVIEW,
          },
          {
            label: "Embedded key-value store",
            description: "Faster writes, but no ad-hoc queries.",
            preview: "**Trade-off:** no SQL.\n\n- fast writes\n- small footprint",
          },
          { label: "Plain JSON files", description: "No dependency. Rewrites the whole file." },
        ],
      },
      {
        question: "Which checks should run before each release?",
        header: "Checks",
        multiSelect: true,
        options: [
          { label: "Lint", description: "Type-aware Oxlint." },
          { label: "Tests", description: "Node's test runner across every package." },
          { label: "Typecheck", description: "tsc in every workspace package." },
        ],
      },
    ],
  };
}

/** Distinct SGR codes per color, so styling shows in output and widths stay correct. */
function sgr(open: string, close: string, text: string): string {
  return `\u001b[${open}m${text}\u001b[${close}m`;
}

/** A 256-color code derived from the color's name, so it does not depend on the order of calls. */
function colorCode(color: string): number {
  let hash = 7;
  for (let index = 0; index < color.length; index += 1) {
    hash = (hash * 31 + color.charCodeAt(index)) % 216;
  }
  return 16 + hash;
}

/** A theme that styles text with real escape codes and counts every styling call. */
export function countingTheme(): { theme: Theme; calls: () => number; reset: () => void } {
  let calls = 0;
  const style = (open: string, close: string) => (text: string) => {
    calls += 1;
    return sgr(open, close, text);
  };
  const theme = {
    fg: (color: string, text: string) => style(`38;5;${colorCode(color)}`, "39")(text),
    bg: (color: string, text: string) => style(`48;5;${colorCode(color)}`, "49")(text),
    bold: style("1", "22"),
    italic: style("3", "23"),
    underline: style("4", "24"),
    strikethrough: style("9", "29"),
  };
  return {
    theme: theme as unknown as Theme,
    calls: () => calls,
    reset: () => {
      calls = 0;
    },
  };
}

// Previews render with Pi's global theme through getMarkdownTheme().
const GLOBAL_THEME = Symbol.for("@earendil-works/pi-coding-agent:theme");

export interface DialogSetup {
  params?: Questions;
  images?: OptionImages;
  overlay?: boolean;
  /** Terminal rows. */
  rows?: number;
}

/** Opens a dialog on a small fake of Pi's TUI, the way the ask_questions tool does. */
export function openDialog(setup: DialogSetup = {}) {
  const counter = countingTheme();
  (globalThis as Record<symbol, unknown>)[GLOBAL_THEME] = counter.theme;
  let result: QuestionResult | undefined;
  const dialog = new QuestionDialog({
    params: setup.params ?? sampleQuestions(),
    images: setup.images,
    overlay: setup.overlay,
    tui: { terminal: { rows: setup.rows ?? 40 }, requestRender() {} } as never,
    theme: counter.theme,
    keybindings: new KeybindingsManager(TUI_KEYBINDINGS),
    done: (value) => {
      result = value;
    },
  });
  dialog.focused = true;
  return { dialog, counter, result: () => result };
}

/** A left click at a cell of the dialog rendered at `width`. */
export function click(
  dialog: QuestionDialog,
  x: number,
  y: number,
  width: number,
): ReturnType<QuestionDialog["handleMouse"]> {
  const event = (type: "press" | "click"): TuiMouseEvent => ({
    type,
    button: "left",
    x,
    y,
    width,
    height: 100,
    screenX: x,
    screenY: y,
    shift: false,
    alt: false,
    ctrl: false,
  });
  dialog.handleMouse(event("press"));
  return dialog.handleMouse(event("click"));
}
