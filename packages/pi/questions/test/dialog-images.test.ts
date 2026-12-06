import assert from "node:assert/strict";
import { afterEach, describe, mock, test } from "node:test";

import {
  Image,
  MouseRegion,
  resetCapabilitiesCache,
  setCapabilities,
  visibleWidth,
  type ImageProtocol,
} from "@earendil-works/pi-tui";

import type { OptionImage, Questions } from "../src/questions.ts";
import { KEYS, openDialog, pngBytes } from "./fixtures.ts";

const SIDE_BY_SIDE = 120;
const KITTY = "\u001b_G";
const ITERM2 = "\u001b]1337;File=";
const PNG = pngBytes(40, 20).toString("base64");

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
  ["lines.png", { path: "lines.png", name: "lines.png", data: PNG, mimeType: "image/png" }],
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
  assert.notEqual(row, -1, `no line contains ${text}`);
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
  test("draws the image above the preview, stacked below the choices at any width", () => {
    useTerminal("kitty");
    const lines = renderImages();
    const image = rowOf(lines, KITTY);
    assert.equal(isSideBySide(lines), false);
    assert.ok(rowOf(lines, "Submit") < rowOf(lines, "Preview"));
    assert.ok(image > rowOf(lines, "Preview"));
    assert.ok(rowOf(lines, "sort by total") > image);
    // The image takes its rows, and every row keeps the dialog's borders and width.
    for (const line of lines) assert.equal(visibleWidth(line), SIDE_BY_SIDE);
    assert.ok(lines[image]!.startsWith("\u001b[38;5;117m│ \u001b[39m" + KITTY));
  });

  test("keeps the image line whole and the right border in place for iTerm2", () => {
    useTerminal("iterm2");
    const lines = renderImages();
    const line = lines[rowOf(lines, ITERM2)]!;
    assert.ok(line.includes(PNG));
    // The image moves the cursor across its width, so the padding leaves that many columns.
    const width = Number(/width=(\d+)/u.exec(line)?.[1]);
    const afterImage = line.slice(line.lastIndexOf("\u0007") + 1);
    const padding = afterImage.length - afterImage.trimStart().length;
    assert.ok(afterImage.trimStart().includes(" │"));
    assert.equal(2 + width + padding + 2, SIDE_BY_SIDE);
  });

  test("keeps a question with a picture stacked on options without one", () => {
    useTerminal("kitty");
    const lines = renderImages({ keys: [KEYS.down, KEYS.down, KEYS.down] });
    assert.ok(rowOf(lines, "Submit") < rowOf(lines, "Preview"));
    assert.ok(lines.every((line) => !line.includes(KITTY)));
  });

  test("shows the image above the Markdown in the full preview", () => {
    useTerminal("kitty");
    const lines = renderImages({ keys: ["p"], rows: 40 });
    assert.ok(rowOf(lines, KITTY) < rowOf(lines, "sort by total"));
  });

  test("shows an image without a preview below the choices and in the full preview", () => {
    useTerminal("kitty");
    const below = renderImages({ keys: [KEYS.down] });
    assert.ok(rowOf(below, "Line chart") < rowOf(below, KITTY));
    rowOf(below, "p preview");
    const full = renderImages({ keys: [KEYS.down, "p"], rows: 40 });
    rowOf(full, KITTY);
    rowOf(full, "Option preview");
  });

  test("keeps the picture's Kitty image ID when the option is focused again", () => {
    useTerminal("kitty");
    const { dialog } = openDialog({ params: imageQuestions(), images: IMAGES, rows: 80 });
    const first = imageId(dialog.render(SIDE_BY_SIDE));
    dialog.handleInput(KEYS.down);
    dialog.handleInput(KEYS.down);
    dialog.handleInput(KEYS.up);
    dialog.handleInput(KEYS.up);
    assert.equal(imageId(dialog.render(SIDE_BY_SIDE)), first);
  });

  test("explains an image that failed to load", () => {
    useTerminal("kitty");
    const lines = renderImages({ keys: [KEYS.down, KEYS.down] });
    assert.ok(
      rowOf(lines, "[image unavailable: pie.png: file not found]") < rowOf(lines, "Shares of 100%"),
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
  for (const line of lines) assert.equal(visibleWidth(line), WIDE);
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
  test("fits the image between the choices and its preview in a wide terminal", () => {
    useTerminal("kitty");
    const lines = renderCharts(TALL);
    assert.ok(lines.every((line) => !line.includes("[image:")));
    const image = rowOf(lines, KITTY);
    const rows = imageRows(lines);
    assert.ok(rows >= 4);
    // A blank row separates the image from the preview, which shows whole above the help line.
    assert.equal(rowOf(lines, "Bars sort by total"), image + rows + 1);
    assert.ok(rowOf(lines, "March is the tallest") < rowOf(lines, "Enter choose"));
    // The whole body fits, so the border shows no scroll position.
    assert.ok(!lines.at(-1)!.includes("/"));
  });

  test("names the image when too few rows are free, with the preview right after it", () => {
    useTerminal("kitty");
    // 36 rows leave the body 19 rows: the choices and the preview's title take 16 of them.
    const lines = renderCharts(36);
    assert.ok(lines.every((line) => !line.includes(KITTY)));
    const standIn = rowOf(lines, "[image: bars.png · p to view]");
    // The usual blank row before the preview, and none of the image's rows.
    assert.ok(isBlank(lines[standIn + 1]!));
    assert.equal(rowOf(lines, "Bars sort by total"), standIn + 2);
  });

  test("gives the image a third of the terminal in the full preview, with the same ID", () => {
    useTerminal("kitty");
    const { dialog } = openDialog({ params: chartQuestions(), images: CHART_IMAGES, rows: TALL });
    const stacked = dialog.render(WIDE);
    dialog.handleInput("p");
    const full = dialog.render(WIDE);
    assert.equal(imageRows(full), TALL / 3);
    assert.ok(rowOf(full, KITTY) + imageRows(full) < rowOf(full, "Bars sort by total"));
    assert.equal(imageId(full), imageId(stacked));
  });
});

describe("question dialog images without a picture", () => {
  test("names the image in a terminal without image support, beside the choices", () => {
    useTerminal(null);
    const lines = renderImages();
    assert.equal(isSideBySide(lines), true);
    assert.ok(rowOf(lines, "[image: bars.png]") < rowOf(lines, "sort by total"));
    assert.ok(lines.every((line) => !line.includes(KITTY)));
    for (const line of lines) assert.equal(visibleWidth(line), SIDE_BY_SIDE);
  });

  test("names the image in an overlay, which cannot show pictures", () => {
    useTerminal("kitty");
    const lines = renderImages({ overlay: true });
    assert.equal(isSideBySide(lines), true);
    rowOf(lines, "[image: bars.png]");
    assert.ok(lines.every((line) => !line.includes(KITTY)));
  });

  test("names the image in the full preview", () => {
    useTerminal(null);
    const lines = renderImages({ keys: ["p"] });
    assert.ok(rowOf(lines, "[image: bars.png]") < rowOf(lines, "sort by total"));
  });
});

describe("question dialog image rendering work", () => {
  afterEach(() => mock.restoreAll());

  test("renders each button and the picture once per frame", () => {
    useTerminal("kitty");
    const buttonRenders = mock.method(MouseRegion.prototype, "render");
    const imageRenders = mock.method(Image.prototype, "render");
    const { dialog } = openDialog({ params: imageQuestions(), images: IMAGES, rows: 80 });
    dialog.render(SIDE_BY_SIDE);
    buttonRenders.mock.resetCalls();
    imageRenders.mock.resetCalls();
    dialog.render(SIDE_BY_SIDE);
    // Four options, then `Type something.` and Submit.
    assert.equal(buttonRenders.mock.callCount(), 6);
    assert.equal(imageRenders.mock.callCount(), 1);
  });
});
