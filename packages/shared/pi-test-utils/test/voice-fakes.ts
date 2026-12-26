import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";

import { onTestFinished, vi } from "vitest";

const SETTINGS = {
  activeProfile: "small",
  profiles: {
    small: { type: "local", model: "/models/small.gguf" },
    large: { type: "local", model: "/models/large.gguf" },
    remote: { type: "api", endpoint: "https://stt.example.com/v1", model: "whisper-1" },
  },
};

interface VoiceProfile {
  type: string;
  model?: string;
}

interface TranscriberState {
  loaded: VoiceProfile[];
  disposed: string[];
  loadError?: Error;
  transcribeGate?: Promise<void>;
}

/** Each host saves profile changes to its own temporary settings file. */
export function createVoiceFakes() {
  const directory = mkdtempSync(join(tmpdir(), "voice-"));
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });
  const settingsPath = join(directory, "voice-settings.json");
  writeFileSync(settingsPath, JSON.stringify(SETTINGS));
  vi.stubEnv("AGENT_VOICE_SETTINGS", settingsPath);

  const recorder = {
    empty: false,
    isRecording: false,
    async start() {
      this.isRecording = true;
    },
    async stop() {
      this.isRecording = false;
      return { sampleRate: 16_000 as const, pcm: new Float32Array(this.empty ? 0 : 16_000) };
    },
    async cancel() {
      this.isRecording = false;
    },
  };

  const transcribers: TranscriberState = { loaded: [], disposed: [] };
  const dependencies = {
    createRecorder: async () => recorder,
    runDoctor: async () => [{ id: "model" as const, ok: true, detail: "found" }],
    async createTranscriber(profile: VoiceProfile) {
      transcribers.loaded.push(profile);
      if (transcribers.loadError) throw transcribers.loadError;
      return {
        supportsStreaming: false,
        async transcribe() {
          await transcribers.transcribeGate;
          return `text from ${profile.model}`;
        },
        startStream: async () => undefined,
        dispose() {
          transcribers.disposed.push(profile.model ?? "auto");
        },
      };
    },
  };
  return { recorder, transcribers, dependencies };
}

interface DictationHost {
  command: (args: string) => Promise<void>;
  transcribers: TranscriberState;
}

export async function dictate(host: DictationHost): Promise<void> {
  await host.command("record");
  await host.command("record");
}

/** Start and stop recording, leaving the stop command waiting for the transcript. */
export async function holdTranscription(host: DictationHost) {
  let release!: () => void;
  host.transcribers.transcribeGate = new Promise<void>((resolve) => {
    release = resolve;
  });

  await host.command("record");
  const stopping = host.command("record");
  await setImmediate();
  return { release, stopping };
}
