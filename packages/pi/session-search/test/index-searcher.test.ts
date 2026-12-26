import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type IndexSearchReply,
  IndexSearchService,
  type StartIndexWorker,
} from "../src/index-client.ts";
import type { WorkerReply, WorkerRequest } from "../src/worker-protocol.ts";

const LOCATION = { databasePath: "/tmp/index.sqlite", sessionRoots: ["/tmp/sessions"] };
const IDLE_MS = 1000;

interface FakeWorker {
  requests: WorkerRequest[];
  latestSearch: number;
  closed: boolean;
  reply: (reply: WorkerReply) => void;
  crash: (message: string) => void;
}

/** A worker factory that counts the workers it starts and lets the test answer for them. */
function fakeWorkers(): { start: StartIndexWorker; started: FakeWorker[] } {
  const started: FakeWorker[] = [];
  const start: StartIndexWorker = (_databasePath, onReply, onCrash) => {
    const worker: FakeWorker = {
      requests: [],
      latestSearch: 0,
      closed: false,
      reply: onReply,
      crash: onCrash,
    };
    started.push(worker);
    return {
      send: (request) => worker.requests.push(request),
      setLatestSearch: (requestId) => {
        worker.latestSearch = requestId;
      },
      close: () => {
        worker.closed = true;
      },
    };
  };
  return { start, started };
}

/** The request id of the last request of `type` sent to `worker`. */
function lastRequestId(worker: FakeWorker | undefined, type: "search" | "readItem"): number {
  const request = worker?.requests.findLast((each) => each.type === type);
  if (!(request !== undefined && "requestId" in request)) expect.fail(`no ${type} request`);
  return request.requestId;
}

function results(requestId: number, entryId: string): WorkerReply {
  return {
    type: "results",
    requestId,
    hits: [
      {
        sessionFile: "/tmp/other.jsonl",
        sessionId: "other",
        cwd: "/work",
        entryId,
        part: 0,
        kind: "user",
        timestamp: 1,
        onActiveBranch: true,
        text: entryId,
        clippedStart: false,
        clippedEnd: false,
        fuzzy: false,
      },
    ],
    truncated: false,
    sessionsWithMore: [],
  };
}

const entryIds = (reply: IndexSearchReply | undefined): string[] | undefined =>
  reply?.hits.map((hit) => hit.entryId);

const ITEM = { sessionFile: "/tmp/other.jsonl", entryId: "e1", part: 0 };

