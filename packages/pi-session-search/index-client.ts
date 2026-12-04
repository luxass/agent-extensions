/**
 * Main-thread side of the /find-all index. Starts index workers, forwards
 * requests, and turns replies into promises and progress events. Nothing here
 * touches SQLite or reads session files.
 */

import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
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

function workerScriptPath(): string {
  return fileURLToPath(new URL("./index-worker.ts", import.meta.url));
}

/** One worker thread plus the shared slots used to stop or supersede its work. */
class IndexWorker {
  private readonly worker: Worker;
  private readonly signals: Int32Array;
  private readonly stderrTail: string[] = [];
  private exited = false;

  constructor(databasePath: string, onReply: (reply: WorkerReply) => void, onCrash: (message: string) => void) {
    const sharedSignals = new SharedArrayBuffer(SIGNAL_SLOTS * Int32Array.BYTES_PER_ELEMENT);
    this.signals = new Int32Array(sharedSignals);
    const setup: WorkerSetup = {
      databasePath,
      ownerId: `${process.pid}:${randomUUID()}`,
      signals: sharedSignals,
    };
    // stdout and stderr are captured so warnings never draw over pi's screen.
    this.worker = new Worker(workerScriptPath(), { workerData: setup, stdout: true, stderr: true, execArgv: [] });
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
    const running = new Promise<SyncSummary>((resolve, reject) => {
      let settled = false;
      const finish = (outcome: () => void): void => {
        if (settled) {
          return;
        }
        settled = true;
        this.worker?.close();
        this.worker = undefined;
        this.running = undefined;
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
              finish(() => resolve(reply.summary));
            } else if (reply.type === "failed") {
              finish(() => reject(new Error(reply.message)));
            }
          },
          (message) => finish(() => reject(new Error(message))),
        );
        this.worker.send({ type: "sync", roots: this.location.sessionRoots });
      } catch (error) {
        finish(() => reject(error instanceof Error ? error : new Error(String(error))));
      }
    });
    this.running = running;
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
  truncated: boolean;
}

/**
 * Searches the index in a worker. Only the newest request matters: starting a
 * search makes older ones resolve to undefined and stop inside the worker.
 */
export class IndexSearcher {
  private readonly location: IndexLocation;
  private worker: IndexWorker | undefined;
  private nextRequestId = 1;
  private pending: { requestId: number; resolve: (reply: IndexSearchReply | undefined) => void; reject: (error: Error) => void } | undefined;
  private crashMessage: string | undefined;

  constructor(location: IndexLocation) {
    this.location = location;
  }

  search(queryText: string, roleFilter: RoleFilter, limit: number): Promise<IndexSearchReply | undefined> {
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
      worker.send({ type: "search", requestId, queryText, roleFilter, limit });
    });
  }

  close(): void {
    this.pending?.resolve(undefined);
    this.pending = undefined;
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
        },
      );
    }
    return this.worker;
  }

  private onReply(reply: WorkerReply): void {
    const pending = this.pending;
    if (pending === undefined) {
      return;
    }
    if (reply.type === "results" && reply.requestId === pending.requestId) {
      this.pending = undefined;
      pending.resolve({ hits: reply.hits, truncated: reply.truncated });
    } else if (reply.type === "failed" && reply.requestId === pending.requestId) {
      this.pending = undefined;
      pending.reject(new Error(reply.message));
    }
  }
}
