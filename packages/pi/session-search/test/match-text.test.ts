import { describe, expect, it } from "vitest";

import type { SearchHit } from "../src/hits.ts";
import type { IndexedItem } from "../src/index-client.ts";
import { copiedNoteText, readMatchText } from "../src/match-text.ts";

function otherSessionHit(overrides: Partial<SearchHit> = {}): SearchHit {
  return {
    sessionFile: "/tmp/other.jsonl",
    sessionId: "other",
    cwd: "/work",
    entryId: "e1",
    part: 2,
    kind: "toolCall",
    timestamp: 1,
    onActiveBranch: true,
    text: "window of the text",
    clippedStart: true,
    clippedEnd: false,
    fuzzy: false,
    ...overrides,
  };
}

const notCurrent = { owns: () => false, fullText: () => "same id in another session" };

describe("copiedNoteText", () => {
  it("counts characters with a thousands separator", () => {
    expect(copiedNoteText("x".repeat(1234))).toBe("Copied 1,234 characters");
    expect(copiedNoteText("🎉")).toBe("Copied 1 character");
  });
});

describe("readMatchText", () => {
  it("uses the in-memory item for the current session", async () => {
    const text = await readMatchText(otherSessionHit(), {
      current: {
        owns: () => true,
        fullText: (entryId, part) =>
          `\u001b[1mfull ${entryId}#${part}\u001b[0m\ta\r\nb\rc\u0000\u0008\u007f\u009b\u001b]8;;x\u0007d`,
      },
      index: { readItem: () => Promise.resolve("stale indexed text") },
    });
    expect(text).toBe("full e1#2\ta\nb\ncd");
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
    expect(text).toBe("the whole tool output");
    expect(asked).toStrictEqual([{ sessionFile: "/tmp/other.jsonl", entryId: "e1", part: 2 }]);
  });

  it("refuses a clipped hit whose file changed, but keeps an unclipped one", async () => {
    const sources = { current: notCurrent, index: { readItem: () => Promise.resolve(undefined) } };
    await expect(readMatchText(otherSessionHit(), sources)).rejects.toThrow(
      /session file changed/u,
    );
    await expect(
      readMatchText(otherSessionHit({ clippedStart: false, clippedEnd: true }), sources),
    ).rejects.toThrow(/session file changed/u);
    const whole = await readMatchText(otherSessionHit({ clippedStart: false }), sources);
    expect(whole).toBe("window of the text");
  });
});