describe("IndexSearchService", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps one worker for pickers opened one after another", async () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, { startWorker: workers.start });
    for (const entryId of ["first", "second", "third"]) {
      const searcher = service.openSearcher();
      const reply = searcher.search("query", "all", 10);
      workers.started[0]?.reply(results(lastRequestId(workers.started[0], "search"), entryId));
      expect(entryIds(await reply)).toStrictEqual([entryId]);
      searcher.close();
    }
    expect(workers.started).toHaveLength(1);
    expect(workers.started[0]?.closed).toBe(false);
    service.close();
    expect(workers.started[0]?.closed).toBe(true);
  });

  it("passes the excluded session file to the worker", () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, { startWorker: workers.start });
    const searcher = service.openSearcher();
    void searcher.search("query", "all", 200, 20, 5, "/tmp/open.jsonl");
    expect(workers.started[0]?.requests[0]).toStrictEqual({
      type: "search",
      requestId: 1,
      queryText: "query",
      roleFilter: "all",
      limit: 200,
      now: 5,
      perSessionLimit: 20,
      excludeSessionFile: "/tmp/open.jsonl",
    });
    service.close();
  });

  it("never gives a later picker the reply to an earlier picker's search", async () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, { startWorker: workers.start });
    const worker = (): FakeWorker | undefined => workers.started[0];

    const earlier = service.openSearcher();
    const earlierSearch = earlier.search("old", "all", 10);
    const earlierId = lastRequestId(worker(), "search");
    earlier.close();
    expect(await earlierSearch, "closing settles the picker's search").toBeUndefined();
    expect(worker()?.latestSearch, "and stops it in the worker").toBe(-1);

    const later = service.openSearcher();
    let laterReply: IndexSearchReply | undefined | "waiting" = "waiting";
    const laterSearch = later.search("new", "all", 10).then((reply) => {
      laterReply = reply;
      return reply;
    });
    const laterId = lastRequestId(worker(), "search");
    expect(laterId).not.toBe(earlierId);

    // The worker answers the earlier search late, then the later one.
    worker()?.reply(results(earlierId, "stale"));
    await Promise.resolve();
    expect(laterReply).toBe("waiting");
    worker()?.reply(results(laterId, "fresh"));
    expect(entryIds(await laterSearch)).toStrictEqual(["fresh"]);
    later.close();
    service.close();
  });

  it("supersedes a search with a newer one from the same picker", async () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, { startWorker: workers.start });
    const searcher = service.openSearcher();
    const older = searcher.search("old", "all", 10);
    const newer = searcher.search("new", "all", 10);
    expect(await older).toBeUndefined();
    workers.started[0]?.reply(results(lastRequestId(workers.started[0], "search"), "new"));
    expect(entryIds(await newer)).toStrictEqual(["new"]);
    service.close();
  });

  it("settles a closed picker's reads and answers the next picker's own reads", async () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, { startWorker: workers.start });
    const worker = (): FakeWorker | undefined => workers.started[0];

    const earlier = service.openSearcher();
    const earlierRead = earlier.readItem(ITEM);
    const earlierId = lastRequestId(worker(), "readItem");
    earlier.close();
    expect(await earlierRead).toBeUndefined();
    expect(await earlier.readItem(ITEM), "a closed searcher reads nothing").toBeUndefined();

    const later = service.openSearcher();
    const laterRead = later.readItem(ITEM);
    worker()?.reply({ type: "item", requestId: earlierId, text: "old text" });
    worker()?.reply({ type: "item", requestId: lastRequestId(worker(), "readItem"), text: "new" });
    expect(await laterRead).toBe("new");
    later.close();
    service.close();
  });

  it("closes the worker once no picker was open for the idle time", async () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, {
      startWorker: workers.start,
      idleCloseMs: IDLE_MS,
    });
    const first = service.openSearcher();
    const search = first.search("query", "all", 10);
    workers.started[0]?.reply(results(lastRequestId(workers.started[0], "search"), "a"));
    await search;
    vi.advanceTimersByTime(IDLE_MS * 2);
    expect(workers.started[0]?.closed, "an open picker keeps the worker").toBe(false);

    first.close();
    vi.advanceTimersByTime(IDLE_MS - 1);
    const second = service.openSearcher();
    vi.advanceTimersByTime(IDLE_MS * 2);
    expect(workers.started[0]?.closed, "opening a picker cancels the idle close").toBe(false);
    second.close();
    vi.advanceTimersByTime(IDLE_MS);
    expect(workers.started[0]?.closed).toBe(true);

    const third = service.openSearcher();
    void third.search("query", "all", 10);
    expect(workers.started, "the next search starts a new worker").toHaveLength(2);
    service.close();
  });

  it("closes the worker after the last picker closes with requests still waiting", async () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, {
      startWorker: workers.start,
      idleCloseMs: IDLE_MS,
    });
    const searcher = service.openSearcher();
    void searcher.search("query", "all", 10);
    searcher.close();
    const reader = service.openSearcher();
    const read = reader.readItem(ITEM);
    reader.close();
    expect(await read).toBeUndefined();
    vi.advanceTimersByTime(IDLE_MS);
    expect(workers.started[0]?.closed).toBe(true);
  });

  it("fails the open pickers on a crash and starts a new worker for the next one", async () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, { startWorker: workers.start });
    const crashed = service.openSearcher();
    const search = crashed.search("query", "all", 10);
    const read = crashed.readItem(ITEM);
    const firstWorker = workers.started[0];
    firstWorker?.crash("index worker exited with code 1");
    await expect(search).rejects.toThrow(/exited with code 1/u);
    await expect(read).rejects.toThrow(/exited with code 1/u);
    await expect(crashed.search("again", "all", 10)).rejects.toThrow(/exited with code 1/u);
    expect(workers.started, "the crashed picker does not restart the worker").toHaveLength(1);
    crashed.close();

    const next = service.openSearcher();
    const nextSearch = next.search("query", "all", 10);
    expect(workers.started).toHaveLength(2);
    // The old worker's exit code arrives after its error; it must not fail the new worker.
    firstWorker?.crash("index worker exited with code 1");
    const secondWorker = workers.started[1];
    secondWorker?.reply(results(lastRequestId(secondWorker, "search"), "recovered"));
    expect(entryIds(await nextSearch)).toStrictEqual(["recovered"]);
    service.close();
  });

  it("settles everything and closes the worker when pi shuts down", async () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, { startWorker: workers.start });
    const searcher = service.openSearcher();
    const search = searcher.search("query", "all", 10);
    const read = searcher.readItem(ITEM);
    service.close();
    expect(await search).toBeUndefined();
    expect(await read).toBeUndefined();
    expect(workers.started[0]?.closed).toBe(true);

    const next = service.openSearcher();
    void next.search("query", "all", 10);
    expect(workers.started, "a later picker starts a new worker").toHaveLength(2);
    service.close();
  });
});
