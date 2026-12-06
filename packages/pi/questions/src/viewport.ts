import {
  ScrollView,
  visibleWidth,
  type Component,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";

const KITTY_PREFIX = "\u001b_G";
const ITERM2_PREFIX = "\u001b]1337;File=";
// oxlint-disable-next-line no-control-regex -- reading image sequences is the point.
const KITTY_CONTROLS = /\u001b_G([^;\u001b]*)/u;
// oxlint-disable-next-line no-control-regex -- iTerm2 image lines start by moving the cursor up.
const MOVE_UP_AT_END = /\u001b\[(\d+)A$/u;
// oxlint-disable-next-line no-control-regex -- removing image sequences is the point.
const KITTY_SEQUENCES = /\u001b_G[^\u001b]*\u001b\\/gu;
// oxlint-disable-next-line no-control-regex -- removing image sequences is the point.
const ITERM2_SEQUENCES = /(?:\u001b\[\d+A)?\u001b\]1337;File=[^\u0007]*\u0007/gu;

/** Where an image line draws, relative to the line and its first column. */
interface ImageLineExtent {
  firstRow: number;
  lastRow: number;
  /** The columns before the image. */
  startCol: number;
  /** The image's width in cells. */
  columns: number;
  /** Kitty images keep the cursor in place. iTerm2 images move it past the image. */
  movesCursor: boolean;
}

/**
 * Reads an image line from pi-tui's `Image`. Pi draws such a line as is, and the image covers
 * the rows below it (Kitty) or above it (iTerm2). pi-tui has the same check, but its packages up
 * to 1.8 do not export it.
 */
function imageLineExtent(line: string): ImageLineExtent | undefined {
  const kittyStart = line.indexOf(KITTY_PREFIX);
  if (kittyStart !== -1) {
    const controls = KITTY_CONTROLS.exec(line)?.[1] ?? "";
    const number = (key: string) =>
      Number(new RegExp(`(?:^|,)${key}=(\\d+)(?:,|$)`, "u").exec(controls)?.[1] ?? 0);
    return {
      firstRow: 0,
      lastRow: Math.max(1, number("r")) - 1,
      startCol: visibleWidth(line.slice(0, kittyStart)),
      columns: number("c"),
      movesCursor: false,
    };
  }
  const iterm2Start = line.indexOf(ITERM2_PREFIX);
  if (iterm2Start === -1) return undefined;
  const moveUp = MOVE_UP_AT_END.exec(line.slice(0, iterm2Start));
  const header = line.slice(iterm2Start, line.indexOf(":", iterm2Start));
  return {
    firstRow: -Number(moveUp?.[1] ?? 0),
    lastRow: 0,
    // visibleWidth would count the cursor-up sequence as text.
    startCol: visibleWidth(line.slice(0, moveUp ? moveUp.index : iterm2Start)),
    columns: Number(/[;=]width=(\d+)(?:;|$)/u.exec(header)?.[1] ?? 0),
    movesCursor: true,
  };
}

/**
 * The column where the cursor ends after writing `line`, or `undefined` for a line without an
 * image. Image lines are not measured with `visibleWidth`, which counts iTerm2's data as text.
 */
export function imageLineWidth(line: string): number | undefined {
  const extent = imageLineExtent(line);
  if (!extent) return undefined;
  return extent.startCol + (extent.movesCursor ? extent.columns : 0);
}

/** Removes Kitty and iTerm2 image sequences from a line, keeping its text. */
function stripImageSequences(line: string): string {
  return line.replaceAll(KITTY_SEQUENCES, "").replaceAll(ITERM2_SEQUENCES, "");
}

/** Bounds a ScrollView inside a custom editor component, including mouse routing. */
export class Viewport extends ScrollView {
  maxHeight = 1;
  totalLines = 0;
  followLine?: (lines: readonly string[]) => number | undefined;
  /** The line shown in place of an image that the viewport would cut. */
  cutImage: () => string = () => "";
  private readonly requestRender: () => void;

  constructor(content: Component, requestRender: () => void) {
    super(content, { scrollbar: "hidden" });
    this.requestRender = requestRender;
  }

  override render(width: number): string[] {
    const lines = super.render(width);
    this.totalLines = lines.length;
    const height = Math.max(1, Math.min(this.maxHeight, Math.max(1, lines.length)));
    this.updateLayout(lines.length, height, this.requestRender);
    const focusLine = this.followLine?.(lines);
    if (focusLine !== undefined && focusLine >= 0) {
      if (focusLine < this.scrollTop) this.scrollTo(focusLine);
      else if (focusLine >= this.scrollTop + height) this.scrollTo(focusLine - height + 1);
    }
    const visible = lines.slice(this.scrollTop, this.scrollTop + height);
    while (visible.length < height) visible.push("");
    this.replaceCutImages(lines, visible);
    return visible;
  }

  /**
   * A terminal draws an image whole, from one line across several rows. An image that the
   * viewport cuts would cover the rows around the viewport, or vanish without a trace, so
   * its first visible row shows `cutImage()` instead and its other rows stay blank.
   */
  private replaceCutImages(lines: readonly string[], visible: string[]): void {
    const top = this.scrollTop;
    const bottom = top + visible.length;
    lines.forEach((line, index) => {
      const extent = imageLineExtent(line);
      if (!extent) return;
      const first = index + extent.firstRow;
      const last = index + extent.lastRow;
      if (last < top || first >= bottom || (first >= top && last < bottom)) return;
      if (index >= top && index < bottom) visible[index - top] = stripImageSequences(line);
      visible[Math.max(first, top) - top] = this.cutImage();
    });
  }

  override handleMouse(event: TuiMouseEvent) {
    if (event.y < 0 || event.y >= this.viewportHeight) return undefined;
    // ScrollView renders its full child in custom components. Translate once,
    // then let the child containers route the event to their buttons or editor.
    return super.handleMouse({
      ...event,
      y: event.y + this.scrollTop,
      height: this.totalLines,
    });
  }
}
