import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, it } from "node:test";
import { buildMatchExpression, listSessionFiles, SessionIndex } from "../session-index.ts";
import { assistantEntry, header, makeTempDir, nameEntry, toJsonl, toolResultEntry, userEntry } from "./fixtures.ts";

let temp: { path: string; remove: () => void };
let sessionsRoot: string;
let databasePath: string;
const openIndexes: SessionIndex[] = [];

function openIndex(ownerId = "owner-a", now?: () => number): SessionIndex {
  const index = new SessionIndex(databasePath, now === undefined ? { ownerId } : { ownerId, now });
  openIndexes.push(index);
  return index;
}

function sessionPath(project: string, name: string): string {
  const directory = join(sessionsRoot, `--${project}--`);
  mkdirSync(directory, { recursive: true });
  return join(directory, name);
}

function searchIds(index: SessionIndex, queryText: string, roleFilter: "all" | "user" | "assistant" | "tools" = "all"): string[] {
  return index.search({ queryText, roleFilter, limit: 100 }).hits.map((hit) => `${hit.entryId}:${hit.part}`);
}

/**
 * Sets a file's modification time. The index compares it to notice writes, so
 * a test that depends on it sets it instead of waiting for the clock to move.
 */
function setModified(file: string, isoTime: string): void {
  const time = new Date(isoTime);
  utimesSync(file, time, time);
}

/** Collects the byte offset of every line the index reads from now on. */
function recordIndexedOffsets(index: SessionIndex): number[] {
  const offsets: number[] = [];
  const internals = index as unknown as { indexLine(fileId: number, offset: number, ...rest: unknown[]): boolean };
  const indexLine = internals.indexLine;
  internals.indexLine = (fileId, offset, ...rest) => {
    offsets.push(offset);
    return indexLine.call(index, fileId, offset, ...rest);
  };
  return offsets;
}

beforeEach(() => {
  temp = makeTempDir();
  sessionsRoot = join(temp.path, "sessions");
  databasePath = join(temp.path, "cache", "session-search", "index.sqlite");
  mkdirSync(sessionsRoot, { recursive: true });
});

afterEach(() => {
  for (const index of openIndexes.splice(0)) {
    index.close();
  }
  temp.remove();
});

describe("listSessionFiles", () => {
  it("finds .jsonl files at the root and one level down", () => {
    const nested = sessionPath("work", "a.jsonl");
    writeFileSync(nested, "");
    writeFileSync(join(sessionsRoot, "top.jsonl"), "");
    writeFileSync(join(sessionsRoot, "notes.txt"), "");
    mkdirSync(join(sessionsRoot, "--work--", "deeper"), { recursive: true });
    writeFileSync(join(sessionsRoot, "--work--", "deeper", "too-deep.jsonl"), "");
    assert.deepEqual(listSessionFiles([sessionsRoot]).sort(), [nested, join(sessionsRoot, "top.jsonl")].sort());
  });
});

describe("buildMatchExpression", () => {
  it("makes one prefix phrase per term and skips terms without words", () => {
    assert.equal(buildMatchExpression(["foo.bar", "-->", "baz"]), '"foo bar"* AND "baz"*');
    assert.equal(buildMatchExpression(["->"]), undefined);
  });
});

