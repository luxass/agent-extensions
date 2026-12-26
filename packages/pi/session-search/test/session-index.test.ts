import fs from "node:fs";
import {
  appendFileSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildMatchExpression, listSessionFiles, SessionIndex } from "../src/session-index.ts";
import {
  assistantEntry,
  atTime,
  header,
  makeTempDir,
  nameEntry,
  toJsonl,
  toolResultEntry,
  userEntry,
} from "./fixtures.ts";

/** The time searches count relative since: and until: back from, unless a test passes its own. */
const SEARCH_NOW = Date.parse("2026-01-01T00:10:00.000Z");

let temp: { path: string; remove: () => void };
let sessionsRoot: string;
let databasePath: string;
const openIndexes: SessionIndex[] = [];

function openIndex(): SessionIndex {
  const index = new SessionIndex(databasePath);
  openIndexes.push(index);
  return index;
}

function sessionPath(project: string, name: string): string {
  const directory = join(sessionsRoot, `--${project}--`);
  mkdirSync(directory, { recursive: true });
  return join(directory, name);
}

function searchIds(
  index: SessionIndex,
  queryText: string,
  roleFilter: "all" | "user" | "assistant" | "tools" = "all",
): string[] {
  return index
    .search({ queryText, roleFilter, limit: 100, now: SEARCH_NOW })
    .hits.map((hit) => `${hit.entryId}:${hit.part}`);
}

/**
 * Sets a file's modification time. The index compares it to notice writes, so
 * a test that depends on it sets it instead of waiting for the clock to move.
 */
function setModified(file: string, isoTime: string): void {
  const time = new Date(isoTime);
  utimesSync(file, time, time);
}

/**
 * Records the text of every read from a file while `run` runs. Named imports
 * of node:fs follow the module object after syncBuiltinESMExports().
 */
function recordFileReads<T>(
  run: () => T,
  afterFirstRead?: () => void,
): { result: T; reads: string[] } {
  const reads: string[] = [];
  // The reader uses the positional overload, not the options object overload.
  const reader: {
    readSync(fd: number, buffer: Buffer, offset: number, length: number, position: number): number;
  } = fs;
  const original = fs.readSync;
  const spy = vi
    .spyOn(reader, "readSync")
    .mockImplementation((fd, buffer, offset, length, position) => {
      const bytesRead = original(fd, buffer, offset, length, position);
      reads.push(buffer.subarray(offset, offset + bytesRead).toString("utf8"));
      if (reads.length === 1) afterFirstRead?.();
      return bytesRead;
    });
  syncBuiltinESMExports();
  try {
    return { result: run(), reads };
  } finally {
    spy.mockRestore();
    syncBuiltinESMExports();
  }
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
    expect(listSessionFiles([sessionsRoot]).toSorted()).toStrictEqual(
      [nested, join(sessionsRoot, "top.jsonl")].toSorted(),
    );
  });
});

