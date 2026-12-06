/**
 * Main-thread side of the /find-all index. Starts index workers, forwards
 * requests, and turns replies into promises and progress events. Nothing here
 * touches SQLite or reads session files.
 */

import { Worker } from "node:worker_threads";

import type { SearchHit } from "./hits.ts";
import type { RoleFilter } from "./query.ts";
import type { SyncProgress, SyncSummary } from "./session-index.ts";
import {
  SEARCH_SLOT,
  SIGNAL_SLOTS,
  STOP_SLOT,
  type WorkerReply,
  type WorkerRequest,
  type WorkerSetup,
} from "./worker-protocol.ts";

/** Where the index lives and which session directories it covers. */
export interface IndexLocation {
  databasePath: string;
  sessionRoots: string[];
}

/**
 * Source of the script that starts an index worker. Node refuses to strip
 * TypeScript types from files under node_modules, which is where pi installs
 * packages. The script registers a load hook, scoped to this worker thread and
 * to this package's source folder, that strips the types itself, then imports
 * index-worker.ts. The type stripping API is experimental in Node 24 and warns
 * once; that warning is dropped because the worker's stderr is captured.
 *
 * `sourceFolder` is the folder that holds index-worker.ts. Tests pass a copy
 * placed under node_modules.
 */
export function indexWorkerLoaderSource(
  sourceFolder: URL = new URL("./", import.meta.url),
): string {
  const sourceFolderUrl = sourceFolder.href;
  const workerUrl = new URL("./index-worker.ts", sourceFolder).href;
  return `"use strict";
const { readFileSync } = require("node:fs");
const { registerHooks, stripTypeScriptTypes } = require("node:module");
const sourceFolderUrl = ${JSON.stringify(sourceFolderUrl)};
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = (warning, ...rest) => {
  const message = typeof warning === "string" ? warning : warning && warning.message;
  if (typeof message === "string" && message.includes("stripTypeScriptTypes")) {
    return;
  }
  emitWarning(warning, ...rest);
};
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith(sourceFolderUrl) && url.endsWith(".ts")) {
      const source = readFileSync(new URL(url), "utf8");
      return { format: "module", source: stripTypeScriptTypes(source), shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
import(${JSON.stringify(workerUrl)}).catch((error) => {
  process.nextTick(() => {
    throw error;
  });
});
`;
}

/** One worker thread plus the shared slots used to stop or supersede its work. */
class IndexWorker {
  private readonly worker: Worker;
  private readonly signals: Int32Array;
  private readonly stderrTail: string[] = [];
  private exited = false;

  constructor(
    databasePath: string,
    onReply: (reply: WorkerReply) => void,
    onCrash: (message: string) => void,
  ) {
    const sharedSignals = new SharedArrayBuffer(SIGNAL_SLOTS * Int32Array.BYTES_PER_ELEMENT);
    this.signals = new Int32Array(sharedSignals);
    const setup: WorkerSetup = { databasePath, signals: sharedSignals };
    // stdout and stderr are captured so warnings never draw over pi's screen.
    this.worker = new Worker(indexWorkerLoaderSource(), {
      eval: true,
      workerData: setup,
      stdout: true,
      stderr: true,
      execArgv: [],
    });
    this.worker.stdout.resume();
    this.worker.stderr.on("data", (chunk: Buffer) => {
      this.stderrTail.push(chunk.toString("utf8"));
      if (this.stderrTail.length > 20) {
        this.stderrTail.shift();
      }
    });
    this.worker.on("message", onReply);
    this.worker.on("error", (error: Error) => onCrash(error.message));
    this.worker.on("exit", (code) => {
      this.exited = true;
      if (code !== 0) {
        const detail = this.stderrTail.join("").trim().split("\n").pop() ?? "";
        onCrash(`index worker exited with code ${code}${detail === "" ? "" : `: ${detail}`}`);
      }
    });
    // Never keep pi alive just for the index.
    this.worker.unref();
  }

