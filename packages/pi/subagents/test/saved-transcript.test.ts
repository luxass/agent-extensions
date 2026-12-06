import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";

import {
  SessionManager,
  type AgentSession,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import { SubagentManager } from "../src/manager.ts";
import { readSavedTranscript } from "../src/saved-transcript.ts";
import type { SubagentSettings } from "../src/settings.ts";
import { sampleRecord, sampleTranscript } from "./fixtures.ts";

type TranscriptMessage = AgentSession["messages"][number];

const directory = mkdtempSync(join(tmpdir(), "pi-subagents-transcript-"));
after(() => rmSync(directory, { recursive: true, force: true }));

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
  test("reads the same conversation as SessionManager.open", async () => {
    const file = sessionFile(sampleTranscript(3));
    // SessionManager.open can rewrite a file, so it opens a copy.
    const copy = `${file}.copy.jsonl`;
    copyFileSync(file, copy);
    const expected = SessionManager.open(copy).buildSessionContext().messages;
    assert.equal(expected.length, 7);
    assert.deepEqual(await readSavedTranscript(file), expected);
  });

  test("gives an empty conversation for a missing file", async () => {
    assert.deepEqual(await readSavedTranscript(join(directory, "missing.jsonl")), []);
  });
});

// A read that never reports would leave a test waiting, so each one fails after a while instead.
const WAIT = { timeout: 10_000 };

describe("SubagentManager.transcript of a finished agent", () => {
  test("reads the file in the background once, then reuses it", WAIT, async () => {
    const manager = createManager();
    const file = sessionFile(sampleTranscript(2));
    const record = sampleRecord({ sessionFile: file });

    const loaded = nextNotification(manager);
    assert.equal(manager.transcript(record), undefined);
    assert.equal(manager.transcript(record), undefined);
    await loaded;
    const messages = manager.transcript(record);
    assert.equal(messages?.length, 5);

    // Another read would see the new file. The same state keeps the conversation it read.
    writeFileSync(file, "");
    for (let frame = 0; frame < 10; frame++) assert.equal(manager.transcript(record), messages);
  });

  test("reads again after the viewer releases it", WAIT, async () => {
    const manager = createManager();
    const file = sessionFile(sampleTranscript(1));
    const record = sampleRecord({ sessionFile: file });
    const loaded = nextNotification(manager);
    manager.transcript(record);
    await loaded;
    assert.equal(manager.transcript(record)?.length, 3);

    writeFileSync(file, "");
    manager.releaseTranscript();
    const reloaded = nextNotification(manager);
    assert.equal(manager.transcript(record), undefined);
    await reloaded;
    assert.deepEqual(manager.transcript(record), []);
  });

  test("drops a read that finishes after the viewer closed", WAIT, async () => {
    const manager = createManager();
    const record = sampleRecord({ sessionFile: sessionFile(sampleTranscript(1)) });
    let notifications = 0;
    manager.subscribe(() => notifications++);
    manager.transcript(record);
    manager.releaseTranscript();

    // The viewer opens again and reads the file again. Only that read reports.
    const reloaded = nextNotification(manager);
    assert.equal(manager.transcript(record), undefined);
    await reloaded;
    await readSavedTranscript(record.sessionFile ?? "");
    assert.equal(notifications, 1);
    assert.equal(manager.transcript(record)?.length, 3);
  });
});
