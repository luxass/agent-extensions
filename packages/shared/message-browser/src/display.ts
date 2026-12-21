import { stripTerminalSequences } from "@earendil-works/pi-tui";

/**
 * Compact age such as "now", "5m", "3h", "2d", "7mo", or "1y".
 * Both timestamps are milliseconds since the epoch.
 */
export function relativeAge(timestamp: number, now: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return "";
  }
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 60) {
    return "now";
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  if (days < 30) {
    return `${days}d`;
  }
  if (days < 365) {
    return `${Math.floor(days / 30)}mo`;
  }
  return `${Math.floor(days / 365)}y`;
}

function cleanTerminalText(text: string): string {
  return (
    stripTerminalSequences(text)
      .replace(/\r\n?/gu, "\n")
      // oxlint-disable-next-line no-control-regex -- keep only tabs and newlines among ASCII controls.
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, "")
  );
}

/**
 * Removes terminal escapes and control characters but keeps tabs and line breaks.
 */
export function cleanForClipboard(text: string): string {
  return cleanTerminalText(text).replace(/[\u0080-\u009f]/gu, "");
}

/**
 * Removes terminal escapes and ASCII controls that disrupt the picker layout.
 * Tabs become four spaces. Newlines stay.
 */
export function cleanForDisplay(text: string): string {
  return cleanTerminalText(text).replace(/\t/gu, "    ");
}

/**
 * Collapses runs of whitespace to single spaces without trimming either end.
 */
export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/gu, " ");
}