describe("SessionIndex", () => {
  it("builds the index and searches through it", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(
      file,
      toJsonl([
        header("session-alpha", "/work/alpha"),
        userEntry("u1", null, "Where is the retry logic?"),
        assistantEntry("a1", "u1", "The retry logic lives in client.ts", [{ name: "read", arguments: { path: "src/client.ts" } }]),
        toolResultEntry("r1", "a1", "read", "export function retryRequest() {}"),
      ]),
    );
    const index = openIndex();
    const summary = index.sync([sessionsRoot]);
    assert.equal(summary.files, 1);
    assert.equal(summary.updated, 1);
    assert.deepEqual(index.stats(), { files: 1, items: 4 });

    assert.deepEqual(searchIds(index, "retry logic").sort(), ["a1:0", "u1:0"]);
    // FTS finds "retry" as a prefix of "retryRequest"; the exact check keeps it.
    assert.deepEqual(searchIds(index, "retryreq"), ["r1:0"]);
    assert.deepEqual(searchIds(index, "tc:read client"), ["a1:1"]);
    assert.deepEqual(searchIds(index, "logic", "user"), ["u1:0"]);

    const hit = index.search({ queryText: "client.ts", roleFilter: "all", limit: 10 }).hits[0];
    assert.equal(hit?.sessionFile, file);
    assert.equal(hit?.sessionId, "session-alpha");
    assert.equal(hit?.cwd, "/work/alpha");
    assert.equal(hit?.onActiveBranch, true);
    assert.match(hit?.text ?? "", /client\.ts/u);
  });

  it("verifies candidates against the real text (smart case, phrases, mid-word terms)", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(
      file,
      toJsonl([
        header("s", "/work/alpha"),
        userEntry("u1", null, "session search works"),
        userEntry("u2", "u1", "search the Session list"),
      ]),
    );
    const index = openIndex();
    index.sync([sessionsRoot]);
    assert.deepEqual(searchIds(index, "Session"), ["u2:0"]);
    assert.deepEqual(searchIds(index, '"session search"'), ["u1:0"]);
    assert.deepEqual(searchIds(index, "earch").length, 0, "FTS matches word starts only");
  });

  it("indexes only appended lines on the next run and waits for unfinished lines", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/work/alpha"), userEntry("u1", null, "first message")]));
    const index = openIndex();
    index.sync([sessionsRoot]);
    assert.equal(index.stats().items, 1);

    const partial = JSON.stringify(userEntry("u2", "u1", "second message"));
    appendFileSync(file, partial.slice(0, 20));
    assert.equal(index.sync([sessionsRoot]).updated, 0);
    assert.equal(index.stats().items, 1);

    appendFileSync(file, `${partial.slice(20)}\n`);
    assert.equal(index.sync([sessionsRoot]).updated, 1);
    assert.equal(index.stats().items, 2);
    assert.deepEqual(searchIds(index, "second"), ["u2:0"]);

    assert.equal(index.sync([sessionsRoot]).updated, 0, "nothing new means no work");
    assert.equal(index.stats().items, 2, "no line is indexed twice");
  });

  it("reads only the appended line when a file grows", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "first message")]));
    setModified(file, "2026-01-01T00:00:00Z");
    const index = openIndex();
    index.sync([sessionsRoot]);
    const sizeBeforeAppend = statSync(file).size;
    const offsetsRead = recordIndexedOffsets(index);

    // A new modification time alone must not send an append down the full re-index path.
    appendFileSync(file, toJsonl([userEntry("u2", "u1", "second message")]));
    setModified(file, "2026-01-01T00:01:00Z");
    assert.equal(index.sync([sessionsRoot]).updated, 1);
    assert.deepEqual(offsetsRead, [sizeBeforeAppend], "earlier lines are not read again");
    assert.deepEqual(searchIds(index, "message").sort(), ["u1:0", "u2:0"]);
  });

  it("re-indexes a file that shrank", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "alpha one"), userEntry("u2", "u1", "alpha two")]));
    const index = openIndex();
    index.sync([sessionsRoot]);
    assert.equal(index.stats().items, 2);

    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u9", null, "beta")]));
    index.sync([sessionsRoot]);
    assert.equal(index.stats().items, 1);
    assert.deepEqual(searchIds(index, "alpha"), []);
    assert.deepEqual(searchIds(index, "beta"), ["u9:0"]);
  });

  it("re-indexes a file rewritten in place or replaced by a new file", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "original text")]));
    const index = openIndex();
    index.sync([sessionsRoot]);

    // Same path, longer content, different bytes before the old end.
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "rewritten text"), userEntry("u2", "u1", "more")]));
    index.sync([sessionsRoot]);
    assert.deepEqual(searchIds(index, "original"), []);
    assert.deepEqual(searchIds(index, "rewritten"), ["u1:0"]);
    assert.equal(index.stats().items, 2);

    // Replaced through a rename, as atomic writers do.
    const replacement = join(temp.path, "replacement.jsonl");
    writeFileSync(replacement, toJsonl([header("s", "/w"), userEntry("u5", null, "replacement text"), userEntry("u6", "u5", "x")]));
    renameSync(replacement, file);
    index.sync([sessionsRoot]);
    assert.deepEqual(searchIds(index, "rewritten"), []);
    assert.deepEqual(searchIds(index, "replacement"), ["u5:0"]);
  });

  it("re-indexes a file rewritten in place with the same size", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    // The filler puts the changed word far from the end of the file, outside the checkpoint bytes.
    const original = toJsonl([
      header("s", "/w"),
      userEntry("u1", null, "alpha message"),
      userEntry("u2", "u1", "filler ".repeat(200)),
    ]);
    const rewritten = original.replace("alpha", "bravo");
    assert.equal(rewritten.length, original.length);
    writeFileSync(file, original);
    setModified(file, "2026-01-01T00:00:00Z");
    const index = openIndex();
    index.sync([sessionsRoot]);
    assert.deepEqual(searchIds(index, "alpha"), ["u1:0"]);

    writeFileSync(file, rewritten);
    setModified(file, "2026-01-01T00:01:00Z");
    assert.equal(index.sync([sessionsRoot]).updated, 1);
    assert.deepEqual(searchIds(index, "alpha"), []);
    assert.deepEqual(searchIds(index, "bravo"), ["u1:0"]);
    assert.equal(index.stats().items, 2);
  });

  it("follows a same-size rewrite that moves the active branch", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    const original = toJsonl([
      header("s", "/w"),
      userEntry("u1", null, "topic one"),
      userEntry("u2", "u1", "topic two"),
      userEntry("u3", "u1", "topic three"),
    ]);
    // u3 now continues from u2 instead of branching off u1.
    const rewritten = original.replace('"id":"u3","parentId":"u1"', '"id":"u3","parentId":"u2"');
    assert.notEqual(rewritten, original);
    writeFileSync(file, original);
    setModified(file, "2026-01-01T00:00:00Z");
    const index = openIndex();
    const onActiveBranch = (): Record<string, boolean> => {
      const hits = index.search({ queryText: "topic", roleFilter: "all", limit: 10 }).hits;
      return Object.fromEntries(hits.map((hit) => [hit.entryId, hit.onActiveBranch]));
    };
    index.sync([sessionsRoot]);
    assert.deepEqual(onActiveBranch(), { u1: true, u2: false, u3: true });

    writeFileSync(file, rewritten);
    setModified(file, "2026-01-01T00:01:00Z");
    index.sync([sessionsRoot]);
    assert.deepEqual(onActiveBranch(), { u1: true, u2: true, u3: true });
  });

  it("drops deleted files", () => {
    const keep = sessionPath("alpha", "keep.jsonl");
    const remove = sessionPath("beta", "remove.jsonl");
    writeFileSync(keep, toJsonl([header("k", "/alpha"), userEntry("k1", null, "shared word")]));
    writeFileSync(remove, toJsonl([header("r", "/beta"), userEntry("r1", null, "shared word")]));
    const index = openIndex();
    index.sync([sessionsRoot]);
    assert.equal(searchIds(index, "shared").length, 2);

    rmSync(remove);
    assert.equal(index.sync([sessionsRoot]).removed, 1);
    assert.deepEqual(index.stats(), { files: 1, items: 1 });
    assert.deepEqual(searchIds(index, "shared"), ["k1:0"]);
  });

  it("finds a hit again when a file that could not be opened is back", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "elusive text")]));
    const index = openIndex();
    index.sync([sessionsRoot]);

    // Out of reach for one search, then back as the same file. The index is not updated in between.
    const away = join(temp.path, "away.jsonl");
    renameSync(file, away);
    assert.deepEqual(searchIds(index, "elusive"), []);
    renameSync(away, file);
    assert.deepEqual(searchIds(index, "elusive"), ["u1:0"]);
  });

  it("finds a hit again when a line that was cut off is whole again", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    const transcript = toJsonl([header("s", "/w"), userEntry("u1", null, "elusive text")]);
    writeFileSync(file, transcript);
    const index = openIndex();
    index.sync([sessionsRoot]);

    // Caught halfway through a rewrite: the indexed byte range no longer holds a whole line.
    truncateSync(file, statSync(file).size - 10);
    assert.deepEqual(searchIds(index, "elusive"), []);
    writeFileSync(file, transcript);
    assert.deepEqual(searchIds(index, "elusive"), ["u1:0"]);
  });

  it("reaches other files' hits past a file that cannot be opened", () => {
    const reachable = sessionPath("alpha", "reachable.jsonl");
    writeFileSync(reachable, toJsonl([header("r", "/w"), userEntry("r1", null, "common word")]));
    // Newer than the entry above, so these come first, and more of them than one search reads back.
    const gone = sessionPath("alpha", "gone.jsonl");
    const entries = [header("g", "/w")];
    for (let number = 0; number < 4100; number += 1) {
      entries.push(userEntry(`g${number}`, number === 0 ? null : `g${number - 1}`, "common word"));
    }
    writeFileSync(gone, toJsonl(entries));
    const index = openIndex();
    index.sync([sessionsRoot]);

    renameSync(gone, join(temp.path, "away.jsonl"));
    assert.deepEqual(searchIds(index, "common"), ["r1:0"]);
  });

  it("filters by cwd and reports session names and inactive branches", () => {
    const alpha = sessionPath("alpha", "a.jsonl");
    const beta = sessionPath("beta", "b.jsonl");
    writeFileSync(
      alpha,
      toJsonl([
        header("a", "/work/alpha"),
        userEntry("u1", null, "topic one"),
        userEntry("u2", "u1", "topic old branch"),
        userEntry("u3", "u1", "topic new branch"),
        nameEntry("n1", "u3", "Alpha work"),
      ]),
    );
    writeFileSync(beta, toJsonl([header("b", "/work/beta"), userEntry("b1", null, "topic beta")]));
    const index = openIndex();
    index.sync([sessionsRoot]);

    const alphaHits = index.search({ queryText: "cwd:alpha topic", roleFilter: "all", limit: 10 }).hits;
    assert.deepEqual(alphaHits.map((hit) => hit.entryId).sort(), ["u1", "u2", "u3"]);
    assert.ok(alphaHits.every((hit) => hit.sessionName === "Alpha work"));
    const active = new Map(alphaHits.map((hit) => [hit.entryId, hit.onActiveBranch]));
    assert.deepEqual(Object.fromEntries(active), { u1: true, u2: false, u3: true });

    assert.deepEqual(searchIds(index, "cwd:BETA topic"), [], "uppercase cwd: is case-sensitive");
    assert.deepEqual(searchIds(index, "cwd:nowhere topic"), []);
  });

  it("lets two processes share the index without indexing a file twice", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "one"), userEntry("u2", "u1", "two")]));
    const first = openIndex("process-1");
    const second = openIndex("process-2");

    first.sync([sessionsRoot]);
    assert.equal(second.sync([sessionsRoot]).updated, 0, "the second process sees the first one's offset");
    appendFileSync(file, toJsonl([userEntry("u3", "u2", "three")]));
    second.sync([sessionsRoot]);
    first.sync([sessionsRoot]);
    assert.equal(first.stats().items, 3);
    assert.deepEqual(searchIds(first, "three"), ["u3:0"]);
  });

  it("skips a file another live process has claimed, and takes over an expired claim", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "claimed text")]));
    let now = 1_000_000;
    const holder = openIndex("holder", () => now);
    const other = openIndex("other", () => now);

    // Simulate a holder that crashed mid-file: claim taken, nothing indexed.
    (holder as unknown as { claim(path: string): boolean }).claim(file);
    const busy = other.sync([sessionsRoot]);
    assert.equal(busy.busy, 1);
    assert.equal(other.stats().items, 0);

    now += 61_000;
    const resumed = other.sync([sessionsRoot]);
    assert.equal(resumed.busy, 0);
    assert.equal(other.stats().items, 1);
  });

  it("stops between transactions when asked", () => {
    for (let fileNumber = 0; fileNumber < 3; fileNumber += 1) {
      writeFileSync(sessionPath("alpha", `s${fileNumber}.jsonl`), toJsonl([header(`s${fileNumber}`, "/w"), userEntry(`u${fileNumber}`, null, "text")]));
    }
    const index = openIndex();
    let calls = 0;
    const summary = index.sync([sessionsRoot], {
      shouldStop: () => {
        calls += 1;
        return calls > 1;
      },
    });
    assert.equal(summary.stopped, true);
    assert.equal(index.stats().items, 1);
  });

  it("rebuilds from scratch when the schema version changes", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "kept")]));
    const index = openIndex();
    index.sync([sessionsRoot]);
    index.close();
    openIndexes.pop();

    const raw = new DatabaseSync(databasePath);
    raw.exec("UPDATE index_meta SET value = 'old' WHERE key = 'schema_version'");
    raw.close();

    const reopened = openIndex();
    assert.deepEqual(reopened.stats(), { files: 0, items: 0 });
    reopened.sync([sessionsRoot]);
    assert.deepEqual(searchIds(reopened, "kept"), ["u1:0"]);
  });
});
