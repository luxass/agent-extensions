import { statSync } from "node:fs";
import { join } from "node:path";

import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  ModelRuntime,
  SessionManager,
  type AgentSession,
  type AgentSessionEvent,
  type CreateAgentSessionOptions,
  type CreateAgentSessionResult,
  type ExtensionContext,
  type ResourceLoader,
} from "@earendil-works/pi-coding-agent";

import { DEFAULT_BTW_TOOLS, type BtwThinkingLevel, type BtwToolName } from "./settings.ts";

const SIDE_PROMPT =
  "The user is asking a side question (a 'btw') about the conversation above. The main agent keeps its own thread; handle the side question here. Answer directly and briefly.";

const SUMMARY_PROMPT =
  "Summarize this side conversation for the main agent. Keep decisions, findings, open questions, and next steps. Output only the summary.";

export interface Exchange {
  question: string;
  answer: AssistantMessage;
}

export interface ToolRow {
  id: string;
  name: string;
  detail: string;
  status: "running" | "done" | "error";
}

export interface BtwState {
  thread: Exchange[];
  pending?: { question: string; text: string; tools: ToolRow[]; error?: string };
  busy: boolean;
}

export function answerText(message: AssistantMessage): string {
  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}

type ToolDetailArgs = {
  pattern?: string;
  path?: string;
  command?: string;
};

function toolDetail({ args }: { args: ToolDetailArgs }): string {
  return args.pattern ?? args.path ?? args.command ?? "";
}

/**
 * Applies a side session event to the pending exchange. Returns whether the popover shows
 * something new, so events such as thinking deltas do not redraw it.
 */
export function trackSideEvent(pending: BtwState["pending"], event: AgentSessionEvent): boolean {
  if (pending == null) return false;
  if (event.type === "message_update" && event.message.role === "assistant") {
    const text = answerText(event.message);
    if (text === pending.text) return false;
    pending.text = text;
    return true;
  }
  if (event.type === "tool_execution_start") {
    pending.tools.push({
      id: event.toolCallId,
      name: event.toolName,
      detail: toolDetail(event),
      status: "running",
    });
    return true;
  }
  if (event.type === "tool_execution_end") {
    const row = pending.tools.find(({ id }) => id === event.toolCallId);
    const status = event.isError ? "error" : "done";
    if (row == null || row.status === status) return false;
    row.status = status;
    return true;
  }
  return false;
}

type ResourceLoaderOptions = ConstructorParameters<typeof DefaultResourceLoader>[0];

/** The Pi SDK calls that start a side session. Tests pass a fake. */
export interface SideSessionSdk {
  loadResources(options: ResourceLoaderOptions): Promise<ResourceLoader>;
  createModelRuntime(): Promise<ModelRuntime>;
  createAgentSession(options: CreateAgentSessionOptions): Promise<CreateAgentSessionResult>;
}

const PI_SDK: SideSessionSdk = {
  async loadResources(options) {
    const resourceLoader = new DefaultResourceLoader(options);
    await resourceLoader.reload();
    return resourceLoader;
  },
  createModelRuntime: () => ModelRuntime.create(),
  createAgentSession,
};

type ModelRegistryReader = Pick<
  ExtensionContext["modelRegistry"],
  "getRegisteredProviderIds" | "getRegisteredNativeProvider" | "getRegisteredProviderConfig"
>;

/** Files that ModelRuntime.create() reads from the agent directory. */
const MODEL_RUNTIME_FILES = ["models.json", "models-store.json", "auth.json"];

/** Changes when the file is written, created, or deleted. */
function fileStamp(path: string): string {
  try {
    const { mtimeMs, size } = statSync(path);
    return `${mtimeMs}:${size}`;
  } catch {
    return "missing";
  }
}

/** Each provider an extension registered in the main chat, as the registry's own objects. */
function providerRegistrations(registry: ModelRegistryReader): readonly unknown[] {
  return registry
    .getRegisteredProviderIds()
    .flatMap((providerId) => [
      providerId,
      registry.getRegisteredNativeProvider(providerId),
      registry.getRegisteredProviderConfig(providerId),
    ]);
}

