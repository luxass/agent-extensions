import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import {
  IndexSearchService,
  IndexUpdater,
  indexWorkerLoaderSource,
  startIndexWorker,
} from "../src/index-client.ts";
import { SessionIndex, type SyncProgress } from "../src/session-index.ts";
import { SIGNAL_SLOTS, type WorkerReply } from "../src/worker-protocol.ts";
import { assistantEntry, header, makeTempDir, toJsonl, userEntry } from "./fixtures.ts";

describe("index worker", () => {
  let temp: { path: string; remove: () => void };
  let location: { databasePath: string; sessionRoots: string[] };
  let sessionFile: string;

  before(() => {
    temp = makeTempDir();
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

  after(() => {
    temp.remove();
  });

  it("indexes off the main thread, reports progress, and shares a running update", async () => {
    const updater = new IndexUpdater(location);
    const progress: SyncProgress[] = [];
    updater.onProgress((step) => progress.push(step));
    const first = updater.update();
    const second = updater.update();
    assert.equal(first, second);
    assert.equal(updater.isRunning, true);
    const summary = await first;
    assert.equal(summary.files, 1);
    assert.equal(summary.updated, 1);
    assert.deepEqual(progress.at(-1), { done: 1, total: 1, changed: true });
    assert.equal(updater.isRunning, false);
  });

  it("counts a file that fails to index and still indexes the others", async () => {
    const sessionsRoot = join(temp.path, "refusing", "sessions");
    mkdirSync(sessionsRoot, { recursive: true });
    const refusing = {
      databasePath: join(temp.path, "refusing", "index.sqlite"),
      sessionRoots: [sessionsRoot],
    };
    writeFileSync(
      join(sessionsRoot, "refused.jsonl"),
      toJsonl([header("r", "/work"), userEntry("r1", null, "never indexed")]),
    );
    writeFileSync(
      join(sessionsRoot, "accepted.jsonl"),
      toJsonl([header("a", "/work"), userEntry("a1", null, "indexed")]),
    );

    // Opening the index creates its tables. Then SQLite is told to refuse one of the files.
    new SessionIndex(refusing.databasePath).close();
    const database = new DatabaseSync(refusing.databasePath);
    database.exec(
      `CREATE TRIGGER refuse_one_file BEFORE INSERT ON session_files WHEN NEW.path LIKE '%refused.jsonl'
       BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`,
    );
    database.close();

    const summary = await new IndexUpdater(refusing).update();
    assert.equal(summary.files, 2);
    assert.equal(summary.updated, 1);
    assert.equal(summary.failed, 1);
  });

  it("searches in a worker and sees appended messages after the next update", async () => {
    const service = new IndexSearchService(location);
    const searcher = service.openSearcher();
    try {
      const reply = await searcher.search("worker", "all", 10);
      assert.deepEqual(reply?.hits.map((hit) => hit.entryId).toSorted(), ["a1", "u1"]);

      appendFileSync(sessionFile, toJsonl([userEntry("u2", "a1", "thanks, worker")]));
      await new IndexUpdater(location).update();
      const after = await searcher.search("thanks", "user", 10);
      assert.deepEqual(
        after?.hits.map((hit) => hit.entryId),
        ["u2"],
      );
    } finally {
      searcher.close();
      service.close();
    }
  });

  it("carries the per-session cap to the worker and the capped sessions back", async () => {
    const service = new IndexSearchService(location);
    const searcher = service.openSearcher();
    try {
      const capped = await searcher.search("worker", "all", 10, 1);
      assert.equal(capped?.hits.length, 1);
      assert.deepEqual(capped?.sessionsWithMore, [sessionFile]);
      assert.equal(capped?.truncated, false);

      const uncapped = await searcher.search("worker", "all", 10);
      assert.ok((uncapped?.hits.length ?? 0) > 1);
      assert.deepEqual(uncapped?.sessionsWithMore, []);
    } finally {
      searcher.close();
      service.close();
    }
  });

  it("sends the time of the search to the worker for relative time filters", async () => {
    const service = new IndexSearchService(location);
    const searcher = service.openSearcher();
    // The fixture messages are from the first minutes of 2026.
    const soonAfter = Date.parse("2026-01-01T06:00:00.000Z");
    const muchLater = Date.parse("2026-03-01T00:00:00.000Z");
    try {
      const recent = await searcher.search("types since:1d", "all", 10, undefined, soonAfter);
      assert.deepEqual(recent?.hits.map((hit) => hit.entryId).toSorted(), ["a1", "u1"]);
      const stale = await searcher.search("types since:1d", "all", 10, undefined, muchLater);
      assert.deepEqual(stale?.hits, []);
    } finally {
      searcher.close();
      service.close();
    }
  });

  it("carries the excluded session file to the worker", async () => {
    const service = new IndexSearchService(location);
    const searcher = service.openSearcher();
    try {
      const all = await searcher.search("worker", "all", 10);
      assert.ok((all?.hits.length ?? 0) > 0);
      const excluded = await searcher.search(
        "worker",
        "all",
        10,
        undefined,
        Date.now(),
        sessionFile,
      );
      assert.deepEqual(excluded?.hits, []);
    } finally {
      searcher.close();
      service.close();
    }
  });

  it("keeps one worker thread for pickers opened one after another", async () => {
    let started = 0;
    const service = new IndexSearchService(location, {
      startWorker: (...args) => {
        started += 1;
        return startIndexWorker(...args);
      },
    });
    try {
      for (let open = 0; open < 3; open += 1) {
        const searcher = service.openSearcher();
        const reply = await searcher.search("typescript", "all", 10);
        assert.deepEqual(
          reply?.hits.map((hit) => hit.entryId),
          ["u1"],
        );
        searcher.close();
      }
      assert.equal(started, 1);
    } finally {
      service.close();
    }
  });

  it("resolves a superseded search to undefined", async () => {
    const service = new IndexSearchService(location);
    const searcher = service.openSearcher();
    try {
      const older = searcher.search("worker", "all", 10);
      const newer = searcher.search("typescript", "all", 10);
      assert.equal(await older, undefined);
      assert.deepEqual(
        (await newer)?.hits.map((hit) => hit.entryId),
        ["u1"],
      );
    } finally {
      searcher.close();
      service.close();
    }
  });
});

describe("index worker reads one item in full", () => {
  it("returns the whole text of a long match and refuses a rewritten file", async () => {
    const temp = makeTempDir();
    const service = new IndexSearchService({
      databasePath: join(temp.path, "index.sqlite"),
      sessionRoots: [join(temp.path, "sessions")],
    });
    const searcher = service.openSearcher();
    try {
      const sessionsRoot = join(temp.path, "sessions");
      mkdirSync(sessionsRoot, { recursive: true });
      const file = join(sessionsRoot, "long.jsonl");
      const longText = `${"a".repeat(8000)} needle ${"b".repeat(8000)}`;
      writeFileSync(file, toJsonl([header("long", "/work"), userEntry("u1", null, longText)]));
      await new IndexUpdater({
        databasePath: join(temp.path, "index.sqlite"),
        sessionRoots: [sessionsRoot],
      }).update();

      const reply = await searcher.search("needle", "all", 10);
      const hit = reply?.hits[0];
      assert.ok(hit !== undefined);
      assert.ok(hit.text.length < longText.length, "the hit only carries a window");
      const item = { sessionFile: file, entryId: hit.entryId, part: hit.part };
      assert.equal(await searcher.readItem(item), longText);
      assert.equal(
        await searcher.readItem({ ...item, entryId: "missing" }),
        undefined,
        "an item the index does not know",
      );

      writeFileSync(
        file,
        toJsonl([header("long", "/work"), userEntry("u1", null, "rewritten needle")]),
      );
      assert.equal(await searcher.readItem(item), undefined);
    } finally {
      searcher.close();
      service.close();
      temp.remove();
    }
  });
});

describe("index worker loader", () => {
  const packageSource = fileURLToPath(new URL("../src/", import.meta.url));

  it("starts the worker from a copy installed under node_modules", () =>
    checkInstalledWorker("direct"));

  it("starts the worker through a symlink to the installed source folder", () =>
    checkInstalledWorker("symlink"));

  async function checkInstalledWorker(via: "direct" | "symlink") {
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
      assert.equal(reply.type, "synced");
      await worker.terminate();
      assert.equal(stderr.join(""), "");
    } finally {
      temp.remove();
    }
  }
});
