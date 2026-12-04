/**
 * Messages between pi's main thread and the index worker.
 * Type-only apart from two constants: erasable TypeScript, no pi imports.
 */

import type { SearchHit } from "./hits.ts";
import type { RoleFilter } from "./query.ts";
import type { SyncProgress, SyncSummary } from "./session-index.ts";

/** Passed as workerData. */
export interface WorkerSetup {
  databasePath: string;
  /** Identifies this pi process in file claims. */
  ownerId: string;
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
  | { type: "search"; requestId: number; queryText: string; roleFilter: RoleFilter; limit: number }
  | { type: "close" };

export type WorkerReply =
  | ({ type: "progress" } & SyncProgress)
  | { type: "synced"; summary: SyncSummary }
  | { type: "results"; requestId: number; hits: SearchHit[]; truncated: boolean }
  | { type: "failed"; requestId?: number; message: string };
