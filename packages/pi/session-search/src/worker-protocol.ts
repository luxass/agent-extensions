/**
 * Messages between pi's main thread and the index worker.
 * Only types and two constants, so the worker can load it without Pi packages.
 */

import type { SearchHit } from "./hits.ts";
import type { RoleFilter } from "./query.ts";
import type { SyncProgress, SyncSummary } from "./session-index.ts";

/** Passed as workerData. */
export interface WorkerSetup {
  databasePath: string;
  /**
   * Shared Int32 slots the main thread writes while the worker is busy:
   * the newest search request id, and a stop flag for indexing.
   */
  signals: SharedArrayBuffer;
}

/** Slot holding the newest search request id. Older searches stop early. */
export const SEARCH_SLOT = 0;
/** Slot that is non-zero when indexing should stop after the current transaction. */
export const STOP_SLOT = 1;
export const SIGNAL_SLOTS = 2;

export type WorkerRequest =
  | { type: "sync"; roots: string[] }
  | {
      type: "search";
      requestId: number;
      queryText: string;
      roleFilter: RoleFilter;
      limit: number;
      /** Time of the search in milliseconds since the epoch, for relative since: and until:. */
      now: number;
      /** Most hits per session file. Undefined for no cap. */
      perSessionLimit: number | undefined;
      /** Session file whose hits are left out. Undefined to keep every file. */
      excludeSessionFile: string | undefined;
    }
  | {
      /** Reads one item's full text, for copying or inserting a match. */
      type: "readItem";
      requestId: number;
      sessionFile: string;
      entryId: string;
      part: number;
    }
  | { type: "close" };

export type WorkerReply =
  | ({ type: "progress" } & SyncProgress)
  | { type: "synced"; summary: SyncSummary }
  | {
      type: "results";
      requestId: number;
      hits: SearchHit[];
      truncated: boolean;
      /** Session files that had more matches than perSessionLimit allowed. */
      sessionsWithMore: string[];
    }
  | {
      type: "item";
      requestId: number;
      /** Undefined when the file no longer holds the indexed item. */
      text: string | undefined;
    }
  | { type: "failed"; requestId?: number; message: string };