  send(request: WorkerRequest): void {
    if (!this.exited) {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker thread, not a window.
      this.worker.postMessage(request);
    }
  }

  setLatestSearch(requestId: number): void {
    Atomics.store(this.signals, SEARCH_SLOT, requestId);
  }

  requestStop(): void {
    Atomics.store(this.signals, STOP_SLOT, 1);
  }

  /** Asks the worker to close the database and exit after its current work. */
  close(): void {
    this.requestStop();
    this.setLatestSearch(-1);
    this.send({ type: "close" });
  }
}

export type ProgressListener = (progress: SyncProgress) => void;

/**
 * Runs one index update at a time in this process. Callers that ask while an
 * update runs share its promise and progress events.
 */
export class IndexUpdater {
  private readonly location: IndexLocation;
  private running: Promise<SyncSummary> | undefined;
  private stopRequested = false;
  private worker: IndexWorker | undefined;
  private readonly listeners = new Set<ProgressListener>();
  private latest: SyncProgress | undefined;

  constructor(location: IndexLocation) {
    this.location = location;
  }

  get isRunning(): boolean {
    return this.running !== undefined;
  }

  /** Last progress of the running update, for status lines. */
  get progress(): SyncProgress | undefined {
    return this.running === undefined ? undefined : this.latest;
  }

  onProgress(listener: ProgressListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Starts an update, or joins the one already running. */
  update(): Promise<SyncSummary> {
    if (this.running !== undefined) {
      // A stopping update would end early, so queue a fresh one behind it.
      if (this.stopRequested) {
        return this.running.then(
          () => this.update(),
          () => this.update(),
        );
      }
      return this.running;
    }
    this.latest = undefined;
    this.stopRequested = false;
    // The executor runs at once, so both are set before the worker starts.
    let resolve: ((summary: SyncSummary) => void) | undefined;
    let reject: ((error: Error) => void) | undefined;
    const running = new Promise<SyncSummary>((resolveRunning, rejectRunning) => {
      resolve = resolveRunning;
      reject = rejectRunning;
    });
    // Publish the running update before the worker starts, so a worker that
    // fails at once still clears it and the next update can start fresh.
    this.running = running;
    let settled = false;
    const finish = (outcome: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      this.worker?.close();
      this.worker = undefined;
      if (this.running === running) {
        this.running = undefined;
      }
      outcome();
    };
    try {
      this.worker = new IndexWorker(
        this.location.databasePath,
        (reply) => {
          if (reply.type === "progress") {
            this.latest = { done: reply.done, total: reply.total, changed: reply.changed };
            for (const listener of this.listeners) {
              listener(this.latest);
            }
          } else if (reply.type === "synced") {
            finish(() => resolve?.(reply.summary));
          } else if (reply.type === "failed") {
            finish(() => reject?.(new Error(reply.message)));
          }
        },
        (message) => finish(() => reject?.(new Error(message))),
      );
      this.worker.send({ type: "sync", roots: this.location.sessionRoots });
    } catch (error) {
      finish(() => reject?.(error instanceof Error ? error : new Error(String(error))));
    }
    return running;
  }

  /** Stops a running update after its current transaction. Committed work stays. */
  stop(): void {
    if (this.running !== undefined) {
      this.stopRequested = true;
      this.worker?.requestStop();
    }
  }
}

export interface IndexSearchReply {
  hits: SearchHit[];
  /** True when the search stopped early, so more matches may exist. */
  truncated: boolean;
  /** Session files that had more matches than the per-session cap allowed. */
  sessionsWithMore: string[];
}

/** Which indexed item to read back in full; a hit of the all-sessions index. */
export interface IndexedItem {
  sessionFile: string;
  entryId: string;
  part: number;
}

interface PendingRead {
  resolve: (text: string | undefined) => void;
  reject: (error: Error) => void;
}

/**
 * Searches the index in a worker. Only the newest search matters: starting a
 * search makes older ones resolve to undefined and stop inside the worker.
 * Item reads are independent of searches and are all answered.
 */
export class IndexSearcher {
  private readonly location: IndexLocation;
  private worker: IndexWorker | undefined;
  private nextRequestId = 1;
  private pending:
    | {
        requestId: number;
        resolve: (reply: IndexSearchReply | undefined) => void;
        reject: (error: Error) => void;
      }
    | undefined;
  private readonly pendingReads = new Map<number, PendingRead>();
  private crashMessage: string | undefined;

