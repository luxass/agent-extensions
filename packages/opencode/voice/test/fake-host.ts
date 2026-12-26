import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type {
  DoctorCheck,
  RecordedAudio,
  Recorder,
  Transcriber,
  TranscriptionProfile,
  VoiceSettings,
} from "@luxass/agent-voice";
import type { Context } from "@opencode/plugin/tui/plugin";
import { vi } from "vitest";

import { setupVoice, type VoiceDependencies } from "../src/voice.ts";

/** Two local profiles and an API profile, with "small" active. */
export const SETTINGS: VoiceSettings = {
  activeProfile: "small",
  profiles: {
    small: { type: "local", model: "/models/small.gguf" },
    large: { type: "local", model: "/models/large.gguf" },
    remote: { type: "api", endpoint: "https://stt.example.com/v1", model: "whisper-1" },
  },
};

/** A promise and the function that settles it, for holding a fake step until the test releases it. */
export interface Gate {
  promise: Promise<void>;
  open: () => void;
}

export function createGate(): Gate {
  let resolvePromise: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, open: () => resolvePromise?.() };
}

/**
 * A fake of agent-voice's createTranscriber that counts loads and disposals.
 * A transcript names the model that produced it.
 */
export interface FakeTranscribers {
  createTranscriber: VoiceDependencies["createTranscriber"];
  /** The profiles that createTranscriber() loaded, in order. */
  loaded: TranscriptionProfile[];
  /** The models of disposed transcribers, in order. */
  disposed: string[];
  /** While set, loads fail with this error. */
  loadError: Error | undefined;
  /** When set, transcribe() waits for it before returning. */
  transcribeGate: Gate | undefined;
}

export function createFakeTranscribers(): FakeTranscribers {
  const fake: FakeTranscribers = {
    loaded: [],
    disposed: [],
    loadError: undefined,
    transcribeGate: undefined,
    async createTranscriber(profile) {
      fake.loaded.push(profile);
      if (fake.loadError) throw fake.loadError;
      const transcriber: Transcriber = {
        supportsStreaming: false,
        async transcribe() {
          await fake.transcribeGate?.promise;
          return `text from ${profile.model}`;
        },
        startStream: async () => undefined,
        dispose() {
          fake.disposed.push(profile.model ?? "auto");
        },
      };
      return transcriber;
    },
  };
  return fake;
}

/** A recorder that returns one second of silence, or an empty recording when `empty` is set. */
export function createFakeRecorder(): Recorder & { empty: boolean } {
  let recording = false;
  return {
    empty: false,
    get isRecording() {
      return recording;
    },
    async start() {
      recording = true;
    },
    async stop(): Promise<RecordedAudio> {
      recording = false;
      return { sampleRate: 16_000, pcm: new Float32Array(this.empty ? 0 : 16_000) };
    },
    async cancel() {
      recording = false;
    },
  };
}

/** A toast shown with `ctx.ui.toast.show`. */
export interface Toast {
  message: string;
  variant: string | undefined;
}

interface Command {
  id: string;
  run: (args?: string) => Promise<void> | void;
}

/** The parts of OpenCode's TUI context that /voice uses. Everything the plugin shows is recorded. */
export interface FakeHost {
  transcribers: FakeTranscribers;
  recorder: ReturnType<typeof createFakeRecorder>;
  toasts: Toast[];
  /** Texts copied to the clipboard. */
  copied: string[];
  /** Answers for the next `select`, `prompt`, and `confirm` dialogs, in order. */
  answers: (string | boolean | undefined)[];
  /** Run `/voice <args>`. */
  command: (args: string) => Promise<void>;
  /** Run the cleanup that `setup()` returned, as OpenCode does when it unloads the plugin. */
  shutdown: () => Promise<void>;
}

let hosts = 0;

/**
 * Set up the voice plugin with fake agent-voice functions and clipboard. Requirement checks
 * always pass.
 *
 * @param directory - Where to write this host's settings file.
 */
export function createFakeHost(directory: string, settings: VoiceSettings = SETTINGS): FakeHost {
  hosts += 1;
  const settingsPath = join(directory, `voice-settings-${hosts}.json`);
  writeFileSync(settingsPath, JSON.stringify(settings));
  vi.stubEnv("AGENT_VOICE_SETTINGS", settingsPath);

  const transcribers = createFakeTranscribers();
  const recorder = createFakeRecorder();
  const passed: DoctorCheck[] = [{ id: "model", ok: true, detail: "found" }];
  const commands = new Map<string, Command>();

  const host: FakeHost = {
    transcribers,
    recorder,
    toasts: [],
    copied: [],
    answers: [],
    async command(args) {
      const command = commands.get("voice");
      if (!command) throw new Error("The plugin did not register /voice.");
      await command.run(args);
    },
    async shutdown() {
      await cleanup();
    },
  };

  const ctx = {
    options: {},
    storage: {
      memory: (_key: string, { initial }: { initial: { text: string } }) => {
        const state = { ...initial };
        return [state, (update: (draft: { text: string }) => void) => update(state)];
      },
    },
    keymap: {
      layer(build: () => { commands: Command[] }) {
        for (const command of build().commands) commands.set(command.id, command);
      },
    },
    ui: {
      slot() {},
      toast: {
        show({ message, variant }: Toast) {
          host.toasts.push({ message, variant });
        },
      },
      dialog: {
        select: async () => host.answers.shift(),
        prompt: async () => host.answers.shift(),
        confirm: async () => host.answers.shift() ?? false,
        alert: async () => undefined,
      },
    },
  } as unknown as Context;

  const cleanup = setupVoice(ctx, {
    createRecorder: async () => recorder,
    createTranscriber: transcribers.createTranscriber,
    runDoctor: async () => passed,
    copyToClipboard: async (text) => {
      host.copied.push(text);
    },
  });
  return host;
}

/** Record and stop once, as two presses of the keybind do. */
export async function dictate(host: FakeHost): Promise<void> {
  await host.command("record");
  await host.command("record");
}

/** Let pending promise callbacks, such as a deferred dispose, run. */
export function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
