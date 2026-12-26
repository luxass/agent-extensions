import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createFakeHost, createGate, dictate, flush } from "./fake-host.ts";

let settingsDir: string;

beforeAll(async () => {
  settingsDir = await mkdtemp(join(tmpdir(), "opencode-voice-"));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await rm(settingsDir, { recursive: true, force: true });
});

describe("transcriber reuse", () => {
  it("two dictations load the model once", async () => {
    const host = createFakeHost(settingsDir);

    await dictate(host);
    await dictate(host);
    await flush();

    expect(host.transcribers.loaded).toHaveLength(1);
    expect(host.copied).toStrictEqual([
      "text from /models/small.gguf",
      "text from /models/small.gguf",
    ]);
    expect(host.transcribers.disposed).toStrictEqual([]);
  });

  it("starts loading the model when recording starts, not before", async () => {
    const host = createFakeHost(settingsDir);
    expect(host.transcribers.loaded).toHaveLength(0);

    await host.command("record");

    expect(host.transcribers.loaded).toStrictEqual([
      { type: "local", model: "/models/small.gguf" },
    ]);
  });

  it("switching profiles disposes the old model and loads the new one", async () => {
    const host = createFakeHost(settingsDir);
    await dictate(host);
    await flush();
    expect(host.transcribers.disposed).toStrictEqual([]);

    host.answers.push("large");
    await host.command("profile");
    await flush();

    expect(host.transcribers.disposed).toStrictEqual(["/models/small.gguf"]);

    await dictate(host);
    await dictate(host);

    expect(host.transcribers.loaded.map(({ model }) => model)).toStrictEqual([
      "/models/small.gguf",
      "/models/large.gguf",
    ]);
    expect(host.copied.at(-1)).toBe("text from /models/large.gguf");
  });

  it("selecting the same profile keeps the loaded model", async () => {
    const host = createFakeHost(settingsDir);
    await dictate(host);

    host.answers.push("small");
    await host.command("profile");
    await dictate(host);
    await flush();

    expect(host.transcribers.loaded).toHaveLength(1);
    expect(host.transcribers.disposed).toStrictEqual([]);
  });

  it("changing the active profile's model disposes the old transcriber", async () => {
    const host = createFakeHost(settingsDir);
    host.answers.push("remote");
    await host.command("profile");
    await dictate(host);
    await flush();
    expect(host.transcribers.disposed).toStrictEqual([]);

    host.answers.push("whisper-2");
    await host.command("profile model");
    await flush();
    expect(host.transcribers.disposed).toStrictEqual(["whisper-1"]);

    await dictate(host);
    expect(host.transcribers.loaded.map(({ model }) => model)).toStrictEqual([
      "whisper-1",
      "whisper-2",
    ]);
  });

  it("plugin cleanup disposes the model", async () => {
    const host = createFakeHost(settingsDir);
    await dictate(host);
    await flush();
    expect(host.transcribers.disposed).toStrictEqual([]);

    await host.shutdown();
    await flush();

    expect(host.transcribers.disposed).toStrictEqual(["/models/small.gguf"]);
  });

  it("a profile switch during transcription disposes the model after it finishes", async () => {
    const host = createFakeHost(settingsDir);
    const gate = createGate();
    host.transcribers.transcribeGate = gate;

    await host.command("record");
    const stopping = host.command("record");
    await flush();

    host.answers.push("large");
    await host.command("profile");
    await flush();
    expect(host.transcribers.disposed).toStrictEqual([]);

    gate.open();
    await stopping;
    await flush();

    expect(host.copied).toStrictEqual(["text from /models/small.gguf"]);
    expect(host.transcribers.disposed).toStrictEqual(["/models/small.gguf"]);
  });

  it("a second press while transcribing is ignored and loads nothing", async () => {
    const host = createFakeHost(settingsDir);
    const gate = createGate();
    host.transcribers.transcribeGate = gate;

    await host.command("record");
    const stopping = host.command("record");
    await flush();
    await host.command("record");
    gate.open();
    await stopping;

    expect(host.transcribers.loaded).toHaveLength(1);
    expect(host.copied).toStrictEqual(["text from /models/small.gguf"]);
    expect(host.recorder.isRecording).toBe(false);
  });

  it("a failed load is reported and retried on the next dictation", async () => {
    const host = createFakeHost(settingsDir);
    host.transcribers.loadError = new Error("Transcription model not found");

    await dictate(host);
    expect(host.toasts.at(-1)).toStrictEqual({
      message: "Voice error: Transcription model not found",
      variant: "error",
    });

    host.transcribers.loadError = undefined;
    await dictate(host);
    const loads = host.transcribers.loaded.length;
    await dictate(host);

    expect(host.transcribers.loaded.length).toBe(loads);
    expect(host.copied).toStrictEqual([
      "text from /models/small.gguf",
      "text from /models/small.gguf",
    ]);
  });

  it("an empty recording is rejected as before", async () => {
    const host = createFakeHost(settingsDir);
    host.recorder.empty = true;

    await dictate(host);
    expect(host.toasts.at(-1)).toStrictEqual({
      message: "Voice error: Recording is empty",
      variant: "error",
    });
  });
});
