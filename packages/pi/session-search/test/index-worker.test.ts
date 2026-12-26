import { appendFileSync, cpSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { beforeEach, describe, expect, it, onTestFinished } from "vitest";

import {
  type IndexLocation,
  IndexSearchService,
  type IndexSearchServiceOptions,
  IndexUpdater,
  indexWorkerLoaderSource,
  startIndexWorker,
} from "../src/index-client.ts";
import { SessionIndex, type SyncProgress } from "../src/session-index.ts";
import { SIGNAL_SLOTS, type WorkerReply } from "../src/worker-protocol.ts";
import { assistantEntry, header, makeTempDir, toJsonl, userEntry } from "./fixtures.ts";

describe("index worker", () => {
  let location: IndexLocation;
  let sessionFile: string;

  beforeEach(() => {
    const temp = makeTempDir();
    onTestFinished(temp.remove);
    const sessionsRoot = join(temp.path, "sessions");
    mkdirSync(join(sessionsRoot, "--project--"), { recursive: true });
    sessionFile = join(sessionsRoot, "--project--", "s1.jsonl");
    writeFileSync(
      sessionFile,
      toJsonl([
        header("s1", "/work/project"),
        userEntry("u1", null, "how do workers load typescript"),
        assistantEntry("a1", "u1", "Node strips the types before running the worker."),
      ]),
    );
    location = {
      databasePath: join(temp.path, "cache", "index.sqlite"),
      sessionRoots: [sessionsRoot],
    };
  });

  function indexedService(options?: IndexSearchServiceOptions) {
    const index = new SessionIndex(location.databasePath);
    try {
      index.sync(location.sessionRoots);
    } finally {
      index.close();
    }
    const service = new IndexSearchService(location, options);
    onTestFinished(() => service.close());
    return service;
  }

  function openSearcher() {
    const searcher = indexedService().openSearcher();
    onTestFinished(() => searcher.close());
    return searcher;
  }

  it("indexes off the main thread, reports progress, and shares a running update", async () => {
    const updater = new IndexUpdater(location);
    const progress: SyncProgress[] = [];
    updater.onProgress((step) => progress.push(step));
    const first = updater.update();
    const second = updater.update();
    expect(first).toBe(second);
    expect(updater.isRunning).toBe(true);
    const summary = await first;
    expect(summary.files).toBe(1);
    expect(summary.updated).toBe(1);
    expect(progress.at(-1)).toStrictEqual({ done: 1, total: 1, changed: true });
    expect(updater.isRunning).toBe(false);
  });

  it("counts a file that fails to index and still indexes the others", async () => {
    writeFileSync(
      join(location.sessionRoots[0]!, "refused.jsonl"),
      toJsonl([header("r", "/work"), userEntry("r1", null, "never indexed")]),
    );

    // Newest files run first. Fail after inserting the file row, before the good file runs.
    utimesSync(sessionFile, 0, 0);
    const index = new SessionIndex(location.databasePath);
    onTestFinished(() => index.close());
    const database = new DatabaseSync(location.databasePath);
    database.exec(
      `CREATE TRIGGER refuse_one_file BEFORE INSERT ON items WHEN NEW.entry_id = 'r1'
       BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`,
    );
    database.close();

    const summary = await new IndexUpdater(location).update();
    expect(summary.files).toBe(2);
    expect(summary.updated).toBe(1);
    expect(summary.failed).toBe(1);
    expect(index.stats()).toStrictEqual({ files: 1, items: 2 });
    expect(index.readItem({ sessionFile, entryId: "u1", part: 0 })).toBe(
      "how do workers load typescript",
    );
  });

  it("searches in a worker and sees appended messages after the next update", async () => {
    const searcher = openSearcher();
    const reply = await searcher.search("worker", "all", 10);
    expect(reply?.hits.map((hit) => hit.entryId).toSorted()).toStrictEqual(["a1", "u1"]);

    appendFileSync(sessionFile, toJsonl([userEntry("u2", "a1", "thanks, worker")]));
    await new IndexUpdater(location).update();
    const after = await searcher.search("worker", "user", 10);
    expect(after?.hits.map((hit) => hit.entryId)).toStrictEqual(["u2", "u1"]);
  });

  it("caps hits per session and excludes the open session on request", async () => {
    writeFileSync(
      join(location.sessionRoots[0]!, "other.jsonl"),
      toJsonl([header("other", "/work"), userEntry("o1", null, "other worker")]),
    );
    const searcher = openSearcher();
    const capped = await searcher.search("worker", "all", 10, 1);
    expect(capped?.hits.map((hit) => hit.entryId)).toStrictEqual(["o1", "a1"]);
    expect(capped?.sessionsWithMore).toStrictEqual([sessionFile]);
    expect(capped?.truncated).toBe(false);

    const uncapped = await searcher.search("worker", "all", 10);
    expect(uncapped?.hits.map((hit) => hit.entryId)).toStrictEqual(["o1", "a1", "u1"]);
    expect(uncapped?.sessionsWithMore).toStrictEqual([]);

    const limited = await searcher.search("worker", "all", 1);
    expect(limited?.hits.map((hit) => hit.entryId)).toStrictEqual(["o1"]);
    expect(limited?.truncated).toBe(true);

    const excluded = await searcher.search("worker", "all", 10, 1, Date.now(), sessionFile);
    expect(excluded?.hits.map((hit) => hit.entryId)).toStrictEqual(["o1"]);
    expect(excluded?.sessionsWithMore).toStrictEqual([]);
  });

  it("sends the time of the search to the worker for relative time filters", async () => {
    const searcher = openSearcher();
    // The fixture messages are from the first minutes of 2026.
    const soonAfter = Date.parse("2026-01-01T06:00:00.000Z");
    const muchLater = Date.parse("2026-03-01T00:00:00.000Z");
    const recent = await searcher.search("types since:1d", "all", 10, undefined, soonAfter);
    expect(recent?.hits.map((hit) => hit.entryId).toSorted()).toStrictEqual(["a1", "u1"]);
    const stale = await searcher.search("types since:1d", "all", 10, undefined, muchLater);
    expect(stale?.hits).toStrictEqual([]);
  });

  it("keeps one worker thread for pickers opened one after another", async () => {
    let started = 0;
    const service = indexedService({
      startWorker: (...args) => {
        started += 1;
        return startIndexWorker(...args);
      },
    });
    const searches = [
      ["typescript", "u1"],
      ["Node", "a1"],
      ["load", "u1"],
    ] as const;
    for (const [query, expectedId] of searches) {
      const searcher = service.openSearcher();
      const reply = await searcher.search(query, "all", 10);
      expect(
        reply?.hits.map((hit) => hit.entryId),
        query,
      ).toStrictEqual([expectedId]);
      searcher.close();
    }
    expect(started).toBe(1);
  });

  it("resolves a superseded search to undefined", async () => {
    const searcher = openSearcher();
    const older = searcher.search("worker", "all", 10);
    const newer = searcher.search("typescript", "all", 10);
    expect(await older).toBeUndefined();
    expect((await newer)?.hits.map((hit) => hit.entryId)).toStrictEqual(["u1"]);
  });

  it("returns the whole text of a long match and refuses a rewritten file", async () => {
    const longText = `${"a".repeat(8000)} needle ${"b".repeat(8000)}`;
    const transcript = toJsonl([header("long", "/work"), userEntry("u1", null, longText)]);
    writeFileSync(sessionFile, transcript);
    const searcher = openSearcher();
    const reply = await searcher.search("needle", "all", 10);
    const hit = reply?.hits[0];
    if (hit === undefined) expect.fail("Missing hit");
    expect(hit.text).toContain("needle");
    expect(hit.text.length, "the hit only carries a window").toBeLessThan(longText.length);
    const item = { sessionFile, entryId: hit.entryId, part: hit.part };
    expect(await searcher.readItem(item)).toBe(longText);
    expect(
      await searcher.readItem({ ...item, entryId: "missing" }),
      "an item the index does not know",
    ).toBeUndefined();

    // The old byte range still contains a complete, parseable item with the same id.
    writeFileSync(sessionFile, transcript.replace("needle", "edited"));
    utimesSync(sessionFile, 0, 0);
    expect(await searcher.readItem(item)).toBeUndefined();
  });
});

describe("index worker loader", () => {
  const packageSource = fileURLToPath(new URL("../src/", import.meta.url));

  it.each(["direct", "symlink"])("starts the installed worker (%s)", async (via) => {
    const temp = makeTempDir();
    try {
      // Node refuses to strip types under node_modules, so this only passes
      // when the loader strips them itself.
      const installedSource = join(
        temp.path,
        "node_modules",
        "@luxass",
        "pi-session-search",
        "src",
      );
      cpSync(packageSource, installedSource, { recursive: true });
      const content = new URL(import.meta.resolve("@luxass/message-browser/content"));
      const browser = join(temp.path, "node_modules", "@luxass", "message-browser");
      cpSync(new URL("../package.json", content), join(browser, "package.json"));
      cpSync(content, join(browser, "src", "content.ts"));

      let source = installedSource;
      if (via === "symlink") {
        source = join(temp.path, "linked-src");
        symlinkSync(installedSource, source, "junction");
      }
      const signals = new SharedArrayBuffer(SIGNAL_SLOTS * Int32Array.BYTES_PER_ELEMENT);
      const worker = new Worker(indexWorkerLoaderSource(pathToFileURL(`${source}/`)), {
        eval: true,
        execArgv: [],
        workerData: {
          databasePath: join(temp.path, "index.sqlite"),
          signals,
        },
        stderr: true,
      });
      const stderr: string[] = [];
      worker.stderr.on("data", (chunk: Buffer) => stderr.push(chunk.toString("utf8")));
      const reply = await new Promise<WorkerReply>((resolve, reject) => {
        worker.on("message", (message: WorkerReply) => {
          if (message.type !== "progress") {
            resolve(message);
          }
        });
        worker.on("error", reject);
        worker.on("exit", (code) =>
          reject(new Error(`Loader test worker exited with code ${code}`)),
        );
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker thread, not a window.
        worker.postMessage({ type: "sync", roots: [] });
      });
      await worker.terminate();
      expect(reply.type).toBe("synced");
      expect(stderr.join("")).toBe("");
    } finally {
      temp.remove();
    }
  });
});
