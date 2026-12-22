import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, mock, test } from "node:test";

import type {
  ExtensionAPI,
  ExtensionContext,
  ProviderConfig,
  SessionStartEvent,
} from "@earendil-works/pi-coding-agent";

import crow from "../src/relay/crow/index.ts";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
type RefreshOptions = { allowNetwork?: boolean; providers?: string[] };
type RefreshResult = { aborted: boolean; errors: Map<string, Error> };
type RefreshModels = NonNullable<ProviderConfig["refreshModels"]>;

/** The parts of Pi that the crow extension uses at load and on session events. */
interface FakeCrowHost {
  /** Arguments of every `ctx.modelRegistry.refresh()` call. */
  refreshCalls: RefreshOptions[];
  /** Call the `refreshModels` that crow registered last for its provider. */
  refreshModels(context: Parameters<RefreshModels>[0]): ReturnType<RefreshModels>;
  /** Emit `session_start` and report whether every handler finished. */
  startSession(
    reason: SessionStartEvent["reason"],
    mode: ExtensionContext["mode"],
  ): Promise<"settled" | "pending">;
  shutdown(): Promise<void>;
}

let agentDir: string;
const savedEnv = { ...process.env };

before(() => {
  agentDir = mkdtempSync(join(tmpdir(), "crow-session-start-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
  process.env.CLIPROXYAPI_BASE_URL = "http://127.0.0.1:9";
  process.env.CLIPROXYAPI_API_KEY = "test-key";
  delete process.env.PI_OFFLINE;
});

after(() => {
  process.env = savedEnv;
  rmSync(agentDir, { recursive: true, force: true });
});

afterEach(() => {
  mock.restoreAll();
});

/**
 * Load crow into a fake host.
 *
 * @param refresh - What `ctx.modelRegistry.refresh()` returns.
 */
async function loadCrow(refresh: () => Promise<RefreshResult>): Promise<FakeCrowHost> {
  const handlers = new Map<string, Handler[]>();
  const providers = new Map<string, ProviderConfig>();
  const refreshCalls: RefreshOptions[] = [];

  const pi = {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    registerProvider(id: string, config: ProviderConfig) {
      providers.set(id, config);
    },
    unregisterProvider(id: string) {
      providers.delete(id);
    },
    registerCommand() {},
  };

  function context(mode: ExtensionContext["mode"]): ExtensionContext {
    return {
      mode,
      hasUI: mode === "tui",
      cwd: agentDir,
      isProjectTrusted: () => false,
      modelRegistry: {
        refresh(options: RefreshOptions) {
          refreshCalls.push(options);
          return refresh();
        },
      },
    } as unknown as ExtensionContext;
  }

  async function emit(event: string, payload: unknown, ctx: ExtensionContext): Promise<void> {
    for (const handler of handlers.get(event) ?? []) {
      await handler(payload, ctx);
    }
  }

  await crow(pi as unknown as ExtensionAPI);

  return {
    refreshCalls,
    refreshModels(refreshContext) {
      const config = providers.get("crow");
      if (!config?.refreshModels) throw new Error("crow did not register refreshModels.");
      return config.refreshModels(refreshContext);
    },
    async startSession(reason, mode) {
      const started = emit("session_start", { type: "session_start", reason }, context(mode));
      // Handlers that wait on nothing finish within a few turns of the event loop.
      const pending = new Promise<"pending">((resolve) => {
        setTimeout(() => resolve("pending"), 0);
      });
      return Promise.race([started.then(() => "settled" as const), pending]);
    },
    async shutdown() {
      await emit("session_shutdown", { type: "session_shutdown" }, context("tui"));
    },
  };
}

function captureStderr(): string[] {
  const lines: string[] = [];
  mock.method(process.stderr, "write", (chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  });
  return lines;
}

/** The messages of crow's "failed to refresh models" warnings. */
function refreshWarnings(lines: string[]): string[] {
  return lines
    .filter((line) => line.includes("failed to refresh models"))
    .map((line) => (JSON.parse(line) as { message: string }).message);
}

const neverSettles = () => new Promise<RefreshResult>(() => {});

describe("crow session_start", () => {
  for (const reason of ["new", "resume", "fork", "reload"] as const) {
    test(`does not wait for the model refresh on ${reason}`, async () => {
      const host = await loadCrow(neverSettles);

      assert.equal(await host.startSession(reason, "tui"), "settled");
      assert.deepEqual(host.refreshCalls, [{ allowNetwork: true, providers: ["crow"] }]);
      await host.shutdown();
    });
  }

  test("refreshes in the background on startup without Pi's interactive refresh", async () => {
    for (const mode of ["print", "json", "rpc"] as const) {
      const host = await loadCrow(neverSettles);

      assert.equal(await host.startSession("startup", mode), "settled");
      assert.deepEqual(host.refreshCalls, [{ allowNetwork: true, providers: ["crow"] }]);
      await host.shutdown();
    }
  });

  test("leaves the refresh to Pi after an interactive startup", async () => {
    const host = await loadCrow(neverSettles);

    assert.equal(await host.startSession("startup", "tui"), "settled");
    assert.deepEqual(host.refreshCalls, []);
    await host.shutdown();
  });

  test("refreshes on an interactive startup when Pi is offline", async () => {
    process.env.PI_OFFLINE = "1";
    try {
      const host = await loadCrow(neverSettles);

      assert.equal(await host.startSession("startup", "tui"), "settled");
      assert.equal(host.refreshCalls.length, 1);
      await host.shutdown();
    } finally {
      delete process.env.PI_OFFLINE;
    }
  });

  test("still reports a failed refresh", async () => {
    let resolveRefresh!: (result: RefreshResult) => void;
    const host = await loadCrow(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    const stderr = captureStderr();

    assert.equal(await host.startSession("new", "tui"), "settled");
    resolveRefresh({ aborted: false, errors: new Map([["crow", new Error("proxy is down")]]) });
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(refreshWarnings(stderr), [
      "failed to refresh models (proxy is down); keeping Pi's stored catalog.",
    ]);
    await host.shutdown();
  });

  test("reports a failure of Pi's first refresh after an interactive startup", async () => {
    const host = await loadCrow(neverSettles);
    mock.method(globalThis, "fetch", () => Promise.reject(new Error("connection refused")));

    await host.startSession("startup", "tui");
    const stderr = captureStderr();
    const refreshContext = {
      allowNetwork: true,
      signal: new AbortController().signal,
      stored: undefined,
      publish: async () => true,
    } as unknown as Parameters<RefreshModels>[0];

    await assert.rejects(host.refreshModels(refreshContext), /connection refused/);
    // Later refreshes report their own failures, as the model selector does.
    await assert.rejects(host.refreshModels(refreshContext), /connection refused/);

    assert.deepEqual(refreshWarnings(stderr), [
      "failed to refresh models (connection refused); keeping Pi's stored catalog.",
    ]);
    await host.shutdown();
  });
});
