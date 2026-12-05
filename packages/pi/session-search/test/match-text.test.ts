import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { SearchHit } from "../src/hits.ts";
import type { IndexedItem } from "../src/index-client.ts";
import { cleanMatchText, copiedNoteText, readMatchText } from "../src/match-text.ts";

function otherSessionHit(overrides: Partial<SearchHit> = {}): SearchHit {
  return {
    sessionFile: "/tmp/other.jsonl",
    sessionId: "other",
    cwd: "/work",
    entryId: "e1",
    part: 2,
    kind: "toolResult",
    timestamp: 1,
    onActiveBranch: true,
    text: "window of the text",
    clippedStart: true,
    clippedEnd: false,
    fuzzy: false,
    ...overrides,
  };
}

const notCurrent = { owns: () => false, fullText: () => undefined };

describe("cleanMatchText", () => {
  it("keeps newlines and tabs and removes escapes and other control characters", () => {
    assert.equal(
      cleanMatchText("\u001b[1mbold\u001b[0m\ta\r\nb\rc\u0000\u0008\u007f\u009b\u001b]8;;x\u0007d"),
      "bold\ta\nb\ncd",
    );
  });
});

describe("copiedNoteText", () => {
  it("counts characters with a thousands separator", () => {
    assert.equal(copiedNoteText("x".repeat(1234)), "Copied 1,234 characters");
    assert.equal(copiedNoteText("é"), "Copied 1 character");
  });
});

describe("readMatchText", () => {
  it("uses the in-memory item for the current session", async () => {
    const text = await readMatchText(otherSessionHit(), {
      current: {
        owns: () => true,
        fullText: (entryId, part) => `full ${entryId}#${part}\u001b[0m`,
      },
      index: undefined,
    });
    assert.equal(text, "full e1#2");
  });

  it("reads index hits through the worker", async () => {
    const asked: IndexedItem[] = [];
    const text = await readMatchText(otherSessionHit(), {
      current: notCurrent,
      index: {
        readItem: (item) => {
          asked.push(item);
          return Promise.resolve("the whole tool output");
        },
      },
    });
    assert.equal(text, "the whole tool output");
    assert.deepEqual(asked, [{ sessionFile: "/tmp/other.jsonl", entryId: "e1", part: 2 }]);
  });

  it("refuses a clipped hit whose file changed, but keeps an unclipped one", async () => {
    const index = { readItem: () => Promise.resolve(undefined) };
    await assert.rejects(
      readMatchText(otherSessionHit(), { current: notCurrent, index }),
      /session file changed/u,
    );
    const whole = await readMatchText(otherSessionHit({ clippedStart: false }), {
      current: notCurrent,
      index,
    });
    assert.equal(whole, "window of the text");
  });
});
