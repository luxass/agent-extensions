/**
 * Worker thread for /find-all. Opens the index, indexes session files,
 * answers searches, and reads matches back in full, so SQLite and file reads
 * never run on pi's main thread.
 *
 * The loader in index-client.ts strips the types of this file and its
 * imports, so they hold type annotations only and import no Pi packages.
 */

import { parentPort, workerData } from "node:worker_threads";

import { SessionIndex } from "./session-index.ts";
import type { WorkerReply, WorkerRequest, WorkerSetup } from "./worker-protocol.ts";
import { SEARCH_SLOT, STOP_SLOT } from "./worker-protocol.ts";

const port = parentPort;
const setup = workerData as WorkerSetup;
const signals = new Int32Array(setup.signals);
let index: SessionIndex | undefined;

function reply(message: WorkerReply): void {
  port?.postMessage(message);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function openIndex(): SessionIndex {
  if (index === undefined) {
    index = new SessionIndex(setup.databasePath);
  }
  return index;
}

function handle(request: WorkerRequest): void {
  switch (request.type) {
    case "sync": {
      try {
        const summary = openIndex().sync(request.roots, {
          shouldStop: () => Atomics.load(signals, STOP_SLOT) !== 0,
          onProgress: (progress) => reply({ type: "progress", ...progress }),
        });
        reply({ type: "synced", summary });
      } catch (error) {
        reply({ type: "failed", message: describe(error) });
      }
      return;
    }
    case "search": {
      // A newer search was requested while this one waited in the queue.
      if (Atomics.load(signals, SEARCH_SLOT) !== request.requestId) {
        return;
      }
      try {
        const result = openIndex().search({
          queryText: request.queryText,
          roleFilter: request.roleFilter,
          limit: request.limit,
          now: request.now,
          perSessionLimit: request.perSessionLimit,
          excludeSessionFile: request.excludeSessionFile,
          shouldStop: () => Atomics.load(signals, SEARCH_SLOT) !== request.requestId,
        });
        if (!result.stopped) {
          reply({
            type: "results",
            requestId: request.requestId,
            hits: result.hits,
            truncated: result.truncated,
            sessionsWithMore: result.sessionsWithMore,
          });
        }
      } catch (error) {
        reply({ type: "failed", requestId: request.requestId, message: describe(error) });
      }
      return;
    }
    case "readItem": {
      try {
        const itemText = openIndex().readItem({
          sessionFile: request.sessionFile,
          entryId: request.entryId,
          part: request.part,
        });
        reply({ type: "item", requestId: request.requestId, text: itemText });
      } catch (error) {
        reply({ type: "failed", requestId: request.requestId, message: describe(error) });
      }
      return;
    }
    case "close": {
      index?.close();
      index = undefined;
      port?.close();
      return;
    }
  }
}

port?.on("message", (request: WorkerRequest) => {
  handle(request);
});
