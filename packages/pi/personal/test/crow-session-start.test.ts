import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate, setTimeout } from "node:timers/promises";

import type {
  ExtensionAPI,
  ExtensionContext,
  ProviderConfig,
  SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import crow from "../src/relay/crow/index.ts";
import { createExtensionEvents } from "./fake-host.ts";

type RefreshResult = { aborted: boolean; errors: Map<string, Error> };
type RefreshModels = NonNullable<ProviderConfig["refreshModels"]>;

let agentDir: string;

beforeAll(() => {
  agentDir = mkdtempSync(join(tmpdir(), "crow-session-start-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("CLIPROXYAPI_BASE_URL", "http://127.0.0.1:9");
  vi.stubEnv("CLIPROXYAPI_API_KEY", "test-key");
  vi.stubEnv("PI_OFFLINE", undefined);
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(agentDir, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const neverSettles = () => new Promise<RefreshResult>(() => {});

async function loadCrow(refreshModels = neverSettles) {
  const { on, emit } = createExtensionEvents();
  const providers = new Map<string, ProviderConfig>();
  const refresh = vi.fn(refreshModels);
  const pi = {
    on,
    registerProvider(id: string, config: ProviderConfig) {
      providers.set(id, config);
    },
    unregisterProvider(id: string) {
      providers.delete(id);
    },
    registerCommand() {},
  };
  await crow(pi as unknown as ExtensionAPI);

  function context(mode: ExtensionContext["mode"]) {
    return {
      mode,
      hasUI: mode === "tui",
      cwd: agentDir,
      isProjectTrusted: () => false,
      modelRegistry: { refresh },
    } as unknown as ExtensionContext;
  }

  return {
    refresh,
    refreshModels(refreshContext: Parameters<RefreshModels>[0]) {
      const config = providers.get("crow");
      if (!config?.refreshModels) throw new Error("crow did not register refreshModels.");
      return config.refreshModels(refreshContext);
    },
    startSession(reason: SessionStartEvent["reason"], mode: ExtensionContext["mode"]) {
      const started = emit({ type: "session_start", reason }, context(mode));
      return Promise.race([started.then(() => "settled"), setTimeout(0, "pending")]);
    },
    shutdown: () => emit({ type: "session_shutdown", reason: "quit" }, context("tui")),
  };
}

function captureRefreshWarnings() {
  const lines: string[] = [];
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  });
  return () =>
    lines
      .filter((line) => line.includes("failed to refresh models"))
      .map((line) => (JSON.parse(line) as { message: string }).message);
}

describe("crow session_start", () => {
  const refreshOptions = { allowNetwork: true, providers: ["crow"] };

  it.each(["new", "resume", "fork", "reload"] as const)(
    "does not wait for the model refresh on %s",
    async (reason) => {
      const host = await loadCrow();
      expect(await host.startSession(reason, "tui")).toBe("settled");
      expect(host.refresh).toHaveBeenCalledExactlyOnceWith(refreshOptions);
      await host.shutdown();
    },
  );

  it("refreshes in the background on startup without Pi's interactive refresh", async () => {
    for (const mode of ["print", "json", "rpc"] as const) {
      const host = await loadCrow();
      expect(await host.startSession("startup", mode), mode).toBe("settled");
      expect(host.refresh, mode).toHaveBeenCalledExactlyOnceWith(refreshOptions);
      await host.shutdown();
    }
  });

  it("leaves the refresh to Pi after an interactive startup", async () => {
    const host = await loadCrow();
    expect(await host.startSession("startup", "tui")).toBe("settled");
    expect(host.refresh).not.toHaveBeenCalled();
    await host.shutdown();
  });

  it("refreshes on an interactive startup when Pi is offline", async () => {
    process.env.PI_OFFLINE = "1";
    try {
      const host = await loadCrow();
      expect(await host.startSession("startup", "tui")).toBe("settled");
      expect(host.refresh).toHaveBeenCalledExactlyOnceWith(refreshOptions);
      await host.shutdown();
    } finally {
      delete process.env.PI_OFFLINE;
    }
  });

  it("still reports a failed refresh", async () => {
    let resolveRefresh!: (result: RefreshResult) => void;
    const host = await loadCrow(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    const warnings = captureRefreshWarnings();

    expect(await host.startSession("new", "tui")).toBe("settled");
    resolveRefresh({ aborted: false, errors: new Map([["crow", new Error("proxy is down")]]) });
    await setImmediate();

    expect(warnings()).toStrictEqual([
      "failed to refresh models (proxy is down); keeping Pi's stored catalog.",
    ]);
    await host.shutdown();
  });

  it("reports a failure of Pi's first refresh after an interactive startup", async () => {
    const host = await loadCrow();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("connection refused"));

    await host.startSession("startup", "tui");
    const warnings = captureRefreshWarnings();
    const refreshContext = {
      allowNetwork: true,
      signal: new AbortController().signal,
      stored: undefined,
      publish: async () => true,
    } as unknown as Parameters<RefreshModels>[0];

    await expect(host.refreshModels(refreshContext)).rejects.toThrow(/connection refused/);
    expect(warnings()).toStrictEqual([
      "failed to refresh models (connection refused); keeping Pi's stored catalog.",
    ]);

    // Later refreshes report their own failures, as the model selector does.
    await expect(host.refreshModels(refreshContext)).rejects.toThrow(/connection refused/);
    expect(warnings()).toHaveLength(1);
    await host.shutdown();
  });
});
