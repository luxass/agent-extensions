import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { SearchHit } from "../src/hits.ts";
import { buildRevealTarget } from "../src/open-match.ts";
import { locateTarget, type RevealTarget } from "../src/transcript-scroll.ts";
import { assistantEntry, userEntry } from "./fixtures.ts";

/** `rows` behind a proxy that counts how often a row is read. */
function countingRows(rows: string[]): { rows: readonly string[]; reads: () => number } {
  let reads = 0;
  const proxy = new Proxy(rows, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/u.test(key)) {
        reads += 1;
      }
      return Reflect.get(target, key, receiver) as unknown;
    },
  });
  return { rows: proxy, reads: () => reads };
}

/** `entry` behind a proxy that counts reads of its message, which hold the text to search. */
function countingEntry(
  entry: Record<string, unknown>,
  onMessageRead: () => void,
): Record<string, unknown> {
  return new Proxy(entry, {
    get(target, key, receiver) {
      if (key === "message") {
        onMessageRead();
      }
      return Reflect.get(target, key, receiver) as unknown;
    },
  });
}

function userHit(entryId: string, text: string): SearchHit {
  return {
    sessionFile: "/tmp/s.jsonl",
    sessionId: "s",
    cwd: "/work",
    entryId,
    part: 0,
    kind: "user",
    timestamp: 1,
    onActiveBranch: true,
    text,
    clippedStart: false,
    clippedEnd: false,
    fuzzy: false,
  };
}

describe("finding a message in the transcript", () => {
  it("reads the transcript rows once for all needles", () => {
    const transcript = Array.from({ length: 500 }, (_, index) => `row ${index} of the transcript`);
    transcript.push("the third needle is here");
    const { rows, reads } = countingRows(transcript);
    const target: RevealTarget = {
      needles: [
        { text: "first needle", occurrence: 0, occurrenceInMessage: 0 },
        { text: "second needle", occurrence: 0, occurrenceInMessage: 0 },
        { text: "third needle", occurrence: 0, occurrenceInMessage: 0 },
      ],
    };
    assert.deepEqual(locateTarget(rows, undefined, target), { row: 500 });
    assert.equal(reads(), transcript.length);
  });
});

describe("building a reveal target", () => {
  it("counts occurrences in earlier messages only when a reveal asks for them", () => {
    let messageReads = 0;
    const counted = () => {
      messageReads += 1;
    };
    const entries: Record<string, unknown>[] = [];
    let parent: string | null = null;
    for (let index = 0; index < 200; index += 1) {
      const id = `m${index}`;
      const entry =
        index % 2 === 0
          ? userEntry(id, parent, `The retry loop, take ${index}`)
          : assistantEntry(id, parent, `Answer ${index}`);
      entries.push(countingEntry(entry, counted));
      parent = id;
    }
    const text = "Last: the retry loop backs off";
    entries.push(userEntry("last", parent, text));

    const target = buildRevealTarget(entries, userHit("last", text), "retry");
    assert.ok(target !== undefined);
    assert.equal(messageReads, 0, "earlier messages are not read before a reveal needs them");
    assert.deepEqual(target.identity, { messageId: "last" });

    // The text search behind a failed identity lookup reads them, once.
    assert.equal(target.needles[0]?.text, "retry loop backs off");
    assert.equal(target.needles[0]?.occurrence, 0);
    assert.equal(target.needles[1]?.text, "Last: the retry loop backs off");
    assert.equal(target.needles[1]?.occurrence, 0);
    const reads = messageReads;
    assert.ok(reads > 0);
    assert.equal(target.needles[0]?.occurrence, 0);
    assert.equal(messageReads, reads, "the counts are kept");
  });
});
