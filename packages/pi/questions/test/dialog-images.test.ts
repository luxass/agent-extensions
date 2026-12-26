import {
  Image,
  MouseRegion,
  resetCapabilitiesCache,
  setCapabilities,
  stripTerminalSequences,
  visibleWidth,
  type ImageProtocol,
} from "@earendil-works/pi-tui";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OptionImage, Questions } from "../src/questions.ts";
import { KEYS, openDialog, pngBytes } from "./fixtures.ts";

const SIDE_BY_SIDE = 120;
const KITTY = "\u001b_G";
const ITERM2 = "\u001b]1337;File=";
const PNG = pngBytes(40, 20).toString("base64");
const LINE_CHART = pngBytes(30, 20).toString("base64");

/** An image question: with and without a preview, an image that failed to load, and none. */
function imageQuestions(): Questions {
  return {
    questions: [
      {
        question: "Which chart should the report use?",
        header: "Chart",
        options: [
          {
            label: "Bar chart",
            description: "Compare totals.",
            image: "charts/bars.png",
            preview: "**Bars** sort by total.",
          },
          { label: "Line chart", description: "Show the trend.", image: "lines.png" },
          {
            label: "Pie chart",
            description: "Show shares.",
            image: "pie.png",
            preview: "Shares of 100%.",
          },
          { label: "Table", description: "Exact numbers.", preview: "Rows and columns." },
        ],
      },
    ],
  };
}

const IMAGES = new Map<string, OptionImage>([
  [
    "charts/bars.png",
    { path: "charts/bars.png", name: "bars.png", data: PNG, mimeType: "image/png" },
  ],
  ["lines.png", { path: "lines.png", name: "lines.png", data: LINE_CHART, mimeType: "image/png" }],
  ["pie.png", { path: "pie.png", name: "pie.png", problem: "file not found" }],
]);

/** Pretends the terminal draws images with `protocol`, or cannot draw them. */
function useTerminal(protocol: ImageProtocol): void {
  setCapabilities({ images: protocol, trueColor: true, hyperlinks: true });
}

interface Render {
  keys?: string[];
  width?: number;
  rows?: number;
  overlay?: boolean;
}

/** The dialog's lines after `keys`, from a fresh dialog with the image questions. */
function renderImages({ keys = [], width = SIDE_BY_SIDE, rows = 80, overlay }: Render = {}) {
  const { dialog } = openDialog({ params: imageQuestions(), images: IMAGES, overlay, rows });
  let lines = dialog.render(width);
  for (const key of keys) {
    dialog.handleInput(key);
    lines = dialog.render(width);
  }
  return lines;
}

