/**
 * The full text of a match, for copying it or inserting it into the prompt.
 * A hit only carries the window around the match (see windowAroundMatch()),
 * so the whole item is read again: from memory for the open session, or from
 * the session file through the index worker for other sessions.
 */

import { cleanForClipboard as cleanMatchText } from "@luxass/message-browser/display";

import type { CurrentSessionSearcher } from "./current-session-search.ts";
import type { SearchHit } from "./hits.ts";
import type { IndexSearcher } from "./index-client.ts";

/** Where the full text of a hit can come from. */
export interface MatchTextSources {
  current: Pick<CurrentSessionSearcher, "owns" | "fullText">;
  /** Undefined when the all-sessions index cannot run. */
  index: Pick<IndexSearcher, "readItem"> | undefined;
}

export { cleanMatchText };

/**
 * The whole text of the hit's item, cleaned with cleanMatchText(). When the
 * item cannot be read again, a hit that already shows its whole item still
 * gives its text. Otherwise this throws, so nothing partial is copied.
 */
export async function readMatchText(hit: SearchHit, sources: MatchTextSources): Promise<string> {
  let fullText: string | undefined;
  if (sources.current.owns(hit)) {
    fullText = sources.current.fullText(hit.entryId, hit.part);
  }
  if (fullText === undefined && hit.sessionFile !== undefined && sources.index !== undefined) {
    fullText = await sources.index.readItem({
      sessionFile: hit.sessionFile,
      entryId: hit.entryId,
      part: hit.part,
    });
  }
  if (fullText === undefined) {
    if (hit.clippedStart || hit.clippedEnd) {
      throw new Error("the session file changed since the search; search again");
    }
    fullText = hit.text;
  }
  return cleanMatchText(fullText);
}

/** "Copied 1,234 characters": the status note after a copy. */
export function copiedNoteText(text: string): string {
  const count = Array.from(text).length;
  return `Copied ${count.toLocaleString("en-US")} ${count === 1 ? "character" : "characters"}`;
}
