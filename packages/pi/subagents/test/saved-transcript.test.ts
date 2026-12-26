import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  SessionManager,
  type AgentSession,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { afterAll, describe, expect, it, vi } from "vitest";

import { SubagentManager } from "../src/manager.ts";
import * as savedTranscript from "../src/saved-transcript.ts";
import type { SubagentSettings } from "../src/settings.ts";
import { sampleRecord, sampleTranscript } from "./fixtures.ts";

type TranscriptMessage = AgentSession["messages"][number];

const directory = mkdtempSync(join(tmpdir(), "pi-subagents-transcript-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

let files = 0;

/** Writes an agent session file holding `messages`, plus a malformed line Pi skips. */
function sessionFile(messages: TranscriptMessage[]): string {
  files++;
  const file = join(directory, `session-${files}.jsonl`);
  const header = {
    type: "session",
    version: 3,
    id: `0000000${files}-0000-4000-8000-000000000000`,
    timestamp: "2026-12-01T09:00:00.000Z",
    cwd: directory,
  };
  const entries = messages.map((message, index) => ({
    type: "message",
    id: `m${index}`,
    parentId: index ? `m${index - 1}` : null,
    timestamp: new Date(Date.UTC(2026, 11, 1, 9, 0, index)).toISOString(),
    message,
  }));
  const lines = [header, ...entries].map((entry) => JSON.stringify(entry));
  lines.splice(2, 0, "{not json");
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

function createManager(): SubagentManager {
  const settings = { disabledAgents: [] } as unknown as SubagentSettings;
  return new SubagentManager(
    {} as ExtensionAPI,
    {} as ExtensionContext,
    "main-session",
    new Map(),
    settings,
  );
}

/** Resolves on the manager's next notification. */
function nextNotification(manager: SubagentManager): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = manager.subscribe(() => {
      unsubscribe();
      resolve();
    });
  });
}

describe("readSavedTranscript", () => {
  it("reads the same conversation as SessionManager.open", async () => {
    const file = sessionFile(sampleTranscript(3));
    // SessionManager.open can rewrite a file, so it opens a copy.
    const copy = `${file}.copy.jsonl`;
    copyFileSync(file, copy);
    const expected = SessionManager.open(copy).buildSessionContext().messages;
    expect(expected).toHaveLength(7);
    expect(await savedTranscript.readSavedTranscript(file)).toStrictEqual(expected);
  });

  it("gives an empty conversation for a missing file", async () => {
    expect(
      await savedTranscript.readSavedTranscript(join(directory, "missing.jsonl")),
    ).toStrictEqual([]);
  });
});

// A read that never reports would leave a test waiting, so each one fails after a while instead.
const WAIT = { timeout: 10_000 };

describe("SubagentManager.transcript of a finished agent", () => {
  it("reads the file in the background once, then reuses it", WAIT, async () => {
    const manager = createManager();
    using read = vi.spyOn(savedTranscript, "readSavedTranscript");
    const file = sessionFile(sampleTranscript(2));
    const record = sampleRecord({ sessionFile: file });

    const loaded = nextNotification(manager);
    expect(manager.transcript(record)).toBeUndefined();
    expect(manager.transcript(record)).toBeUndefined();
    await loaded;
    const messages = manager.transcript(record);
    expect(messages?.length).toBe(5);

    expect(manager.transcript(record)).toBe(messages);
    expect(read).toHaveBeenCalledOnce();
  });

  it("reads again after the viewer releases it", WAIT, async () => {
    const manager = createManager();
    const file = sessionFile(sampleTranscript(1));
    const record = sampleRecord({ sessionFile: file });
    const loaded = nextNotification(manager);
    manager.transcript(record);
    await loaded;
    expect(manager.transcript(record)?.length).toBe(3);

    writeFileSync(file, "");
    manager.releaseTranscript();
    const reloaded = nextNotification(manager);
    expect(manager.transcript(record)).toBeUndefined();
    await reloaded;
    expect(manager.transcript(record)).toStrictEqual([]);
  });

  it("drops a read that finishes after the viewer closed", WAIT, async () => {
    const manager = createManager();
    let finish!: (messages: TranscriptMessage[]) => void;
    const stale = new Promise<TranscriptMessage[]>((resolve) => {
      finish = resolve;
    });
    using read = vi.spyOn(savedTranscript, "readSavedTranscript").mockReturnValueOnce(stale);
    const record = sampleRecord({ sessionFile: sessionFile(sampleTranscript(1)) });
    const notify = vi.fn();
    manager.subscribe(notify);
    manager.transcript(record);
    manager.releaseTranscript();

    const reloaded = nextNotification(manager);
    expect(manager.transcript(record)).toBeUndefined();
    await reloaded;
    // The old viewer's read finishes last with different contents.
    finish([]);
    await stale;
    expect(read).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledOnce();
    expect(manager.transcript(record)).toHaveLength(3);
  });
});
