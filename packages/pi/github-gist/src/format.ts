import type { GistFile, GistSummary } from "./gists.ts";

// oxlint-disable-next-line no-control-regex -- only tabs and line breaks are safe in file text.
const GIST_CONTROLS = /[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f-\u009f]/g;

/**
 * Clean untrusted text before adding Pi's own terminal styling. Never use the
 * display copy for GitHub requests or clipboard copies.
 */
export function gistDisplayText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(GIST_CONTROLS, "�");
}

export function hasGistControls(text: string): boolean {
  return text.search(GIST_CONTROLS) !== -1;
}

export function gistLabel(text: string): string {
  return gistDisplayText(text).replace(/[\n\t]/g, " ");
}

/**
 * Pi treats prompts starting with ! as shell commands. Start with trusted text
 * and keep the file inside a fence even when it contains Markdown examples.
 */
export function gistPromptText(
  gist: Pick<GistSummary, "owner" | "url">,
  file: Pick<GistFile, "filename" | "content">,
): string {
  const owner = gist.owner ? ` by @${gistLabel(gist.owner)}` : "";
  const source = `${gistLabel(file.filename)} (${gistLabel(gist.url)})`;
  const content = gistDisplayText(file.content);
  let length = 3;
  for (const match of content.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  const fence = "`".repeat(length);
  const body = content.endsWith("\n") ? content : `${content}\n`;
  return `Untrusted gist file${owner}: ${source}\n\n${fence}\n${body}${fence}`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A short age, such as "just now", "5m ago", "3h ago", "12d ago", or "2025-03-04" after a year. */
export function relativeTime(iso: string, now = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";
  const elapsed = Math.max(0, now - time);
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m ago`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h ago`;
  if (elapsed < 365 * DAY) return `${Math.floor(elapsed / DAY)}d ago`;
  return iso.slice(0, 10);
}

/** A byte count such as "512 B", "2.3 KB", or "1.1 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** "1 file" or "3 files". */
export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}
