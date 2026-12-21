import {
  appendFileSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";

import { getAgentDir } from "@earendil-works/pi-coding-agent";

// Only fixed labels leave the classifier. Provider messages can contain prompts or secrets.
export function failureReason(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  const status = error instanceof Error && "status" in error ? error.status : undefined;
  if (status === 429 || /\b429\b|rate limit/i.test(message)) return "rate limited";
  if (status === 401 || status === 403 || /\b(401|403)\b|unauthorized/i.test(message))
    return "authentication or permission denied";
  if (/timed? out|timeout/i.test(message)) return "provider timeout";
  if (
    (typeof status === "number" && status >= 500 && status < 600) ||
    /\b5\d\d\b|provider unavailable/i.test(message)
  )
    return "provider unavailable";
  if (/ECONNRESET|ENOTFOUND|fetch failed|network error/i.test(message)) return "connection failure";
  if (/token cap/i.test(message)) return "summary hit output limit";
  if (/attempted to call a tool/i.test(message)) return "unexpected tool call";
  if (/aborted/i.test(message)) return "provider aborted request";
  if (/Summary input does not fit/i.test(message)) return "summary input too large";
  return "unclassified summary error";
}

export type FailureReason =
  | ReturnType<typeof failureReason>
  | "invalid summary format"
  | "foreground timeout";

export function logFailure(
  reason: FailureReason,
  attempt: number,
  tokens: number,
  idle: boolean,
  durationMs: number,
  waitMs: number,
) {
  try {
    const directory = join(getAgentDir(), "logs");
    const path = join(directory, "background-compaction.log");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (file && !file.isFile()) return false;
    const line = `${new Date().toISOString()} ${idle ? "idle" : "active"} attempt=${attempt} tokens=${tokens} reason=${reason} duration_ms=${durationMs} wait_ms=${waitMs}\n`;
    if (file && file.size + line.length > 65536) renameSync(path, path + ".1");
    const fd = openSync(
      path,
      constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      appendFileSync(fd, line);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    // A read-only filesystem must never interfere with Pi's native recovery.
    return false;
  }
}
