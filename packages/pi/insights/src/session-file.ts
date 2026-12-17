import { constants } from "node:fs";
import { open } from "node:fs/promises";

import {
  parseSessionEntries,
  type SessionEntry,
  type SessionHeader,
} from "@earendil-works/pi-coding-agent";

/**
 * Stream a regular session file without opening it for migration or retaining its messages.
 * Return an entry visitor for the selected header, or undefined to skip the file.
 * The count of malformed lines lets the caller flag or reject partial data.
 */
export async function visitSessionFile(
  path: string,
  onHeader: (header: SessionHeader) => ((entry: SessionEntry) => void) | undefined,
  signal?: AbortSignal,
): Promise<number> {
  signal?.throwIfAborted();
  // A file can become a link or FIFO after readdir. Never follow it or wait for a writer.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Not a session file");
    signal?.throwIfAborted();
    let visit: ((entry: SessionEntry) => void) | undefined;
    let skipped = 0;
    for await (const line of file.readLines()) {
      signal?.throwIfAborted();
      if (!line.trim()) continue;
      const [entry] = parseSessionEntries(line);
      if (!visit) {
        if (entry?.type !== "session" || typeof entry.cwd !== "string" || !entry.cwd) {
          throw new Error("Invalid session header");
        }
        visit = onHeader(entry);
        if (!visit) return 0;
      } else if (typeof entry?.type === "string" && entry.type !== "session") {
        visit(entry);
      } else {
        skipped++;
      }
    }
    if (!visit) throw new Error("Missing session header");
    return skipped;
  } finally {
    await file.close();
  }
}
