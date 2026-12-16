import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** The largest scroll offset for `lineCount` lines in a window of `height` lines. */
export function maxScrollTop(lineCount: number, height: number): number {
  return Math.max(0, lineCount - height);
}

/**
 * Exactly `height` lines of `width` columns from `lines`, starting at `scrollTop`. The last
 * column is a scrollbar when the lines do not fit.
 */
export function scrollWindow(
  lines: readonly string[],
  scrollTop: number,
  width: number,
  height: number,
  theme: Theme,
): string[] {
  const contentWidth = Math.max(1, width - 1);
  const maxScroll = maxScrollTop(lines.length, height);
  const top = Math.max(0, Math.min(scrollTop, maxScroll));
  const thumbHeight = Math.max(1, Math.floor((height * height) / Math.max(height, lines.length)));
  const thumbTop = maxScroll > 0 ? Math.round((top / maxScroll) * (height - thumbHeight)) : 0;
  const rows: string[] = [];
  for (let index = 0; index < height; index++) {
    const fitted = truncateToWidth(lines[top + index] ?? "", contentWidth, "");
    const padding = " ".repeat(Math.max(0, contentWidth - visibleWidth(fitted)));
    if (maxScroll === 0) {
      rows.push(`${fitted}${padding} `);
      continue;
    }
    const thumb = index >= thumbTop && index < thumbTop + thumbHeight;
    const bar = theme.fg(thumb ? "scrollbarThumb" : "scrollbarTrack", thumb ? "┃" : "│");
    rows.push(`${fitted}${padding}${bar}`);
  }
  return rows;
}