  constructor(location: IndexLocation) {
    this.location = location;
  }

  /**
   * Reads the full text of an indexed item. Resolves to undefined when the
   * session file no longer holds the item as indexed, or the searcher closes.
   */
  readItem(item: IndexedItem): Promise<string | undefined> {
    if (this.crashMessage !== undefined) {
      return Promise.reject(new Error(this.crashMessage));
    }
    const worker = this.ensureWorker();
    const requestId = this.nextRequestId;
    this.nextRequestId += 1;
    return new Promise((resolve, reject) => {
      this.pendingReads.set(requestId, { resolve, reject });
      worker.send({
        type: "readItem",
        requestId,
        sessionFile: item.sessionFile,
        entryId: item.entryId,
        part: item.part,
      });
    });
  }

  /**
   * `perSessionLimit` caps the hits of each session file; undefined for no cap.
   * `now` is the time relative since: and until: values count back from.
   * `excludeSessionFile` leaves that session's hits out, so the limit fills
   * from other sessions.
   */
  search(
    queryText: string,
    roleFilter: RoleFilter,
    limit: number,
    perSessionLimit?: number,
    now: number = Date.now(),
    excludeSessionFile?: string,
  ): Promise<IndexSearchReply | undefined> {
    if (this.crashMessage !== undefined) {
      return Promise.reject(new Error(this.crashMessage));
    }
    this.pending?.resolve(undefined);
    this.pending = undefined;

    const worker = this.ensureWorker();
    const requestId = this.nextRequestId;
    this.nextRequestId += 1;
    worker.setLatestSearch(requestId);
    return new Promise((resolve, reject) => {
      this.pending = { requestId, resolve, reject };
      worker.send({
        type: "search",
        requestId,
        queryText,
        roleFilter,
        limit,
        now,
        perSessionLimit,
        excludeSessionFile,
      });
    });
  }

  close(): void {
    this.pending?.resolve(undefined);
    this.pending = undefined;
    for (const read of this.pendingReads.values()) {
      read.resolve(undefined);
    }
    this.pendingReads.clear();
    this.worker?.close();
    this.worker = undefined;
  }

  private ensureWorker(): IndexWorker {
    if (this.worker === undefined) {
      this.worker = new IndexWorker(
        this.location.databasePath,
        (reply) => this.onReply(reply),
        (message) => {
          this.crashMessage = message;
          this.worker = undefined;
          this.pending?.reject(new Error(message));
          this.pending = undefined;
          for (const read of this.pendingReads.values()) {
            read.reject(new Error(message));
          }
          this.pendingReads.clear();
        },
      );
    }
    return this.worker;
  }

  private onReply(reply: WorkerReply): void {
    if (reply.type === "item" || reply.type === "failed") {
      const read =
        reply.requestId === undefined ? undefined : this.pendingReads.get(reply.requestId);
      if (read !== undefined && reply.requestId !== undefined) {
        this.pendingReads.delete(reply.requestId);
        if (reply.type === "item") {
          read.resolve(reply.text);
        } else {
          read.reject(new Error(reply.message));
        }
        return;
      }
    }
    const pending = this.pending;
    if (pending === undefined) {
      return;
    }
    if (reply.type === "results" && reply.requestId === pending.requestId) {
      this.pending = undefined;
      pending.resolve({
        hits: reply.hits,
        truncated: reply.truncated,
        sessionsWithMore: reply.sessionsWithMore,
      });
    } else if (reply.type === "failed" && reply.requestId === pending.requestId) {
      this.pending = undefined;
      pending.reject(new Error(reply.message));
    }
  }
}
