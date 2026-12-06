import { readFile } from "node:fs/promises";

import { SessionManager, type AgentSession, type FileEntry } from "@earendil-works/pi-coding-agent";

type AgentMessage = AgentSession["messages"][number];

/** Characters parsed between two pauses, so a large file does not hold up drawing. */
const PARSE_BATCH_CHARS = 256 * 1024;

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Reads the conversation of a saved agent session, as `SessionManager.open(file)
 * .buildSessionContext()` does, without blocking the terminal. The file is read asynchronously
 * and parsed in batches with pauses between them. Unlike `SessionManager.open`, it never writes the
 * file. A missing or unreadable file gives an empty conversation.
 */
export async function readSavedTranscript(file: string): Promise<readonly AgentMessage[]> {
  try {
    const content = await readFile(file, "utf8");
    const entries: FileEntry[] = [];
    let parsedChars = 0;
    for (const line of content.split("\n")) {
      if (parsedChars >= PARSE_BATCH_CHARS) {
        parsedChars = 0;
        await nextTurn();
      }
      parsedChars += line.length;
      if (!line.trim()) continue;
      try {
        entries.push(JSON.parse(line) as FileEntry);
      } catch {
        // Pi skips malformed lines too.
      }
    }
    // An in-memory session builds the same context as an opened file, and writes nothing.
    return SessionManager.inMemory(undefined, undefined, entries).buildSessionContext().messages;
  } catch {
    return [];
  }
}
