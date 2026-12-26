import { setImmediate as flush } from "node:timers/promises";

import { beforeEach, describe, expect, it } from "vitest";

import { dictate, holdTranscription } from "../../../shared/pi-test-utils/test/voice-fakes.ts";
import { createFakeHost } from "./fake-host.ts";

describe("transcriber reuse", () => {
  let host: ReturnType<typeof createFakeHost>;

  beforeEach(() => {
    host = createFakeHost();
  });

  it("loads the model on the first recording and reuses it for the next dictation", async () => {
    expect(host.transcribers.loaded).toHaveLength(0);
    await host.command("record");
    expect(host.transcribers.loaded).toStrictEqual([
      { type: "local", model: "/models/small.gguf" },
    ]);
    await host.command("record");
    await dictate(host);
    await flush();

    expect(host.transcribers.loaded).toHaveLength(1);
    expect(host.copied).toStrictEqual([
      "text from /models/small.gguf",
      "text from /models/small.gguf",
    ]);
    expect(host.transcribers.disposed).toStrictEqual([]);
  });

  it("switching profiles disposes the old model and loads the new one", async () => {
    await dictate(host);
    await flush();
    expect(host.transcribers.disposed).toStrictEqual([]);

    await host.command("profile", "large");
    await flush();

    expect(host.transcribers.disposed).toStrictEqual(["/models/small.gguf"]);

    await dictate(host);
    await dictate(host);
    expect(host.transcribers.loaded.map(({ model }) => model)).toStrictEqual([
      "/models/small.gguf",
      "/models/large.gguf",
    ]);
    expect(host.copied).toStrictEqual([
      "text from /models/small.gguf",
      "text from /models/large.gguf",
      "text from /models/large.gguf",
    ]);
  });

  it("selecting the same profile keeps the loaded model", async () => {
    await dictate(host);
    await host.command("profile", "small");
    await dictate(host);
    await flush();

    expect(host.copied).toHaveLength(2);
    expect(host.transcribers.loaded).toHaveLength(1);
    expect(host.transcribers.disposed).toStrictEqual([]);
  });

  it("changing the active profile's model disposes the old transcriber", async () => {
    await host.command("profile", "remote");
    await dictate(host);
    await flush();
    expect(host.transcribers.disposed).toStrictEqual([]);

    await host.command("profile model", "whisper-2");
    await flush();
    expect(host.transcribers.disposed).toStrictEqual(["whisper-1"]);

    await dictate(host);
    expect(host.transcribers.loaded.map(({ model }) => model)).toStrictEqual([
      "whisper-1",
      "whisper-2",
    ]);
  });

  it("plugin cleanup disposes the model", async () => {
    await dictate(host);
    await flush();
    expect(host.transcribers.disposed).toStrictEqual([]);

    await host.shutdown();
    await flush();

    expect(host.transcribers.disposed).toStrictEqual(["/models/small.gguf"]);
  });

  it("a profile switch during transcription disposes the model after it finishes", async () => {
    const { release, stopping } = await holdTranscription(host);

    await host.command("profile", "large");
    await flush();
    expect(host.transcribers.disposed).toStrictEqual([]);

    release();
    await stopping;
    await flush();

    expect(host.copied).toStrictEqual(["text from /models/small.gguf"]);
    expect(host.transcribers.disposed).toStrictEqual(["/models/small.gguf"]);
  });

  it("a second press while transcribing is ignored and loads nothing", async () => {
    const { release, stopping } = await holdTranscription(host);

    await host.command("record");
    release();
    await stopping;

    expect(host.transcribers.loaded).toHaveLength(1);
    expect(host.copied).toStrictEqual(["text from /models/small.gguf"]);
    expect(host.recorder.isRecording).toBe(false);
  });

  it("a failed load is reported and retried on the next dictation", async () => {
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

  it("reports empty audio without copying a transcript", async () => {
    host.recorder.empty = true;
    await dictate(host);
    expect(host.toasts.at(-1)).toStrictEqual({
      message: "Voice error: Recording is empty",
      variant: "error",
    });
    expect(host.copied).toStrictEqual([]);
  });
});