/** The row of the first line that contains `text`, ignoring styling. */
function rowOf(lines: readonly string[], text: string): number {
  // oxlint-disable-next-line no-control-regex -- the test compares text without SGR codes.
  const row = lines.findIndex((line) => line.replaceAll(/\u001b\[[\d;]*m/gu, "").includes(text));
  expect(row, `no line contains ${text}`).not.toBe(-1);
  return row;
}

/** The Kitty image ID that the dialog's image line uses. */
function imageId(lines: readonly string[]): string | undefined {
  return /,i=(\d+)/u.exec(lines[rowOf(lines, KITTY)]!)?.[1];
}

/** Whether the preview sits beside the choices: its title shares a row with an option. */
function isSideBySide(lines: readonly string[]): boolean {
  return lines[rowOf(lines, "Preview")]!.includes("Bar chart");
}

afterEach(() => resetCapabilitiesCache());

describe("question dialog images in a terminal that draws them", () => {
  it("draws the image above the preview, stacked below the choices at any width", () => {
    useTerminal("kitty");
    for (const width of [80, SIDE_BY_SIDE]) {
      const lines = renderImages({ width });
      const image = rowOf(lines, KITTY);
      expect(rowOf(lines, "Submit")).toBeLessThan(rowOf(lines, "Preview"));
      expect(image).toBeGreaterThan(rowOf(lines, "Preview"));
      expect(rowOf(lines, "sort by total")).toBeGreaterThan(image);
      for (const line of lines) expect(visibleWidth(line)).toBe(width);
      const imageLine = lines[image]!;
      expect(stripTerminalSequences(imageLine.slice(0, imageLine.indexOf(KITTY)))).toBe("│ ");
      expect(imageLine).toContain(PNG);
    }
  });

  it("keeps the image line whole and the right border in place for iTerm2", () => {
    useTerminal("iterm2");
    const lines = renderImages();
    const line = lines[rowOf(lines, ITERM2)]!;
    expect(line).toContain(PNG);
    // The image moves the cursor across its width, so the padding leaves that many columns.
    const width = Number(/width=(\d+)/u.exec(line)?.[1]);
    const afterImage = line.slice(line.lastIndexOf("\u0007") + 1);
    const padding = afterImage.length - afterImage.trimStart().length;
    expect(afterImage.trimStart()).toContain(" │");
    expect(2 + width + padding + 2).toBe(SIDE_BY_SIDE);
  });

  it("keeps a question with a picture stacked on options without one", () => {
    useTerminal("kitty");
    const lines = renderImages({ keys: [KEYS.down, KEYS.down, KEYS.down] });
    expect(rowOf(lines, "Submit")).toBeLessThan(rowOf(lines, "Preview"));
    rowOf(lines, "Rows and columns.");
    expect(lines.every((line) => !line.includes(KITTY))).toBeTruthy();
  });

  it("shows an image without a preview below the choices and in the full preview", () => {
    useTerminal("kitty");
    const below = renderImages({ keys: [KEYS.down] });
    expect(rowOf(below, "Submit")).toBeLessThan(rowOf(below, KITTY));
    expect(below[rowOf(below, KITTY)]).toContain(LINE_CHART);
    rowOf(below, "p preview");
    const full = renderImages({ keys: [KEYS.down, "p"], rows: 40 });
    expect(full[rowOf(full, KITTY)]).toContain(LINE_CHART);
    rowOf(full, "Option preview");
  });

  it("keeps the picture's Kitty image ID when the option is focused again", () => {
    useTerminal("kitty");
    const { dialog } = openDialog({ params: imageQuestions(), images: IMAGES, rows: 80 });
    const first = imageId(dialog.render(SIDE_BY_SIDE));
    expect(first).toBeDefined();
    dialog.handleInput(KEYS.down);
    const second = imageId(dialog.render(SIDE_BY_SIDE));
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    dialog.handleInput(KEYS.up);
    expect(imageId(dialog.render(SIDE_BY_SIDE))).toBe(first);
  });

  it("explains an image that failed to load", () => {
    useTerminal("kitty");
    const lines = renderImages({ keys: [KEYS.down, KEYS.down] });
    expect(rowOf(lines, "[image unavailable: pie.png: file not found]")).toBeLessThan(
      rowOf(lines, "Shares of 100%"),
    );
  });
});

/** Two charts with 3:2 images and short previews, like the matplotlib charts a model draws. */
function chartQuestions(): Questions {
  return {
    questions: [
      {
        question: "Which chart should the report use?",
        header: "Chart",
        options: [
          {
            label: "Bar chart",
            description: "Compare totals.",
            image: "bars.png",
            preview: "- **Bars** sort by total.\n- March is the tallest.",
          },
          {
            label: "Line chart",
            description: "Show the trend.",
            image: "lines.png",
            preview: "The **trend** rises.",
          },
        ],
      },
    ],
  };
}

const CHART = pngBytes(600, 400).toString("base64");
const CHART_IMAGES = new Map<string, OptionImage>(
  ["bars.png", "lines.png"].map((name) => [
    name,
    { path: name, name, data: CHART, mimeType: "image/png" },
  ]),
);

/** A wide terminal, as in the report. 48 rows leave the dialog's body 27 rows. */
const WIDE = 165;
const TALL = 48;

/** The chart dialog's lines after `keys`. */
function renderCharts(rows: number, keys: string[] = []) {
  const { dialog } = openDialog({ params: chartQuestions(), images: CHART_IMAGES, rows });
  let lines = dialog.render(WIDE);
  for (const key of keys) {
    dialog.handleInput(key);
    lines = dialog.render(WIDE);
  }
  for (const line of lines) expect(visibleWidth(line)).toBe(WIDE);
  return lines;
}

/** How many rows the dialog's Kitty image covers. */
function imageRows(lines: readonly string[]): number {
  return Number(/,r=(\d+)/u.exec(lines[rowOf(lines, KITTY)]!)?.[1]);
}

/** Whether a dialog row shows nothing between its borders. */
function isBlank(line: string): boolean {
  // oxlint-disable-next-line no-control-regex -- the test compares text without SGR codes.
  return /^│ +│$/u.test(line.replaceAll(/\u001b\[[\d;]*m/gu, ""));
}

describe("question dialog images in the rows the dialog leaves free", () => {
  it("fits the image between the choices and its preview in a wide terminal", () => {
    useTerminal("kitty");
    const lines = renderCharts(TALL);
    expect(lines.every((line) => !line.includes("[image:"))).toBeTruthy();
    const image = rowOf(lines, KITTY);
    const rows = imageRows(lines);
    expect(rows).toBeGreaterThanOrEqual(4);
    // A blank row separates the image from the preview, which shows whole above the help line.
    expect(rowOf(lines, "Bars sort by total")).toBe(image + rows + 1);
    expect(rowOf(lines, "March is the tallest")).toBeLessThan(rowOf(lines, "Enter choose"));
    // The whole body fits, so the border shows no scroll position.
    expect(lines.at(-1)!.includes("/")).toBeFalsy();
    // At 42 terminal rows the choices and text leave exactly the four-row minimum.
    expect(imageRows(renderCharts(42))).toBe(4);
  });

  it("names the image when too few rows are free, with the preview right after it", () => {
    useTerminal("kitty");
    // The choices and preview leave zero rows at 36, and just under the minimum at 41.
    for (const rows of [36, 41]) {
      const lines = renderCharts(rows);
      expect(lines.every((line) => !line.includes(KITTY))).toBeTruthy();
      const standIn = rowOf(lines, "[image: bars.png · p to view]");
      // The usual blank row before the preview, and none of the image's rows.
      expect(isBlank(lines[standIn + 1]!)).toBeTruthy();
      expect(rowOf(lines, "Bars sort by total")).toBe(standIn + 2);
    }
  });

  it("gives the image a third of the terminal in the full preview, with the same ID", () => {
    useTerminal("kitty");
    const { dialog } = openDialog({ params: chartQuestions(), images: CHART_IMAGES, rows: TALL });
    const stacked = dialog.render(WIDE);
    dialog.handleInput("p");
    const full = dialog.render(WIDE);
    expect(imageRows(full)).toBe(TALL / 3);
    expect(rowOf(full, KITTY) + imageRows(full)).toBeLessThan(rowOf(full, "Bars sort by total"));
    const stackedId = imageId(stacked);
    expect(stackedId).toBeDefined();
    expect(imageId(full)).toBe(stackedId);
  });
});

describe("question dialog images without a picture", () => {
  it("names the image in a terminal without image support, beside the choices", () => {
    useTerminal(null);
    const lines = renderImages();
    expect(isSideBySide(lines)).toBe(true);
    expect(rowOf(lines, "[image: bars.png]")).toBeLessThan(rowOf(lines, "sort by total"));
    expect(lines.every((line) => !line.includes(KITTY))).toBeTruthy();
    for (const line of lines) expect(visibleWidth(line)).toBe(SIDE_BY_SIDE);
  });

  it("names the image in an overlay, which cannot show pictures", () => {
    useTerminal("kitty");
    const lines = renderImages({ overlay: true });
    expect(isSideBySide(lines)).toBe(true);
    rowOf(lines, "[image: bars.png]");
    expect(lines.every((line) => !line.includes(KITTY))).toBeTruthy();
  });

  it("names the image in the full preview", () => {
    useTerminal(null);
    const lines = renderImages({ keys: ["p"] });
    rowOf(lines, "Option preview");
    expect(rowOf(lines, "[image: bars.png]")).toBeLessThan(rowOf(lines, "sort by total"));
  });
});

describe("question dialog image rendering work", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders each button and the picture once per frame", () => {
    useTerminal("kitty");
    const buttonRenders = vi.spyOn(MouseRegion.prototype, "render");
    const imageRenders = vi.spyOn(Image.prototype, "render");
    const { dialog } = openDialog({ params: imageQuestions(), images: IMAGES, rows: 80 });
    for (const frame of ["first render", "redraw"]) {
      buttonRenders.mockClear();
      imageRenders.mockClear();
      dialog.render(SIDE_BY_SIDE);
      // Four options, then `Type something.` and Submit.
      expect(buttonRenders, frame).toHaveBeenCalledTimes(6);
      expect(imageRenders, frame).toHaveBeenCalledTimes(1);
    }
  });
});
