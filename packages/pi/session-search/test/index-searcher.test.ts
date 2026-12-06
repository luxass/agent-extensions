import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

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
  assert.ok(request !== undefined && "requestId" in request, `no ${type} request`);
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
    mock.timers.enable({ apis: ["setTimeout"] });
  });
  afterEach(() => {
    mock.timers.reset();
  });

  it("keeps one worker for pickers opened one after another", async () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, { startWorker: workers.start });
    for (const entryId of ["first", "second", "third"]) {
      const searcher = service.openSearcher();
      const reply = searcher.search("query", "all", 10);
      workers.started[0]?.reply(results(lastRequestId(workers.started[0], "search"), entryId));
      assert.deepEqual(entryIds(await reply), [entryId]);
      searcher.close();
    }
    assert.equal(workers.started.length, 1);
    assert.equal(workers.started[0]?.closed, false);
    service.close();
    assert.equal(workers.started[0]?.closed, true);
  });

  it("passes the excluded session file to the worker", () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, { startWorker: workers.start });
    const searcher = service.openSearcher();
    void searcher.search("query", "all", 200, 20, 5, "/tmp/open.jsonl");
    assert.deepEqual(workers.started[0]?.requests[0], {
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
    assert.equal(await earlierSearch, undefined, "closing settles the picker's search");
    assert.equal(worker()?.latestSearch, -1, "and stops it in the worker");

    const later = service.openSearcher();
    let laterReply: IndexSearchReply | undefined | "waiting" = "waiting";
    const laterSearch = later.search("new", "all", 10).then((reply) => {
      laterReply = reply;
      return reply;
    });
    const laterId = lastRequestId(worker(), "search");
    assert.notEqual(laterId, earlierId);

    // The worker answers the earlier search late, then the later one.
    worker()?.reply(results(earlierId, "stale"));
    await Promise.resolve();
    assert.equal(laterReply, "waiting");
    worker()?.reply(results(laterId, "fresh"));
    assert.deepEqual(entryIds(await laterSearch), ["fresh"]);
    later.close();
    service.close();
  });

  it("supersedes a search with a newer one from the same picker", async () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, { startWorker: workers.start });
    const searcher = service.openSearcher();
    const older = searcher.search("old", "all", 10);
    const newer = searcher.search("new", "all", 10);
    assert.equal(await older, undefined);
    workers.started[0]?.reply(results(lastRequestId(workers.started[0], "search"), "new"));
    assert.deepEqual(entryIds(await newer), ["new"]);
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
    assert.equal(await earlierRead, undefined);
    assert.equal(await earlier.readItem(ITEM), undefined, "a closed searcher reads nothing");

    const later = service.openSearcher();
    const laterRead = later.readItem(ITEM);
    worker()?.reply({ type: "item", requestId: earlierId, text: "old text" });
    worker()?.reply({ type: "item", requestId: lastRequestId(worker(), "readItem"), text: "new" });
    assert.equal(await laterRead, "new");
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
    mock.timers.tick(IDLE_MS * 2);
    assert.equal(workers.started[0]?.closed, false, "an open picker keeps the worker");

    first.close();
    mock.timers.tick(IDLE_MS - 1);
    const second = service.openSearcher();
    mock.timers.tick(IDLE_MS * 2);
    assert.equal(workers.started[0]?.closed, false, "opening a picker cancels the idle close");
    second.close();
    mock.timers.tick(IDLE_MS);
    assert.equal(workers.started[0]?.closed, true);

    const third = service.openSearcher();
    void third.search("query", "all", 10);
    assert.equal(workers.started.length, 2, "the next search starts a new worker");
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
    assert.equal(await read, undefined);
    mock.timers.tick(IDLE_MS);
    assert.equal(workers.started[0]?.closed, true);
  });

  it("fails the open pickers on a crash and starts a new worker for the next one", async () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, { startWorker: workers.start });
    const crashed = service.openSearcher();
    const search = crashed.search("query", "all", 10);
    const read = crashed.readItem(ITEM);
    const firstWorker = workers.started[0];
    firstWorker?.crash("index worker exited with code 1");
    await assert.rejects(search, /exited with code 1/u);
    await assert.rejects(read, /exited with code 1/u);
    await assert.rejects(crashed.search("again", "all", 10), /exited with code 1/u);
    assert.equal(workers.started.length, 1, "the crashed picker does not restart the worker");
    crashed.close();

    const next = service.openSearcher();
    const nextSearch = next.search("query", "all", 10);
    assert.equal(workers.started.length, 2);
    // The old worker's exit code arrives after its error; it must not fail the new worker.
    firstWorker?.crash("index worker exited with code 1");
    const secondWorker = workers.started[1];
    secondWorker?.reply(results(lastRequestId(secondWorker, "search"), "recovered"));
    assert.deepEqual(entryIds(await nextSearch), ["recovered"]);
    service.close();
  });

  it("settles everything and closes the worker when pi shuts down", async () => {
    const workers = fakeWorkers();
    const service = new IndexSearchService(LOCATION, { startWorker: workers.start });
    const searcher = service.openSearcher();
    const search = searcher.search("query", "all", 10);
    const read = searcher.readItem(ITEM);
    service.close();
    assert.equal(await search, undefined);
    assert.equal(await read, undefined);
    assert.equal(workers.started[0]?.closed, true);

    const next = service.openSearcher();
    void next.search("query", "all", 10);
    assert.equal(workers.started.length, 2, "a later picker starts a new worker");
    service.close();
  });
});
