import {
  discoverLocalModels,
  type createTranscriber,
  type RecordedAudio,
  type Transcriber,
  type TranscriptionProfile,
} from "@luxass/agent-voice";

/**
 * Keeps one transcriber, so a local GGUF model loads once instead of on every dictation.
 * agent-voice keeps a local model loaded until `dispose()` and asks hosts to dispose
 * on profile changes and shutdown.
 */
export interface TranscriberCache {
  /**
   * Start loading the profile's transcriber without waiting. A load error is not reported
   * here; the next `transcribe()` for the profile loads again and reports it.
   */
  warm: (profile: TranscriptionProfile) => void;
  /**
   * Transcribe with the profile's transcriber, loading it first if the cache holds another
   * profile or nothing. The host runs one transcription at a time.
   */
  transcribe: (audio: RecordedAudio, profile: TranscriptionProfile) => Promise<string>;
  /** Dispose the cached transcriber unless it was loaded for `profile`. */
  keepOnly: (profile: TranscriptionProfile | undefined) => void;
  /**
   * Dispose the cached transcriber and stop caching. A transcription that is running keeps
   * its transcriber until it finishes; later ones load a transcriber and dispose it after use.
   */
  dispose: () => void;
}

interface Entry {
  key: string;
  transcriber: Promise<Transcriber>;
  /** Transcriptions using the entry. A retired entry is disposed when this reaches zero. */
  users: number;
  retired: boolean;
  disposed: boolean;
}

/**
 * A local profile without a model uses the first discovered model. Resolve it here, so
 * the cache loads again when that model changes.
 */
function resolveProfile(profile: TranscriptionProfile): TranscriptionProfile {
  if (profile.type !== "local" || profile.model != null) return { ...profile };
  return { ...profile, model: discoverLocalModels()[0] };
}

/**
 * Create a cache that builds transcribers with `create`, usually agent-voice's
 * `createTranscriber`.
 */
export function createTranscriberCache(create: typeof createTranscriber): TranscriberCache {
  let current: Entry | undefined;
  let closed = false;

  function disposeWhenUnused(entry: Entry): void {
    if (!entry.retired || entry.users > 0 || entry.disposed) return;
    entry.disposed = true;
    entry.transcriber.then(
      (transcriber) => transcriber.dispose(),
      // A failed load has nothing to dispose; the transcription that awaited it reports the error.
      () => undefined,
    );
  }

  function retire(entry: Entry): void {
    if (current === entry) current = undefined;
    entry.retired = true;
    disposeWhenUnused(entry);
  }

  function load(profile: TranscriptionProfile): Entry {
    const resolved = resolveProfile(profile);
    const key = JSON.stringify(resolved);
    if (current?.key === key) return current;
    if (current) retire(current);

    const entry: Entry = {
      key,
      transcriber: create(resolved),
      users: 0,
      retired: closed,
      disposed: false,
    };
    // Forget a failed load, so the next dictation tries again.
    entry.transcriber.catch(() => {
      if (current === entry) current = undefined;
    });
    if (!closed) current = entry;
    return entry;
  }

  return {
    warm(profile) {
      if (!closed) load(profile);
    },

    async transcribe(audio, profile) {
      // agent-voice's transcribe() rejects an empty recording before loading a model.
      if (audio.pcm.length === 0) throw new Error("Recording is empty");
      const entry = load(profile);
      entry.users += 1;
      try {
        const transcriber = await entry.transcriber;
        return await transcriber.transcribe(audio);
      } finally {
        entry.users -= 1;
        disposeWhenUnused(entry);
      }
    },

    keepOnly(profile) {
      if (!current) return;
      if (profile == null || current.key !== JSON.stringify(resolveProfile(profile))) {
        retire(current);
      }
    },

    dispose() {
      closed = true;
      if (current) retire(current);
    },
  };
}
