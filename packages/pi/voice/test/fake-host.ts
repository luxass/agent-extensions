import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type {
  DoctorCheck,
  RecordedAudio,
  Recorder,
  Transcriber,
  TranscriptionProfile,
  VoiceSettings,
} from "@luxass/agent-voice";
import { vi } from "vitest";

import { createVoiceExtension, type VoiceDependencies } from "../src/index.ts";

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

/** A notification shown with `ctx.ui.notify`. */
export interface Notification {
  message: string;
  type: string | undefined;
}

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
type Command = Parameters<ExtensionAPI["registerCommand"]>[1];

/** The parts of Pi that /voice uses. Everything the extension shows is recorded. */
export interface FakeHost {
  transcribers: FakeTranscribers;
  recorder: ReturnType<typeof createFakeRecorder>;
  notifications: Notification[];
  /** Texts passed to `ctx.ui.pasteToEditor`. */
  pasted: string[];
  /** Answers for the next `select`, `input`, and `confirm` dialogs, in order. */
  answers: (string | boolean | undefined)[];
  /** Run `/voice <args>`. */
  command: (args: string) => Promise<void>;
  /** Run the extension's `session_shutdown` handler. */
  shutdown: () => Promise<void>;
}

let hosts = 0;

/**
 * Load the voice extension with fake agent-voice functions. Requirement checks always pass.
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
  const handlers = new Map<string, Handler[]>();

  const host: FakeHost = {
    transcribers,
    recorder,
    notifications: [],
    pasted: [],
    answers: [],
    async command(args) {
      const command = commands.get("voice");
      if (!command) throw new Error("The extension did not register /voice.");
      await command.handler(args, ctx);
    },
    async shutdown() {
      for (const handler of handlers.get("session_shutdown") ?? []) {
        await handler({ type: "session_shutdown", reason: "quit" }, ctx);
      }
    },
  };

  const ctx = {
    hasUI: true,
    ui: {
      setStatus() {},
      notify(message: string, type?: string) {
        host.notifications.push({ message, type });
      },
      pasteToEditor(text: string) {
        host.pasted.push(text);
      },
      select: async () => host.answers.shift(),
      input: async () => host.answers.shift(),
      confirm: async () => host.answers.shift() ?? false,
    },
  } as unknown as ExtensionCommandContext;

  const pi = {
    registerShortcut() {},
    registerCommand(name: string, options: Command) {
      commands.set(name, options);
    },
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
  } as unknown as ExtensionAPI;

  createVoiceExtension({
    createRecorder: async () => recorder,
    createTranscriber: transcribers.createTranscriber,
    runDoctor: async () => passed,
  })(pi);
  return host;
}

/** Record and stop once, as two presses of the shortcut do. */
export async function dictate(host: FakeHost): Promise<void> {
  await host.command("record");
  await host.command("record");
}

/** Let pending promise callbacks, such as a deferred dispose, run. */
export function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
