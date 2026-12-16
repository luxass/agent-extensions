import type { Theme } from "@earendil-works/pi-coding-agent";

import { formatSize, gistLabel, plural } from "../format.ts";
import type { GistDetail, GistFile } from "../gists.ts";
import { contentLines, type FileBodyCache } from "./file-body.ts";
import { maxScrollTop, scrollWindow } from "./scroll-window.ts";
import { cutPlainText, fitLine } from "./text-layout.ts";

/** The lines of one file in the laid-out gist: its header line and its last line. */
interface FileRow {
  filename: string;
  start: number;
  end: number;
}

/**
 * The reading view of one gist: every file as a block with a header line, under a file cursor.
 * Enter collapses or expands the file under the cursor. The state is kept while the viewer
 * closes for a dialog, so the reader comes back where it was.
 */
export class GistReader {
  gistId: string | undefined;
  private readonly collapsed = new Set<string>();
  /** File name under the cursor. A rename moves the cursor to the new name. */
  private cursorName: string | undefined;
  private fileRows: FileRow[] = [];
  scrollTop = 0;
  page = 1;
  private lineCount = 0;

  /** Starts over for another gist. */
  show(gistId: string): void {
    if (gistId === this.gistId) return;
    this.gistId = gistId;
    this.collapsed.clear();
    this.cursorName = undefined;
    this.fileRows = [];
    this.lineCount = 0;
    this.scrollTop = 0;
  }

  /** The file under the cursor. The cursor starts on the first file. */
  selectedFile(detail: GistDetail): GistFile | undefined {
    const file = detail.files.find((item) => item.filename === this.cursorName) ?? detail.files[0];
    this.cursorName = file?.filename;
    return file;
  }

  /** Puts the cursor on a file, such as a file that was just added or renamed. */
  selectFile(filename: string): void {
    this.cursorName = filename;
  }

  /** Moves the file cursor and scrolls the file's header into view. */
  moveCursor(detail: GistDetail, delta: number): void {
    const names = detail.files.map((file) => file.filename);
    const current = names.indexOf(this.selectedFile(detail)?.filename ?? "");
    const next = Math.max(0, Math.min(names.length - 1, current + delta));
    this.cursorName = names[next];
    const row = this.fileRows[next];
    if (row && (row.start < this.scrollTop || row.start >= this.scrollTop + this.page)) {
      this.scrollTo(row.start);
    }
  }

  toggleSelected(detail: GistDetail): void {
    const name = this.selectedFile(detail)?.filename;
    if (name === undefined) return;
    if (this.collapsed.has(name)) this.collapsed.delete(name);
    else {
      this.collapsed.add(name);
      // The header stays at the same row when its body disappears.
      const row = this.fileRows.find((item) => item.filename === name);
      if (row && row.start < this.scrollTop) this.scrollTop = row.start;
    }
  }

  /** Collapses every file, or expands every file when all are collapsed. */
  toggleAll(detail: GistDetail): void {
    const allCollapsed = detail.files.every((file) => this.collapsed.has(file.filename));
    this.collapsed.clear();
    if (!allCollapsed) for (const file of detail.files) this.collapsed.add(file.filename);
    this.cursorName = detail.files[0]?.filename;
    this.scrollTop = 0;
  }

  private visible(row: FileRow): boolean {
    return row.end > this.scrollTop && row.start < this.scrollTop + this.page;
  }

  scrollTo(top: number): void {
    this.scrollTop = Math.max(0, Math.min(maxScrollTop(this.lineCount, this.page), top));
    // Keep an explicit selection while any of its lines are visible. Once it
    // leaves the window, actions belong to the first file still in view.
    const current = this.fileRows.find((row) => row.filename === this.cursorName);
    if (current && this.visible(current)) return;
    this.cursorName = this.fileRows.find((row) => row.end > this.scrollTop)?.filename;
  }

  scrollBy(delta: number): void {
    this.scrollTo(this.scrollTop + delta);
  }

  private header(file: GistFile, selected: boolean, width: number, theme: Theme): string {
    const arrow = this.collapsed.has(file.filename) ? "▸" : "▾";
    const marker = selected ? theme.fg("accent", "› ") : "  ";
    const facts = [
      gistLabel(file.language ?? ""),
      formatSize(file.size),
      plural(contentLines(file.content).length, "line"),
    ].filter(Boolean);
    // The name is cut before it is colored, so the selection background reaches the line's end.
    const name = cutPlainText(gistLabel(file.filename), Math.max(1, width - 4));
    const line = fitLine(
      `${marker}${theme.fg("accent", arrow)} ${theme.bold(name)}${theme.fg("dim", `  ${facts.join(" · ")}`)}`,
      width,
    );
    return selected ? theme.bg("selectedBg", line) : line;
  }

  /** Exactly `height` lines of `width` columns, with a scrollbar in the last column. */
  render(
    detail: GistDetail,
    bodies: FileBodyCache,
    width: number,
    height: number,
    theme: Theme,
  ): string[] {
    const contentWidth = Math.max(1, width - 1);
    const selected = this.selectedFile(detail);
    const lines: string[] = [];
    const rows: FileRow[] = [];
    for (const file of detail.files) {
      if (lines.length) lines.push("");
      const start = lines.length;
      lines.push(this.header(file, file === selected, contentWidth, theme));
      if (!this.collapsed.has(file.filename)) {
        lines.push("");
        // Two spaces of indent set the content apart from the headers.
        for (const line of bodies.lines(detail.id, file, Math.max(1, contentWidth - 2))) {
          lines.push(`  ${line}`);
        }
      }
      rows.push({ filename: file.filename, start, end: lines.length });
    }
    if (!lines.length) lines.push(theme.fg("dim", "This gist has no files."));
    this.fileRows = rows;
    this.lineCount = lines.length;
    this.page = Math.max(1, height);
    // A resize or file change can move the selected file outside the new layout.
    const cursor = rows.find((row) => row.filename === this.cursorName);
    this.scrollTo(cursor && !this.visible(cursor) ? cursor.start : this.scrollTop);
    return scrollWindow(lines, this.scrollTop, width, height, theme);
  }
}
