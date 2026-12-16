import {
  getLanguageFromPath,
  getMarkdownTheme,
  highlightCode,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { Markdown, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

import { gistDisplayText } from "../format.ts";
import type { GistFile } from "../gists.ts";

// Pi's Markdown marks links with OSC sequences. Inside a framed pane they break the frame.
// oxlint-disable-next-line no-control-regex -- removing OSC terminal sequences is the point.
const OSC_SEQUENCES = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

/** Whether a file is drawn as Markdown instead of as code. */
export function isMarkdownFile(file: Pick<GistFile, "filename" | "language">): boolean {
  return file.language === "Markdown" || /\.(md|markdown|mdx)$/i.test(file.filename);
}

/** The lines of a file's text, without the empty line after a final line break. */
export function contentLines(content: string): string[] {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
}

/** Code with highlighting and a dim line-number gutter. Long lines wrap under the gutter. */
function renderCode(file: GistFile, width: number, theme: Theme): string[] {
  const text = gistDisplayText(file.content).replace(/\t/g, "  ");
  const language = getLanguageFromPath(file.filename);
  const plain = contentLines(text);
  const highlighted = language ? highlightCode(plain.join("\n"), language) : plain;
  const gutterWidth = String(plain.length).length;
  const codeWidth = Math.max(1, width - gutterWidth - 3);
  const lines: string[] = [];
  highlighted.forEach((line, index) => {
    const wrapped = visibleWidth(line) <= codeWidth ? [line] : wrapTextWithAnsi(line, codeWidth);
    wrapped.forEach((part, partIndex) => {
      const number =
        partIndex === 0 ? String(index + 1).padStart(gutterWidth) : " ".repeat(gutterWidth);
      lines.push(`${theme.fg("dim", `${number} │`)} ${truncateToWidth(part, codeWidth, "")}`);
    });
  });
  return lines;
}

/** Draws a file's content in `width` columns: Markdown rendered, code highlighted. */
export function renderFileBody(file: GistFile, width: number, theme: Theme): string[] {
  let lines: string[];
  if (!file.content) lines = [theme.fg("dim", "(empty file)")];
  else if (isMarkdownFile(file)) {
    lines = new Markdown(gistDisplayText(file.content), 0, 0, getMarkdownTheme())
      .render(width)
      .map((line) => line.replace(OSC_SEQUENCES, ""));
  } else lines = renderCode(file, width, theme);
  if (file.truncated) {
    lines.push(
      "",
      theme.fg(
        "warning",
        "GitHub cut this file because it is large. Press o to open the whole gist in the browser.",
      ),
    );
  }
  return lines;
}

/**
 * Keeps the drawn lines of each file while its content and the width stay the same, so Markdown
 * and highlighting run once per file and not on every frame.
 */
export class FileBodyCache {
  private readonly entries = new Map<string, { content: string; width: number; lines: string[] }>();
  private readonly theme: Theme;

  constructor(theme: Theme) {
    this.theme = theme;
  }

  lines(gistId: string, file: GistFile, width: number): string[] {
    const key = `${gistId}\n${file.filename}`;
    const cached = this.entries.get(key);
    if (cached?.content === file.content && cached.width === width) return cached.lines;
    const lines = renderFileBody(file, width, this.theme);
    this.entries.set(key, { content: file.content, width, lines });
    return lines;
  }

  /** Drops every drawn file, after a theme change. */
  clear(): void {
    this.entries.clear();
  }
}
