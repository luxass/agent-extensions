import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { InMemoryCredentialStore, type Provider } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSessionEvent,
  type CompactionSettings,
  type ExtensionFactory,
  type RetrySettings,
} from "@earendil-works/pi-coding-agent";

import { scriptedProvider, type ScriptedProvider } from "./scripted-provider.ts";
import { collectToolResults, type TestPiRun } from "./session-events.ts";

export interface TestPiOptions {
  extensions?: readonly ExtensionFactory[];
  /** Omit for commands that must not send a model request. */
  provider?: ScriptedProvider;
  retry?: RetrySettings;
  compaction?: CompactionSettings;
}

async function createTestModelRuntime(provider: Provider) {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  // An empty credential store does not exclude keys from the environment. Keep
  // the restriction on this runtime, not on process.env or a global registry.
  const getAuth = runtime.getAuth.bind(runtime);
  runtime.getAuth = async (target, options) => {
    const id = typeof target === "string" ? target : target.provider;
    if (runtime.getProvider(id) !== provider) throw new Error(`Unscripted provider: ${id}`);
    return getAuth(id, options);
  };
  const refresh = runtime.refresh.bind(runtime);
  runtime.refresh = (options) => refresh({ ...options, allowNetwork: false });
  runtime.registerNativeProvider(provider);
  return runtime;
}

/**
 * Run extension factories in a fresh headless Pi session. Prompts share history
 * but each result contains only events from that prompt.
 */
export async function createTestPi(options: TestPiOptions = {}) {
  const script = (options.provider ?? scriptedProvider([])).connect();
  await using setup = new AsyncDisposableStack();
  const root = await mkdtemp(join(tmpdir(), "pi-test-"));
  setup.defer(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  await mkdir(cwd);
  await mkdir(agentDir);

  const settingsManager = SettingsManager.inMemory({
    retry: options.retry ?? { enabled: false },
    compaction: options.compaction ?? { enabled: false },
    cacheWarming: "off",
  });
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    extensionFactories: [...(options.extensions ?? [])],
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();
  const { errors } = resourceLoader.getExtensions();
  if (errors.length) {
    throw new Error(errors.map(({ path, error }) => `Cannot load ${path}: ${error}`).join("\n"));
  }

  const { session } = await createAgentSession({
    cwd,
    agentDir,
    settingsManager,
    sessionManager: SessionManager.inMemory(cwd),
    resourceLoader,
    modelRuntime: await createTestModelRuntime(script.provider),
    model: script.model,
    noTools: "builtin",
  });
  setup.defer(() => session.dispose());

  let events: AgentSessionEvent[] | undefined;
  const errorsFromHooks: Error[] = [];
  function checkHooks() {
    const error = errorsFromHooks.shift();
    if (error) throw error;
  }
  setup.defer(session.subscribe((event) => events?.push(event)));
  setup.defer(
    session.extensionRunner.onError(({ extensionPath, event, error }) => {
      errorsFromHooks.push(new Error(`${extensionPath} (${event}): ${error}`));
    }),
  );
  // Register cleanup before binding: a failing session_start can leave work running.
  setup.defer(async () => {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    checkHooks();
  });
  let preflight: Promise<void> | undefined;
  setup.defer(async () => {
    // During input hooks Pi still reports idle. An abort then would miss the run.
    if (session.isIdle) await preflight;
    await session.abort();
  });
  await session.bindExtensions({ mode: "print" });
  checkHooks();

  const resources = setup.move();
  async function dispose() {
    if (resources.disposed) return;
    await resources.disposeAsync();
    script.verify();
  }

  return {
    session,
    async prompt(text: string): Promise<TestPiRun> {
      if (resources.disposed) throw new Error("This Pi session is closed");
      if (events) throw new Error("Wait for the current Pi prompt to finish");
      events = [];
      let ready!: () => void;
      preflight = new Promise<void>((resolve) => {
        ready = resolve;
      });
      try {
        await session.prompt(text, { preflightResult: () => ready() });
        await session.waitForIdle();
        checkHooks();
        for (const event of events) {
          if (event.type === "message_end" && event.message.role === "assistant") {
            script.checkResponse(event.message);
          }
        }
        return { events, toolResults: collectToolResults(events) };
      } finally {
        ready();
        preflight = undefined;
        events = undefined;
      }
    },
    dispose,
    [Symbol.asyncDispose]: dispose,
  };
}