function sameItems(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

/**
 * The resource loader and model runtime of earlier side sessions, kept so that opening /btw
 * again does not load them again. Clear it when the main session starts or shuts down.
 */
export interface SideSessionSetup {
  resourceLoader(options: ResourceLoaderOptions, sdk: SideSessionSdk): Promise<ResourceLoader>;
  modelRuntime(registry: ModelRegistryReader, sdk: SideSessionSdk): Promise<ModelRuntime>;
  clear(): void;
}

export function createSideSessionSetup(): SideSessionSetup {
  // One loader per cwd, agent directory, and side prompt, which depends on the enabled tools.
  const loaders = new Map<string, Promise<ResourceLoader>>();
  let runtime: { key: readonly unknown[]; runtime: Promise<ModelRuntime> } | undefined;

  return {
    resourceLoader(options, sdk) {
      // A loader without extensions is not changed by the side sessions that use it.
      const key = JSON.stringify([options.cwd, options.agentDir, options.appendSystemPrompt]);
      let loader = loaders.get(key);
      if (loader == null) {
        loader = sdk.loadResources(options);
        loaders.set(key, loader);
        loader.catch(() => {
          if (loaders.get(key) === loader) loaders.delete(key);
        });
      }
      return loader;
    },

    modelRuntime(registry, sdk) {
      // A fresh runtime reads the agent directory's files and copies the main chat's provider
      // registrations. Reuse one only while all of them are unchanged, so extensions that
      // register or remove providers later, and edits to models.json or auth.json, still apply.
      const agentDir = getAgentDir();
      const key = [
        agentDir,
        ...MODEL_RUNTIME_FILES.map((file) => fileStamp(join(agentDir, file))),
        ...providerRegistrations(registry),
      ];
      if (runtime != null && sameItems(runtime.key, key)) return runtime.runtime;

      const created = copyModelRuntime(registry, sdk);
      const entry = { key, runtime: created };
      runtime = entry;
      created.catch(() => {
        if (runtime === entry) runtime = undefined;
      });
      return created;
    },

    clear() {
      loaders.clear();
      runtime = undefined;
    },
  };
}

/** A setup that loads everything again for each side session. */
const NO_SETUP_CACHE: SideSessionSetup = {
  resourceLoader: (options, sdk) => sdk.loadResources(options),
  modelRuntime: copyModelRuntime,
  clear() {},
};

// A fresh SDK runtime only knows built-ins and models.json. Copy provider registrations
// without reloading their extensions, which would also enable unrelated tools and hooks.
async function copyModelRuntime(
  registry: ModelRegistryReader,
  sdk: SideSessionSdk,
): Promise<ModelRuntime> {
  const modelRuntime = await sdk.createModelRuntime();
  for (const providerId of registry.getRegisteredProviderIds()) {
    const provider = registry.getRegisteredNativeProvider(providerId);
    if (provider) modelRuntime.registerNativeProvider(provider);
    const config = registry.getRegisteredProviderConfig(providerId);
    if (config) modelRuntime.registerProvider(providerId, config);
  }
  return modelRuntime;
}

export interface SideSessionOptions {
  ctx: Pick<ExtensionContext, "cwd" | "sessionManager" | "modelRegistry">;
  /** The side thread's model. Undefined lets Pi pick one, as it does for a new session. */
  model: Model<Api> | undefined;
  thinkingLevel: BtwThinkingLevel;
  thread: readonly Exchange[];
  tools: readonly BtwToolName[];
  /** Reuses the loader and model runtime of earlier side sessions. */
  setup?: SideSessionSetup;
  sdk?: SideSessionSdk;
}

export async function createSideSession({
  ctx,
  model,
  thinkingLevel,
  thread,
  tools,
  setup = NO_SETUP_CACHE,
  sdk = PI_SDK,
}: SideSessionOptions): Promise<AgentSession> {
  const toolAccess =
    tools.length === 0
      ? "No tools are enabled in this side session."
      : `Your enabled tools are: ${tools.join(", ")}. ${
          tools.every((tool) => DEFAULT_BTW_TOOLS.includes(tool))
            ? "Your tools are read-only."
            : "Use tools only for actions requested in this side conversation."
        }`;
  const resourceLoader = await setup.resourceLoader(
    {
      cwd: ctx.cwd,
      agentDir: getAgentDir(),
      noExtensions: true,
      appendSystemPrompt: [
        `${SIDE_PROMPT} ${toolAccess} Do not assume tools from the main conversation are available here.`,
      ],
    },
    sdk,
  );

  // Seeding with the main branch keeps its system prompt in front, so the request shares the
  // main chat's prefix and Pi only appends a patch for SIDE_PROMPT and the configured tools.
  // A side model other than the main chat's has no cache for that prefix.
  const sessionManager = SessionManager.inMemory(
    ctx.cwd,
    undefined,
    ctx.sessionManager.getBranch(),
  );
  for (const { question, answer } of thread) {
    sessionManager.appendMessage({ role: "user", content: question, timestamp: answer.timestamp });
    sessionManager.appendMessage(answer);
  }

  const modelRuntime = await setup.modelRuntime(ctx.modelRegistry, sdk);

  const { session } = await sdk.createAgentSession({
    cwd: ctx.cwd,
    modelRuntime,
    model,
    thinkingLevel,
    tools: [...tools],
    resourceLoader,
    sessionManager,
  });
  return session;
}

/** Asks the side thread's model for a summary and reports its response before checking for errors. */
export async function summarize(
  ctx: Pick<ExtensionContext, "modelRegistry">,
  model: Model<Api>,
  thread: Exchange[],
  onResponse: (response: AssistantMessage) => void,
): Promise<string> {
  const transcript = thread
    .map(({ question, answer }) => `User: ${question}\n\nAssistant: ${answerText(answer)}`)
    .join("\n\n---\n\n");
  const response = await ctx.modelRegistry.complete(model, {
    systemPrompt: SUMMARY_PROMPT,
    messages: [{ role: "user", content: transcript, timestamp: Date.now() }],
  });
  onResponse(response);
  if (response.stopReason === "error" || response.stopReason === "aborted") {
    throw new Error(response.errorMessage ?? "Summary failed");
  }
  return answerText(response);
}
