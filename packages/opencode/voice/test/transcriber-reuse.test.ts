import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";

import { createFakeHost, createGate, dictate, flush } from "./fake-host.ts";

let settingsDir: string;

before(async () => {
  settingsDir = await mkdtemp(join(tmpdir(), "opencode-voice-"));
});

after(async () => {
  await rm(settingsDir, { recursive: true, force: true });
});

describe("transcriber reuse", () => {
  test("two dictations load the model once", async () => {
    const host = createFakeHost(settingsDir);

    await dictate(host);
    await dictate(host);
    await flush();

    assert.equal(host.transcribers.loaded.length, 1);
    assert.deepEqual(host.copied, ["text from /models/small.gguf", "text from /models/small.gguf"]);
    assert.deepEqual(host.transcribers.disposed, []);
  });

  test("starts loading the model when recording starts, not before", async () => {
    const host = createFakeHost(settingsDir);
    assert.equal(host.transcribers.loaded.length, 0);

    await host.command("record");

    assert.deepEqual(host.transcribers.loaded, [{ type: "local", model: "/models/small.gguf" }]);
  });

  test("switching profiles disposes the old model and loads the new one", async () => {
    const host = createFakeHost(settingsDir);
    await dictate(host);
    await flush();
    assert.deepEqual(host.transcribers.disposed, []);

    host.answers.push("large");
    await host.command("profile");
    await flush();

    assert.deepEqual(host.transcribers.disposed, ["/models/small.gguf"]);

    await dictate(host);
    await dictate(host);

    assert.deepEqual(
      host.transcribers.loaded.map(({ model }) => model),
      ["/models/small.gguf", "/models/large.gguf"],
    );
    assert.equal(host.copied.at(-1), "text from /models/large.gguf");
  });

  test("selecting the same profile keeps the loaded model", async () => {
    const host = createFakeHost(settingsDir);
    await dictate(host);

    host.answers.push("small");
    await host.command("profile");
    await dictate(host);
    await flush();

    assert.equal(host.transcribers.loaded.length, 1);
    assert.deepEqual(host.transcribers.disposed, []);
  });

  test("changing the active profile's model disposes the old transcriber", async () => {
    const host = createFakeHost(settingsDir);
    host.answers.push("remote");
    await host.command("profile");
    await dictate(host);
    await flush();
    assert.deepEqual(host.transcribers.disposed, []);

    host.answers.push("whisper-2");
    await host.command("profile model");
    await flush();
    assert.deepEqual(host.transcribers.disposed, ["whisper-1"]);

    await dictate(host);
    assert.deepEqual(
      host.transcribers.loaded.map(({ model }) => model),
      ["whisper-1", "whisper-2"],
    );
  });

  test("plugin cleanup disposes the model", async () => {
    const host = createFakeHost(settingsDir);
    await dictate(host);
    await flush();
    assert.deepEqual(host.transcribers.disposed, []);

    await host.shutdown();
    await flush();

    assert.deepEqual(host.transcribers.disposed, ["/models/small.gguf"]);
  });

  test("a profile switch during transcription disposes the model after it finishes", async () => {
    const host = createFakeHost(settingsDir);
    const gate = createGate();
    host.transcribers.transcribeGate = gate;

    await host.command("record");
    const stopping = host.command("record");
    await flush();

    host.answers.push("large");
    await host.command("profile");
    await flush();
    assert.deepEqual(host.transcribers.disposed, []);

    gate.open();
    await stopping;
    await flush();

    assert.deepEqual(host.copied, ["text from /models/small.gguf"]);
    assert.deepEqual(host.transcribers.disposed, ["/models/small.gguf"]);
  });

  test("a second press while transcribing is ignored and loads nothing", async () => {
    const host = createFakeHost(settingsDir);
    const gate = createGate();
    host.transcribers.transcribeGate = gate;

    await host.command("record");
    const stopping = host.command("record");
    await flush();
    await host.command("record");
    gate.open();
    await stopping;

    assert.equal(host.transcribers.loaded.length, 1);
    assert.deepEqual(host.copied, ["text from /models/small.gguf"]);
    assert.equal(host.recorder.isRecording, false);
  });

  test("a failed load is reported and retried on the next dictation", async () => {
    const host = createFakeHost(settingsDir);
    host.transcribers.loadError = new Error("Transcription model not found");

    await dictate(host);
    assert.deepEqual(host.toasts.at(-1), {
      message: "Voice error: Transcription model not found",
      variant: "error",
    });

    host.transcribers.loadError = undefined;
    await dictate(host);
    const loads = host.transcribers.loaded.length;
    await dictate(host);

    assert.equal(host.transcribers.loaded.length, loads);
    assert.deepEqual(host.copied, ["text from /models/small.gguf", "text from /models/small.gguf"]);
  });

  test("an empty recording is rejected as before", async () => {
    const host = createFakeHost(settingsDir);
    host.recorder.empty = true;

    await dictate(host);
    assert.deepEqual(host.toasts.at(-1), {
      message: "Voice error: Recording is empty",
      variant: "error",
    });
  });
});
