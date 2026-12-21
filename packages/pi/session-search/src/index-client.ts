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
 * to this package's source folder and the shared message content module,
 * that strips the types itself, then imports
 * index-worker.ts. The type stripping API is experimental in Node 24 and warns
 * once; that warning is dropped because the worker's stderr is captured.
 *
 * `sourceFolder` is the folder that holds index-worker.ts. Tests pass a copy
 * placed under node_modules.
 */
export function indexWorkerLoaderSource(
  sourceFolder: URL = new URL("./", import.meta.url),
): string {
  const workerUrl = new URL("./index-worker.ts", sourceFolder).href;
  return `"use strict";
const { readFileSync, realpathSync } = require("node:fs");
const { createRequire, registerHooks, stripTypeScriptTypes } = require("node:module");
const { pathToFileURL } = require("node:url");
// Node resolves symlinks before calling the load hook. Use the same path for both URLs.
const entry = pathToFileURL(realpathSync(new URL(${JSON.stringify(workerUrl)})));
const sourceFolderUrl = new URL("./", entry).href;
const contentUrl = pathToFileURL(realpathSync(createRequire(entry).resolve("@luxass/message-browser/content"))).href;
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
    if ((url.startsWith(sourceFolderUrl) || url === contentUrl) && url.endsWith(".ts")) {
      const source = readFileSync(new URL(url), "utf8");
      return { format: "module", source: stripTypeScriptTypes(source), shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
import(entry.href).catch((error) => {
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

/** The parts of an index worker a searcher uses. Tests pass a fake. */
export interface IndexWorkerHandle {
  send(request: WorkerRequest): void;
  /** Tells the worker which search is the newest; older ones stop early. */
  setLatestSearch(requestId: number): void;
  /** Asks the worker to close the database and exit after its current work. */
  close(): void;
}

/**
 * Starts an index worker on `databasePath`. `onReply` receives its replies;
 * `onCrash` is called when it fails or exits unasked.
 */
export type StartIndexWorker = (
  databasePath: string,
  onReply: (reply: WorkerReply) => void,
  onCrash: (message: string) => void,
) => IndexWorkerHandle;

/** Starts a real worker thread. */
export const startIndexWorker: StartIndexWorker = (databasePath, onReply, onCrash) =>
  new IndexWorker(databasePath, onReply, onCrash);

/** How long the shared worker stays open after the last picker closes. */
export const SEARCH_WORKER_IDLE_MS = 5 * 60_000;

export interface IndexSearchServiceOptions {
  /** Idle time before the worker closes. Defaults to SEARCH_WORKER_IDLE_MS. */
  idleCloseMs?: number;
  /** Defaults to startIndexWorker. */
  startWorker?: StartIndexWorker;
}

interface PendingSearch {
  requestId: number;
  owner: IndexSearcher;
  resolve: (reply: IndexSearchReply | undefined) => void;
  reject: (error: Error) => void;
}

interface PendingRead {
  owner: IndexSearcher;
  resolve: (text: string | undefined) => void;
  reject: (error: Error) => void;
}

/**
 * The index worker that every picker of this process searches through.
 * Starting a worker strips the types of its modules and opens SQLite, so
 * opening /find-all again reuses the running one. The worker starts on first
 * use, closes when no searcher has been open for `idleCloseMs`, and starts
 * again after a crash, for the next searcher opened.
 *
 * Request ids are unique across searchers, so a reply settles only the
 * request that asked for it, never a request of a later picker.
 */
export class IndexSearchService {
  private readonly location: IndexLocation;
  private readonly idleCloseMs: number;
  private readonly startWorker: StartIndexWorker;
  private worker: IndexWorkerHandle | undefined;
  private nextRequestId = 1;
  /** The newest search of any searcher; the worker runs one search at a time. */
  private pendingSearch: PendingSearch | undefined;
  private readonly pendingReads = new Map<number, PendingRead>();
  private readonly openSearchers = new Set<IndexSearcher>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(location: IndexLocation, options: IndexSearchServiceOptions = {}) {
    this.location = location;
    this.idleCloseMs = options.idleCloseMs ?? SEARCH_WORKER_IDLE_MS;
    this.startWorker = options.startWorker ?? startIndexWorker;
  }

  /** A searcher for one picker. Close it when the picker no longer needs the index. */
  openSearcher(): IndexSearcher {
    const searcher = new IndexSearcher(this);
    this.openSearchers.add(searcher);
    this.cancelIdleClose();
    return searcher;
  }

  /**
   * Closes the worker and settles every waiting search and read with
   * undefined, as when pi shuts down. A later request starts a new worker.
   */
  close(): void {
    this.cancelIdleClose();
    this.pendingSearch?.resolve(undefined);
    this.pendingSearch = undefined;
    for (const read of this.pendingReads.values()) {
      read.resolve(undefined);
    }
    this.pendingReads.clear();
    this.worker?.close();
    this.worker = undefined;
  }

  /** IndexSearcher.search() of an open searcher. */
  search(owner: IndexSearcher, request: SearchArguments): Promise<IndexSearchReply | undefined> {
    this.pendingSearch?.resolve(undefined);
    this.pendingSearch = undefined;

    const worker = this.ensureWorker();
    const requestId = this.nextRequestId;
    this.nextRequestId += 1;
    worker.setLatestSearch(requestId);
    return new Promise((resolve, reject) => {
      this.pendingSearch = { requestId, owner, resolve, reject };
      worker.send({ type: "search", requestId, ...request });
    });
  }

  /** IndexSearcher.readItem() of an open searcher. */
  readItem(owner: IndexSearcher, item: IndexedItem): Promise<string | undefined> {
    const worker = this.ensureWorker();
    const requestId = this.nextRequestId;
    this.nextRequestId += 1;
    return new Promise((resolve, reject) => {
      this.pendingReads.set(requestId, { owner, resolve, reject });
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
   * IndexSearcher.close(): settles the searcher's waiting search and reads
   * with undefined and stops its search in the worker. The worker closes
   * after the idle time once no searcher is open.
   */
  release(owner: IndexSearcher): void {
    if (this.pendingSearch?.owner === owner) {
      this.pendingSearch.resolve(undefined);
      this.pendingSearch = undefined;
      this.worker?.setLatestSearch(-1);
    }
    for (const [requestId, read] of this.pendingReads) {
      if (read.owner === owner) {
        this.pendingReads.delete(requestId);
        read.resolve(undefined);
      }
    }
    this.openSearchers.delete(owner);
    this.scheduleIdleClose();
  }

  private ensureWorker(): IndexWorkerHandle {
    this.cancelIdleClose();
    if (this.worker === undefined) {
      const worker = this.startWorker(
        this.location.databasePath,
        (reply) => this.onReply(reply),
        (message) => this.onCrash(worker, message),
      );
      this.worker = worker;
    }
    return this.worker;
  }

  /**
   * Fails every waiting request and every open searcher, so the pickers show
   * the error. The next searcher opened starts a new worker.
   */
  private onCrash(worker: IndexWorkerHandle, message: string): void {
    // A worker can report twice, as an error and then its exit code.
    if (worker !== this.worker) {
      return;
    }
    this.worker = undefined;
    this.pendingSearch?.reject(new Error(message));
    this.pendingSearch = undefined;
    for (const read of this.pendingReads.values()) {
      read.reject(new Error(message));
    }
    this.pendingReads.clear();
    for (const searcher of this.openSearchers) {
      searcher.crashed(message);
    }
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
        this.scheduleIdleClose();
        return;
      }
    }
    const pending = this.pendingSearch;
    if (pending === undefined) {
      return;
    }
    if (reply.type === "results" && reply.requestId === pending.requestId) {
      this.pendingSearch = undefined;
      pending.resolve({
        hits: reply.hits,
        truncated: reply.truncated,
        sessionsWithMore: reply.sessionsWithMore,
      });
    } else if (reply.type === "failed" && reply.requestId === pending.requestId) {
      this.pendingSearch = undefined;
      pending.reject(new Error(reply.message));
    }
    this.scheduleIdleClose();
  }

  /** Closes the worker after the idle time when no searcher is open and nothing waits. */
  private scheduleIdleClose(): void {
    if (
      this.worker === undefined ||
      this.idleTimer !== undefined ||
      this.openSearchers.size > 0 ||
      this.pendingSearch !== undefined ||
      this.pendingReads.size > 0
    ) {
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      this.worker?.close();
      this.worker = undefined;
    }, this.idleCloseMs);
    // Never keep pi alive just for the index.
    this.idleTimer.unref?.();
  }

  private cancelIdleClose(): void {
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }
}

/** The fields of a search request that a searcher passes to the worker. */
type SearchArguments = Omit<Extract<WorkerRequest, { type: "search" }>, "type" | "requestId">;

/**
 * One picker's access to the index, through the worker of an
 * IndexSearchService. Only the newest search matters: starting a search
 * makes older ones resolve to undefined and stop inside the worker. Item
 * reads are independent of searches and are all answered. Closing it settles
 * its waiting search and reads with undefined.
 */
export class IndexSearcher {
  private readonly service: IndexSearchService;
  private crashMessage: string | undefined;
  private closed = false;

  constructor(service: IndexSearchService) {
    this.service = service;
  }

  /**
   * Reads the full text of an indexed item. Resolves to undefined when the
   * session file no longer holds the item as indexed, or the searcher closes.
   */
  readItem(item: IndexedItem): Promise<string | undefined> {
    if (this.crashMessage !== undefined) {
      return Promise.reject(new Error(this.crashMessage));
    }
    if (this.closed) {
      return Promise.resolve(undefined);
    }
    return this.service.readItem(this, item);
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
    if (this.closed) {
      return Promise.resolve(undefined);
    }
    return this.service.search(this, {
      queryText,
      roleFilter,
      limit,
      now,
      perSessionLimit,
      excludeSessionFile,
    });
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.service.release(this);
  }

  /**
   * Called by the service when its worker crashed. Later searches and reads
   * fail with `message`; the next searcher opened gets a new worker.
   */
  crashed(message: string): void {
    this.crashMessage = message;
  }
}