describe("buildMatchExpression", () => {
  it("looks up every folded trigram of every term, punctuation included", () => {
    expect(buildMatchExpression(["foo.b", "-->", "baz"])).toBe(
      '"FOO" AND "OO." AND "O.B" AND "-->" AND "BAZ"',
    );
  });

  it("leaves terms shorter than three characters to the exact check", () => {
    expect(buildMatchExpression(["->", "ab"])).toBeUndefined();
    expect(buildMatchExpression(["ab", "cde"])).toBe('"CDE"');
  });

  it("counts characters, not UTF-16 units, and escapes quotes", () => {
    expect(buildMatchExpression(["🎉🎉"])).toBeUndefined();
    expect(buildMatchExpression(["a🎉b"])).toBe('"A🎉B"');
    expect(buildMatchExpression(['a"b'])).toBe('"A""B"');
  });

  it("spreads a bounded number of trigrams over a long term, keeping both ends", () => {
    const expression = buildMatchExpression(["abcdefghijklmnopqrstuvwxyz0123456789"]) ?? "";
    const trigrams = expression.split(" AND ");
    expect(trigrams).toHaveLength(24);
    expect(trigrams[0]).toBe('"ABC"');
    expect(trigrams.at(-1)).toBe('"789"');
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
        assistantEntry("a1", "u1", "The retry logic lives in client.ts", [
          { name: "read", arguments: { path: "src/client.ts" } },
        ]),
        toolResultEntry("r1", "a1", "read", "export function retryRequest() {}"),
      ]),
    );
    const index = openIndex();
    const summary = index.sync([sessionsRoot]);
    expect(summary.files).toBe(1);
    expect(summary.updated).toBe(1);
    expect(index.stats()).toStrictEqual({ files: 1, items: 4 });

    expect(searchIds(index, "retry logic").toSorted()).toStrictEqual(["a1:0", "u1:0"]);
    // FTS finds "retry" as a prefix of "retryRequest"; the exact check keeps it.
    expect(searchIds(index, "retryreq")).toStrictEqual(["r1:0"]);
    expect(searchIds(index, "tc:read client")).toStrictEqual(["a1:1"]);
    expect(searchIds(index, "logic", "user")).toStrictEqual(["u1:0"]);

    const hit = index.search({
      queryText: "client.ts",
      roleFilter: "all",
      limit: 10,
      now: SEARCH_NOW,
    }).hits[0];
    expect(hit?.sessionFile).toBe(file);
    expect(hit?.sessionId).toBe("session-alpha");
    expect(hit?.cwd).toBe("/work/alpha");
    expect(hit?.onActiveBranch).toBe(true);
    expect(hit?.text ?? "").toMatch(/client\.ts/u);
  });

  it("verifies candidates against the real text (smart case, phrases, mid-word terms)", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(
      file,
      toJsonl([
        header("s", "/work/alpha"),
        userEntry("u1", null, "session search works"),
        // Contains every trigram of "session search", but not the phrase.
        userEntry("u2", "u1", "Session settings: search the list"),
      ]),
    );
    const index = openIndex();
    index.sync([sessionsRoot]);
    expect(searchIds(index, "Session")).toStrictEqual(["u2:0"]);
    expect(searchIds(index, '"session search"')).toStrictEqual(["u1:0"]);
    expect(searchIds(index, "ession").toSorted()).toStrictEqual(["u1:0", "u2:0"]);
    expect(searchIds(index, "ession lis")).toStrictEqual(["u2:0"]);
  });

  it("matches the same substrings as /find: mid-word, punctuation, phrases, and short terms", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(
      file,
      toJsonl([
        header("s", "/w"),
        userEntry("u1", null, "call retryRequest() --> ok"),
        userEntry("u2", "u1", "a->b and x.y"),
        userEntry("u3", "u2", "nothing here"),
      ]),
    );
    const index = openIndex();
    index.sync([sessionsRoot]);
    expect(searchIds(index, "request")).toStrictEqual(["u1:0"]);
    expect(searchIds(index, "tryReq")).toStrictEqual(["u1:0"]);
    expect(searchIds(index, "tryreq")).toStrictEqual(["u1:0"]);
    expect(searchIds(index, "TRYREQ")).toStrictEqual([]);
    expect(searchIds(index, "()")).toStrictEqual(["u1:0"]);
    expect(searchIds(index, "-->")).toStrictEqual(["u1:0"]);
    expect(searchIds(index, "->").toSorted()).toStrictEqual(["u1:0", "u2:0"]);
    expect(searchIds(index, '"st() -"')).toStrictEqual(["u1:0"]);
    expect(searchIds(index, '"() ok"'), "a phrase is one literal term").toStrictEqual([]);
    expect(searchIds(index, "x.y")).toStrictEqual(["u2:0"]);
    expect(searchIds(index, "x")).toStrictEqual(["u2:0"]);
    expect(searchIds(index, "a").toSorted(), "one character matches anywhere").toStrictEqual([
      "u1:0",
      "u2:0",
    ]);
    expect(searchIds(index, "y re")).toStrictEqual(["u1:0"]);
    expect(searchIds(index, "he")).toStrictEqual(["u3:0"]);
  });

  it("matches Unicode text with the same case folding as /find", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(
      file,
      toJsonl([
        header("s", "/w"),
        userEntry("u1", null, "Visit the CAFÉ today"),
        userEntry("u2", "u1", "Straße und Maſs"),
        userEntry("u3", "u2", "ΟΔΟΣ οδός"),
        userEntry("u4", "u3", "全文検索機能を追加"),
        userEntry("u5", "u4", "party 🎉🎊 time"),
        userEntry("u6", "u5", "4 \u212Aelvin"),
      ]),
    );
    const index = openIndex();
    index.sync([sessionsRoot]);
    expect(searchIds(index, "café")).toStrictEqual(["u1:0"]);
    expect(searchIds(index, "afé t")).toStrictEqual(["u1:0"]);
    expect(searchIds(index, "Café"), "smart case applies to accented letters").toStrictEqual([]);
    expect(searchIds(index, "straße")).toStrictEqual(["u2:0"]);
    expect(searchIds(index, "strasse"), "only the index folds ß to SS").toStrictEqual([]);
    expect(searchIds(index, "mass"), "long s folds to s").toStrictEqual(["u2:0"]);
    expect(searchIds(index, "οδος"), "final sigma folds to sigma").toStrictEqual(["u3:0"]);
    expect(searchIds(index, "索機能")).toStrictEqual(["u4:0"]);
    expect(searchIds(index, "検索"), "two characters fall back to verification").toStrictEqual([
      "u4:0",
    ]);
    expect(searchIds(index, "🎉🎊")).toStrictEqual(["u5:0"]);
    expect(searchIds(index, '"y 🎉"')).toStrictEqual(["u5:0"]);
    expect(searchIds(index, "kelvin"), "the Kelvin sign folds to k").toStrictEqual(["u6:0"]);
  });

  it("filters by tool name with Unicode lowercasing and the part after __", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(
      file,
      toJsonl([
        header("s", "/w"),
        toolResultEntry("r1", null, "GRÖẞE", "measured output"),
        toolResultEntry("r2", "r1", "mcp__server__Bash", "shell output"),
        toolResultEntry("r3", "r2", "rebash", "other output"),
      ]),
    );
    const index = openIndex();
    index.sync([sessionsRoot]);
    expect(searchIds(index, "tr:größe output")).toStrictEqual(["r1:0"]);
    expect(searchIds(index, "t:GRÖSSE"), "tool names compare lowercased, not folded").toStrictEqual(
      [],
    );
    expect(searchIds(index, "t:bash utput")).toStrictEqual(["r2:0"]);
    expect(searchIds(index, "t:mcp__server__bash")).toStrictEqual(["r2:0"]);
    expect(searchIds(index, "tc:bash")).toStrictEqual([]);
  });

  it("marks a short-term search truncated when it stops at its bound of lines", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    const entries = [header("s", "/w"), userEntry("old", null, "needle qz")];
    for (let number = 0; number < 4100; number += 1) {
      entries.push(userEntry(`n${number}`, number === 0 ? "old" : `n${number - 1}`, "filler"));
    }
    writeFileSync(file, toJsonl(entries));
    const index = openIndex();
    index.sync([sessionsRoot]);

    const short = index.search({ queryText: "qz", roleFilter: "all", limit: 100, now: SEARCH_NOW });
    expect(short.hits).toStrictEqual([]);
    expect(short.truncated, "the bound is reported, not hidden").toBe(true);

    // The same text with a trigram skips the filler and finds the old message.
    const long = index.search({
      queryText: "dle qz",
      roleFilter: "all",
      limit: 100,
      now: SEARCH_NOW,
    });
    expect(long.hits.map((hit) => hit.entryId)).toStrictEqual(["old"]);
    expect(long.truncated).toBe(false);
  });

  it("reports truncation only when another candidate exists past the limit", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(
      file,
      toJsonl([header("s", "/w"), userEntry("u1", null, "word"), userEntry("u2", "u1", "word")]),
    );
    const index = openIndex();
    index.sync([sessionsRoot]);
    expect(
      index.search({ queryText: "word", roleFilter: "all", limit: 2, now: SEARCH_NOW }).truncated,
    ).toBe(false);
    const limited = index.search({
      queryText: "word",
      roleFilter: "all",
      limit: 1,
      now: SEARCH_NOW,
    });
    expect(
      limited.hits.map((hit) => hit.entryId),
      "newest first",
    ).toStrictEqual(["u2"]);
    expect(limited.truncated).toBe(true);
  });

  it("caps hits per session and skips the capped session's later candidates unread", () => {
    // Older than the long session, so without a cap its hit would come last.
    const short = sessionPath("beta", "short.jsonl");
    writeFileSync(short, toJsonl([header("b", "/work/beta"), userEntry("b0", null, "needle b0")]));
    const long = sessionPath("alpha", "long.jsonl");
    const entries = [header("a", "/work/alpha")];
    for (let number = 0; number < 6; number += 1) {
      entries.push(
        userEntry(`a${number}`, number === 0 ? null : `a${number - 1}`, `needle a${number}`),
      );
    }
    writeFileSync(long, toJsonl(entries));
    const index = openIndex();
    index.sync([sessionsRoot]);

    const { result, reads } = recordFileReads(() =>
      index.search({
        queryText: "needle",
        roleFilter: "all",
        limit: 3,
        now: SEARCH_NOW,
        perSessionLimit: 2,
      }),
    );
    expect(
      result.hits.map((hit) => hit.entryId),
      "the cap leaves room for the other session within the limit",
    ).toStrictEqual(["a5", "a4", "b0"]);
    expect(result.sessionsWithMore).toStrictEqual([long]);
    expect(result.truncated, "the search reached the end of its candidates").toBe(false);
    const readText = reads.join("\n");
    expect(readText, "the spy sees the lines a search reads").toMatch(/needle a4/u);
    for (const skipped of ["a3", "a2", "a1", "a0"]) {
      expect(readText, `${skipped} is not read`).not.toMatch(new RegExp(`needle ${skipped}`, "u"));
    }
  });

  it("leaves out the excluded session unread, so the limit fills from the others", () => {
    const other = sessionPath("beta", "other.jsonl");
    writeFileSync(
      other,
      toJsonl([
        header("b", "/work/beta"),
        userEntry("b0", null, "needle b0"),
        userEntry("b1", "b0", "needle b1"),
      ]),
    );
    // Newer than the other session, so without the exclusion it fills the limit.
    const open = sessionPath("alpha", "open.jsonl");
    const entries = [header("a", "/work/alpha")];
    for (let number = 0; number < 4; number += 1) {
      entries.push(
        userEntry(`a${number}`, number === 0 ? null : `a${number - 1}`, `needle a${number}`),
      );
    }
    writeFileSync(open, toJsonl(entries));
    const index = openIndex();
    index.sync([sessionsRoot]);

    const request = { queryText: "needle", roleFilter: "all" as const, limit: 2, now: SEARCH_NOW };
    expect(index.search(request).hits.map((hit) => hit.entryId)).toStrictEqual(["a3", "a2"]);
    const { result, reads } = recordFileReads(() =>
      index.search({ ...request, perSessionLimit: 1, excludeSessionFile: open }),
    );
    expect(result.hits.map((hit) => hit.entryId)).toStrictEqual(["b1"]);
    expect(result.sessionsWithMore).toStrictEqual([other]);
    expect(reads.join("\n")).toContain("needle b1");
    expect(reads.join("\n"), "no line of the excluded session is read").not.toMatch(/needle a/u);
    expect(
      index.search({ ...request, excludeSessionFile: open }).hits.map((hit) => hit.entryId),
    ).toStrictEqual(["b1", "b0"]);
  });

  it("keeps the more-flag apart from truncation", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(
      file,
      toJsonl([
        header("s", "/w"),
        userEntry("u1", null, "word"),
        userEntry("u2", "u1", "word"),
        userEntry("u3", "u2", "word"),
      ]),
    );
    const index = openIndex();
    index.sync([sessionsRoot]);

    const exact = index.search({
      queryText: "word",
      roleFilter: "all",
      limit: 10,
      now: SEARCH_NOW,
      perSessionLimit: 3,
    });
    expect(exact.hits).toHaveLength(3);
    expect(exact.sessionsWithMore, "a session with exactly the cap is not marked").toStrictEqual(
      [],
    );
    expect(exact.truncated).toBe(false);

    const capped = index.search({
      queryText: "word",
      roleFilter: "all",
      limit: 10,
      now: SEARCH_NOW,
      perSessionLimit: 1,
    });
    expect(capped.hits.map((hit) => hit.entryId)).toStrictEqual(["u3"]);
    expect(capped.sessionsWithMore).toStrictEqual([file]);
    expect(capped.truncated, "a capped session does not stop the search").toBe(false);

    const limited = index.search({
      queryText: "word",
      roleFilter: "all",
      limit: 1,
      now: SEARCH_NOW,
      perSessionLimit: 1,
    });
    expect(limited.truncated, "the limit still stops the search early").toBe(true);
  });

  it("stops a search when asked, before reading further candidates", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(
      file,
      toJsonl([
        header("s", "/w"),
        userEntry("u1", null, "old word"),
        userEntry("u2", "u1", "new word"),
      ]),
    );
    const index = openIndex();
    index.sync([sessionsRoot]);
    let stop = false;
    const { result, reads } = recordFileReads(
      () =>
        index.search({
          queryText: "word",
          roleFilter: "all",
          limit: 10,
          now: SEARCH_NOW,
          shouldStop: () => stop,
        }),
      () => {
        stop = true;
      },
    );
    expect(result.stopped).toBe(true);
    expect(result.hits.map((hit) => hit.entryId)).toStrictEqual(["u2"]);
    expect(reads.join("\n")).toContain("new word");
    expect(reads.join("\n")).not.toContain("old word");
  });

  it("reads one snapshot even when another connection commits during the search", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "alpha one")]));
    const searcher = openIndex();
    const writer = openIndex();
    searcher.sync([sessionsRoot]);

    let committed = false;
    const during = searcher.search({
      queryText: "alpha",
      roleFilter: "all",
      limit: 10,
      now: SEARCH_NOW,
      shouldStop: () => {
        if (!committed) {
          committed = true;
          appendFileSync(file, toJsonl([userEntry("u2", "u1", "alpha two")]));
          expect(writer.sync([sessionsRoot]).updated).toBe(1);
        }
        return false;
      },
    });
    expect(committed).toBe(true);
    expect(
      during.hits.map((hit) => hit.entryId),
      "the search keeps the snapshot it started with",
    ).toStrictEqual(["u1"]);
    expect(
      searchIds(searcher, "alpha").toSorted(),
      "the next search sees the commit",
    ).toStrictEqual(["u1:0", "u2:0"]);
  });

  it("indexes only appended lines on the next run and waits for unfinished lines", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(
      file,
      toJsonl([header("s", "/work/alpha"), userEntry("u1", null, "first message")]),
    );
    const index = openIndex();
    index.sync([sessionsRoot]);
    expect(index.stats().items).toBe(1);

    const partial = JSON.stringify(userEntry("u2", "u1", "second message"));
    appendFileSync(file, partial.slice(0, 20));
    expect(index.sync([sessionsRoot])).toMatchObject({ updated: 0, failed: 0 });
    expect(index.stats().items).toBe(1);

    appendFileSync(file, partial.slice(20));
    expect(index.sync([sessionsRoot]), "valid JSON still needs its newline").toMatchObject({
      updated: 0,
      failed: 0,
    });
    expect(index.stats().items).toBe(1);

    appendFileSync(file, "\n");
    expect(index.sync([sessionsRoot]).updated).toBe(1);
    expect(index.stats().items).toBe(2);
    expect(searchIds(index, "second")).toStrictEqual(["u2:0"]);

    expect(index.sync([sessionsRoot]).updated, "nothing new means no work").toBe(0);
    expect(index.stats().items, "no line is indexed twice").toBe(2);
  });

  it("does not reread the whole session when a file grows", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    // The index may reread the tail to check that this really is an append.
    const first = userEntry("u1", null, `first message ${"filler ".repeat(200)}`);
    writeFileSync(file, toJsonl([header("s", "/w"), first]));
    setModified(file, "2026-01-01T00:00:00Z");
    const index = openIndex();
    index.sync([sessionsRoot]);

    // A new modification time alone must not send an append down the full re-index path.
    appendFileSync(file, toJsonl([userEntry("u2", "u1", "second message")]));
    setModified(file, "2026-01-01T00:01:00Z");
    const { result, reads } = recordFileReads(() => index.sync([sessionsRoot]));
    expect(result.updated).toBe(1);
    expect(reads.join("\n")).toContain("second message");
    expect(reads.join("\n")).not.toContain("first message");
    expect(searchIds(index, "message").toSorted()).toStrictEqual(["u1:0", "u2:0"]);
  });

  it("re-indexes a file that shrank", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(
      file,
      toJsonl([
        header("s", "/w"),
        userEntry("u1", null, "alpha one"),
        userEntry("u2", "u1", "alpha two"),
      ]),
    );
    const index = openIndex();
    index.sync([sessionsRoot]);
    expect(index.stats().items).toBe(2);

    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u9", null, "beta")]));
    index.sync([sessionsRoot]);
    expect(index.stats().items).toBe(1);
    expect(searchIds(index, "alpha")).toStrictEqual([]);
    expect(searchIds(index, "beta")).toStrictEqual(["u9:0"]);
  });

  it("re-indexes a file rewritten in place or replaced by a new file", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "original text")]));
    const index = openIndex();
    index.sync([sessionsRoot]);

    // Same path, longer content, different bytes before the old end.
    const rewritten = toJsonl([
      header("s", "/w"),
      userEntry("u1", null, "rewritten text"),
      userEntry("u2", "u1", "more"),
    ]);
    writeFileSync(file, rewritten);
    setModified(file, "2026-01-01T00:01:00Z");
    index.sync([sessionsRoot]);
    expect(searchIds(index, "original")).toStrictEqual([]);
    expect(searchIds(index, "rewritten")).toStrictEqual(["u1:0"]);
    expect(index.stats().items).toBe(2);

    // Only the file identity gives away this atomic replacement, not size or mtime.
    const replacement = join(temp.path, "replacement.jsonl");
    writeFileSync(replacement, rewritten.replace("rewritten", "different"));
    setModified(replacement, "2026-01-01T00:01:00Z");
    expect(statSync(replacement).size).toBe(statSync(file).size);
    renameSync(replacement, file);
    index.sync([sessionsRoot]);
    expect(searchIds(index, "rewritten")).toStrictEqual([]);
    expect(searchIds(index, "different")).toStrictEqual(["u1:0"]);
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
    expect(rewritten.length).toBe(original.length);
    writeFileSync(file, original);
    setModified(file, "2026-01-01T00:00:00Z");
    const index = openIndex();
    index.sync([sessionsRoot]);
    expect(searchIds(index, "alpha")).toStrictEqual(["u1:0"]);

    writeFileSync(file, rewritten);
    setModified(file, "2026-01-01T00:01:00Z");
    expect(index.sync([sessionsRoot]).updated).toBe(1);
    expect(searchIds(index, "alpha")).toStrictEqual([]);
    expect(searchIds(index, "bravo")).toStrictEqual(["u1:0"]);
    expect(index.stats().items).toBe(2);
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
    expect(rewritten).not.toBe(original);
    writeFileSync(file, original);
    setModified(file, "2026-01-01T00:00:00Z");
    const index = openIndex();
    const onActiveBranch = (): Record<string, boolean> => {
      const hits = index.search({
        queryText: "topic",
        roleFilter: "all",
        limit: 10,
        now: SEARCH_NOW,
      }).hits;
      return Object.fromEntries(hits.map((hit) => [hit.entryId, hit.onActiveBranch]));
    };
    index.sync([sessionsRoot]);
    expect(onActiveBranch()).toStrictEqual({ u1: true, u2: false, u3: true });

    writeFileSync(file, rewritten);
    setModified(file, "2026-01-01T00:01:00Z");
    index.sync([sessionsRoot]);
    expect(onActiveBranch()).toStrictEqual({ u1: true, u2: true, u3: true });
  });

  it("keeps finding indexed lines of a file that grew but is not indexed again yet", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "first message")]));
    setModified(file, "2026-01-01T00:00:00Z");
    const index = openIndex();
    index.sync([sessionsRoot]);
    expect(searchIds(index, "message")).toStrictEqual(["u1:0"]);

    // Appended but not indexed yet, as while pi writes the current session.
    appendFileSync(file, toJsonl([userEntry("u2", "u1", "another message")]));
    setModified(file, "2026-01-01T00:01:00Z");
    expect(searchIds(index, "message")).toStrictEqual(["u1:0"]);

    index.sync([sessionsRoot]);
    expect(searchIds(index, "message").toSorted()).toStrictEqual(["u1:0", "u2:0"]);
  });

  it("does not show text of a file rewritten but not yet indexed again", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    const original = toJsonl([header("s", "/w"), userEntry("u1", null, "alpha message")]);
    writeFileSync(file, original);
    setModified(file, "2026-01-01T00:00:00Z");
    const index = openIndex();
    index.sync([sessionsRoot]);
    // Both versions match this term, so text verification alone cannot reject the rewrite.
    expect(searchIds(index, "message")).toStrictEqual(["u1:0"]);

    // Same size, same line offsets, new text. No sync in between.
    writeFileSync(file, original.replace("alpha", "bravo"));
    setModified(file, "2026-01-01T00:01:00Z");
    expect(searchIds(index, "message")).toStrictEqual([]);

    // Grown, but the indexed bytes changed too.
    writeFileSync(
      file,
      `${original.replace("alpha", "bravo")}${toJsonl([userEntry("u2", "u1", "tail")])}`,
    );
    setModified(file, "2026-01-01T00:02:00Z");
    expect(searchIds(index, "message")).toStrictEqual([]);
  });

  it("does not show text of a deleted file, before or after the next sync", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    const original = toJsonl([header("s", "/w"), userEntry("u1", null, "alpha message")]);
    writeFileSync(file, original);
    const index = openIndex();
    index.sync([sessionsRoot]);
    expect(searchIds(index, "alpha")).toStrictEqual(["u1:0"]);

    rmSync(file);
    expect(
      searchIds(index, "alpha"),
      "a deleted file has no hits before the next sync",
    ).toStrictEqual([]);

    // A new file at the same path with the same layout. File systems often reuse the
    // inode, and SQLite may reuse the row id; neither may revive the old text.
    index.sync([sessionsRoot]);
    writeFileSync(file, original.replace("alpha", "bravo"));
    index.sync([sessionsRoot]);
    const recycled = index.search({
      queryText: "bravo",
      roleFilter: "all",
      limit: 10,
      now: SEARCH_NOW,
    }).hits;
    expect(recycled.map((hit) => hit.entryId)).toStrictEqual(["u1"]);
    expect(recycled[0]?.text ?? "").toMatch(/bravo/u);
    expect(searchIds(index, "alpha")).toStrictEqual([]);
  });

  it("drops deleted files", () => {
    const keep = sessionPath("alpha", "keep.jsonl");
    const remove = sessionPath("beta", "remove.jsonl");
    writeFileSync(keep, toJsonl([header("k", "/alpha"), userEntry("k1", null, "shared word")]));
    writeFileSync(remove, toJsonl([header("r", "/beta"), userEntry("r1", null, "shared word")]));
    const index = openIndex();
    index.sync([sessionsRoot]);
    expect(searchIds(index, "shared")).toHaveLength(2);

    rmSync(remove);
    expect(index.sync([sessionsRoot]).removed).toBe(1);
    expect(index.stats()).toStrictEqual({ files: 1, items: 1 });
    expect(searchIds(index, "shared")).toStrictEqual(["k1:0"]);
  });

  it("finds a hit again when a file that could not be opened is back", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "elusive text")]));
    const index = openIndex();
    index.sync([sessionsRoot]);

    // Out of reach for one search, then back as the same file. The index is not updated in between.
    const away = join(temp.path, "away.jsonl");
    renameSync(file, away);
    expect(searchIds(index, "elusive")).toStrictEqual([]);
    renameSync(away, file);
    expect(searchIds(index, "elusive")).toStrictEqual(["u1:0"]);
  });

  it("finds a hit again when a line that was cut off is whole again", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    // Make the first line newer so the search reads it before the tail is cut off.
    const transcript = toJsonl([
      header("s", "/w"),
      atTime(userEntry("u1", null, "elusive text"), SEARCH_NOW),
      atTime(userEntry("u2", "u1", "elusive reply"), SEARCH_NOW - 1000),
    ]);
    writeFileSync(file, transcript);
    setModified(file, "2026-01-01T00:00:00Z");
    const index = openIndex();
    index.sync([sessionsRoot]);

    const { result, reads } = recordFileReads(
      () => searchIds(index, "elusive"),
      () => truncateSync(file, Buffer.byteLength(transcript) - 10),
    );
    expect(reads.join("\n"), "the short read happens after opening the file").toContain(
      "elusive reply",
    );
    expect(result).toStrictEqual(["u1:0"]);
    expect(searchIds(index, "elusive"), "the file is now too short to open").toStrictEqual([]);

    // Back to the bytes and modification time the index saw. No sync in between.
    writeFileSync(file, transcript);
    setModified(file, "2026-01-01T00:00:00Z");
    expect(searchIds(index, "elusive")).toStrictEqual(["u1:0", "u2:0"]);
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
    expect(searchIds(index, "common")).toStrictEqual(["r1:0"]);
  });

  it("filters by cwd and reports session names and inactive branches", () => {
    const alpha = sessionPath("first", "a.jsonl");
    const beta = sessionPath("second", "b.jsonl");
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

    const alphaHits = index.search({
      queryText: "cwd:alpha topic",
      roleFilter: "all",
      limit: 10,
      now: SEARCH_NOW,
    }).hits;
    expect(alphaHits.map((hit) => hit.entryId).toSorted()).toStrictEqual(["u1", "u2", "u3"]);
    expect(alphaHits.every((hit) => hit.sessionName === "Alpha work")).toBeTruthy();
    const active = new Map(alphaHits.map((hit) => [hit.entryId, hit.onActiveBranch]));
    expect(Object.fromEntries(active)).toStrictEqual({ u1: true, u2: false, u3: true });

    expect(searchIds(index, "cwd:beta topic")).toStrictEqual(["b1:0"]);
    expect(searchIds(index, "cwd:BETA topic"), "uppercase cwd: is case-sensitive").toStrictEqual(
      [],
    );
    expect(searchIds(index, "cwd:nowhere topic")).toStrictEqual([]);
  });

  it("filters by time in SQL, counting relative values back from the request's now", () => {
    const hour = 60 * 60 * 1000;
    const now = Date.parse("2026-11-10T12:00:00.000Z");
    const file = sessionPath("alpha", "dated.jsonl");
    writeFileSync(
      file,
      toJsonl([
        header("dated", "/work/alpha"),
        atTime(userEntry("weeks", null, "release notes from weeks ago"), now - 14 * 24 * hour),
        atTime(userEntry("days", "weeks", "release notes from days ago"), now - 3 * 24 * hour),
        atTime(userEntry("hour", "days", "release notes from an hour ago"), now - hour),
      ]),
    );
    const index = openIndex();
    index.sync([sessionsRoot]);
    const search = (queryText: string, at: number = now): string[] =>
      index
        .search({ queryText, roleFilter: "all", limit: 10, now: at })
        .hits.map((hit) => hit.entryId);

    expect(search("release since:3d")).toStrictEqual(["hour", "days"]);
    expect(search("release until:3d")).toStrictEqual(["weeks"]);
    expect(search("release since:1w until:1d")).toStrictEqual(["days"]);
    expect(
      search("release since:2d", now + 30 * 24 * hour),
      "now comes from the request",
    ).toStrictEqual([]);
    // NOW is 12:00 UTC, so these dates fall between the same messages in every time zone.
    expect(search("since:2026-11-05")).toStrictEqual(["hour", "days"]);
    expect(search("until:2026-11-05")).toStrictEqual(["weeks"]);
    expect(search("weeks since:soon"), "only the invalid filter is ignored").toStrictEqual([
      "weeks",
    ]);

    // Lines outside the range are never read back from the file.
    const { result, reads } = recordFileReads(() => search("release since:2d"));
    expect(result).toStrictEqual(["hour"]);
    expect(reads.join("\n")).toContain("hour ago");
    expect(reads.join("\n")).not.toMatch(/weeks ago|days ago/u);
  });

  it("filters by session name before reading any line", () => {
    const named = sessionPath("alpha", "named.jsonl");
    const unnamed = sessionPath("beta", "unnamed.jsonl");
    writeFileSync(
      named,
      toJsonl([
        header("named", "/work/alpha"),
        userEntry("n1", null, "topic in the named session"),
        nameEntry("name", "n1", "Auth refactor"),
      ]),
    );
    writeFileSync(
      unnamed,
      toJsonl([header("unnamed", "/work/beta"), userEntry("u1", null, "topic auth refactor")]),
    );
    const index = openIndex();
    index.sync([sessionsRoot]);

    const namedOnly = recordFileReads(() => searchIds(index, "topic name:auth"));
    expect(namedOnly.result).toStrictEqual(["n1:0"]);
    expect(namedOnly.reads.join("\n")).toContain("topic in the named session");
    expect(namedOnly.reads.join("\n")).not.toContain("topic auth refactor");
    expect(searchIds(index, 'topic name:"auth refactor"')).toStrictEqual(["n1:0"]);
    expect(searchIds(index, "title:Auth"), "only filters lists every message").toStrictEqual([
      "n1:0",
    ]);
    expect(searchIds(index, "topic name:AUTH"), "uppercase is case-sensitive").toStrictEqual([]);
    expect(searchIds(index, "topic name:auth cwd:beta"), "cwd: and name: combine").toStrictEqual(
      [],
    );

    const { result, reads } = recordFileReads(() => searchIds(index, "topic name:billing"));
    expect(result).toStrictEqual([]);
    expect(reads, "no session matches, so no file is read").toStrictEqual([]);
  });

  it("lists every message newest first when the query has only filters", () => {
    const hour = 60 * 60 * 1000;
    const now = Date.parse("2026-11-10T12:00:00.000Z");
    const first = sessionPath("alpha", "first.jsonl");
    const second = sessionPath("beta", "second.jsonl");
    writeFileSync(
      first,
      toJsonl([
        header("first", "/work/alpha"),
        atTime(userEntry("a1", null, "one"), now - 5 * hour),
        atTime(userEntry("a2", "a1", "two"), now - 2 * hour),
      ]),
    );
    writeFileSync(
      second,
      toJsonl([
        header("second", "/work/beta"),
        atTime(userEntry("b1", null, "three"), now - 3 * hour),
        atTime(userEntry("b2", "b1", "four"), now - 30 * 24 * hour),
      ]),
    );
    const index = openIndex();
    index.sync([sessionsRoot]);
    const hits = index.search({ queryText: "since:1d", roleFilter: "all", limit: 10, now }).hits;
    expect(hits.map((hit) => hit.entryId)).toStrictEqual(["a2", "b1", "a1"]);
  });

  it("lets two connections share the index without indexing a file twice", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(
      file,
      toJsonl([header("s", "/w"), userEntry("u1", null, "one"), userEntry("u2", "u1", "two")]),
    );
    const first = openIndex();
    const second = openIndex();

    expect(first.sync([sessionsRoot]).updated).toBe(1);
    expect(second.sync([sessionsRoot]).updated).toBe(0);
    appendFileSync(file, toJsonl([userEntry("u3", "u2", "three")]));
    expect(second.sync([sessionsRoot]).updated).toBe(1);
    expect(searchIds(first, "three")).toStrictEqual(["u3:0"]);
    expect(first.sync([sessionsRoot]).updated).toBe(0);
    expect(first.stats().items).toBe(3);
  });

  it("stops between transactions when asked", () => {
    for (let fileNumber = 0; fileNumber < 3; fileNumber += 1) {
      writeFileSync(
        sessionPath("alpha", `s${fileNumber}.jsonl`),
        toJsonl([header(`s${fileNumber}`, "/w"), userEntry(`u${fileNumber}`, null, "text")]),
      );
    }
    const index = openIndex();
    const reader = openIndex();
    const summary = index.sync([sessionsRoot], {
      shouldStop: () => reader.stats().items > 0,
    });
    expect(summary.stopped).toBe(true);
    expect(reader.stats().items).toBe(1);
    expect(index.sync([sessionsRoot]).updated).toBe(2);
    expect(reader.stats().items).toBe(3);
  });

  it("rebuilds from scratch when the schema version changes", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "kept")]));
    const index = openIndex();
    index.sync([sessionsRoot]);
    expect(index.stats()).toStrictEqual({ files: 1, items: 1 });
    index.close();
    openIndexes.pop();

    // Change the schema version without changing the Unicode suffix.
    const raw = new DatabaseSync(databasePath);
    raw.exec("UPDATE index_meta SET value = '1' || value WHERE key = 'schema_version'");
    raw.close();

    const reopened = openIndex();
    expect(reopened.stats()).toStrictEqual({ files: 0, items: 0 });
    reopened.sync([sessionsRoot]);
    expect(searchIds(reopened, "kept")).toStrictEqual(["u1:0"]);
  });

  it("keeps the index on reopen, and rebuilds it when the Unicode version changes", () => {
    const file = sessionPath("alpha", "s1.jsonl");
    writeFileSync(file, toJsonl([header("s", "/w"), userEntry("u1", null, "kept")]));
    const index = openIndex();
    index.sync([sessionsRoot]);
    index.close();
    openIndexes.pop();

    const same = openIndex();
    expect(same.stats()).toStrictEqual({ files: 1, items: 1 });
    same.close();
    openIndexes.pop();

    // Case mappings come from Node.js's Unicode data. Text folded with other data is not reused.
    const raw = new DatabaseSync(databasePath);
    raw.exec(
      "UPDATE index_meta SET value = replace(value, 'unicode-', 'unicode-0.') WHERE key = 'schema_version'",
    );
    raw.close();
    expect(openIndex().stats()).toStrictEqual({ files: 0, items: 0 });
  });
});
