import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  fetchModelsDevCostMap,
  matchModelCost,
  MODELS_DEV_CACHE_TTL_MS,
  MODELS_DEV_RETRY_BASE_MS,
} from "../src/relay/crow/lib.ts";

/** The models.dev cost of claude-sonnet-9 in the fixture, with a long-context tier. */
const claudeCost = {
  input: 3,
  output: 15,
  cache_read: 0.3,
  cache_write: 3.75,
  context_over_200k: { input: 6, output: 22.5 },
};

/** A models.dev payload with the extra fields crow does not read. */
function modelsDevPayload(gptInputPrice = 1.25): Record<string, unknown> {
  return {
    openai: {
      id: "openai",
      name: "OpenAI",
      env: ["OPENAI_API_KEY"],
      models: {
        "gpt-5": {
          id: "gpt-5",
          name: "GPT-5",
          description: "A long description that crow never reads.",
          limit: { context: 400000, output: 128000 },
          modalities: { input: ["text", "image"], output: ["text"] },
          cost: { input: gptInputPrice, output: 10, cache_read: 0.125 },
        },
        "gpt-unpriced": { id: "gpt-unpriced", name: "No price" },
      },
    },
    anthropic: {
      id: "anthropic",
      models: {
        "claude-sonnet-9": {
          id: "claude-sonnet-9",
          reasoning: true,
          cost: claudeCost,
        },
      },
    },
    "no-models": { id: "no-models", name: "Provider without models" },
  };
}

// Reads of the cache file through either API are counted, except the test's own.
const readFileUncounted = fsPromises.readFile;
const readFileSyncUncounted = fs.readFileSync;

let agentDir: string;
let cachePath: string;
let cacheReads: number;
let fetchCalls: number;

function writeCache(contents: unknown): void {
  fs.mkdirSync(join(agentDir, "tmp"), { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(contents), "utf8");
}

function readCache(): {
  timestamp: number;
  costOnly?: boolean;
  providers: Record<string, unknown>;
} {
  return JSON.parse(readFileSyncUncounted(cachePath, "utf8")) as ReturnType<typeof readCache>;
}

function mockFetch(respond: () => Promise<Response>): void {
  vi.spyOn(globalThis, "fetch").mockImplementation(() => {
    fetchCalls += 1;
    return respond();
  });
}

beforeEach(() => {
  agentDir = fs.mkdtempSync(join(tmpdir(), "crow-models-dev-"));
  cachePath = join(agentDir, "tmp", "models-dev-cache.json");
  cacheReads = 0;
  fetchCalls = 0;

  vi.spyOn(fsPromises, "readFile").mockImplementation(
    (...args: Parameters<typeof fsPromises.readFile>) => {
      if (args[0] === cachePath) cacheReads += 1;
      return readFileUncounted(...args);
    },
  );
  vi.spyOn(fs, "readFileSync").mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
    if (args[0] === cachePath) cacheReads += 1;
    return readFileSyncUncounted(...args);
  });
  // Point the named exports that lib.ts imports at the mocks.
  syncBuiltinESMExports();
  mockFetch(() => Promise.reject(new Error("unexpected models.dev fetch")));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  syncBuiltinESMExports();
  fs.rmSync(agentDir, { recursive: true, force: true });
});

describe("models.dev cost cache", () => {
  it("reads a fresh cache once and reuses it until the file changes", async () => {
    writeCache({ timestamp: Date.now(), costOnly: true, providers: modelsDevPayload() });

    for (let call = 0; call < 3; call++) {
      const catalog = await fetchModelsDevCostMap(agentDir);
      expect(matchModelCost("gpt-5", catalog).input).toBe(1.25);
    }
    expect(cacheReads).toBe(1);
    expect(fetchCalls).toBe(0);

    writeCache({ timestamp: Date.now(), costOnly: true, providers: modelsDevPayload(2.5) });
    const changed = await fetchModelsDevCostMap(agentDir);
    expect(matchModelCost("gpt-5", changed).input).toBe(2.5);
    expect(cacheReads).toBe(2);
  });

  it("keeps the parsed cache when the module is loaded again, as /reload does", async () => {
    writeCache({ timestamp: Date.now(), costOnly: true, providers: modelsDevPayload() });
    await fetchModelsDevCostMap(agentDir);

    vi.resetModules();
    const reloaded = await import("../src/relay/crow/lib.ts");
    expect(reloaded.fetchModelsDevCostMap).not.toBe(fetchModelsDevCostMap);
    const catalog = await reloaded.fetchModelsDevCostMap(agentDir);

    expect(reloaded.matchModelCost("gpt-5", catalog).input).toBe(1.25);
    expect(cacheReads).toBe(1);
  });

  it("reads a full cache from older versions and rewrites it with costs only", async () => {
    const timestamp = Date.now() - 1000;
    writeCache({ timestamp, providers: modelsDevPayload() });

    const catalog = await fetchModelsDevCostMap(agentDir);

    expect(matchModelCost("gpt-5", catalog)).toStrictEqual({
      input: 1.25,
      output: 10,
      cacheRead: 0.125,
      cacheWrite: 0,
    });
    expect(matchModelCost("claude-sonnet-9", catalog)).toStrictEqual({
      input: 3,
      output: 15,
      cacheRead: 0.3,
      cacheWrite: 3.75,
      tiers: [
        { input: 6, output: 22.5, cacheRead: 0.3, cacheWrite: 3.75, inputTokensAbove: 200000 },
      ],
    });
    expect(fetchCalls).toBe(0);

    const rewritten = readCache();
    expect(rewritten.timestamp).toBe(timestamp);
    expect(rewritten.costOnly).toBe(true);
    expect(rewritten.providers).toStrictEqual({
      openai: {
        models: { "gpt-5": { cost: { input: 1.25, output: 10, cache_read: 0.125 } } },
      },
      anthropic: {
        models: {
          "claude-sonnet-9": { cost: claudeCost },
        },
      },
    });

    // The rewritten cache gives the same prices and is not parsed again.
    const again = await fetchModelsDevCostMap(agentDir);
    expect(matchModelCost("claude-sonnet-9", again)).toStrictEqual(
      matchModelCost("claude-sonnet-9", catalog),
    );
    expect(cacheReads).toBe(1);
  });

  it("stores only costs after fetching models.dev", async () => {
    mockFetch(async () => Response.json(modelsDevPayload()));

    const catalog = await fetchModelsDevCostMap(agentDir);

    expect(fetchCalls).toBe(1);
    expect(matchModelCost("gpt-5", catalog).input).toBe(1.25);
    const written = readCache();
    expect(written.costOnly).toBe(true);
    expect(Object.keys(written.providers)).toStrictEqual(["openai", "anthropic"]);
    expect(written.providers.openai).toStrictEqual({
      models: { "gpt-5": { cost: { input: 1.25, output: 10, cache_read: 0.125 } } },
    });

    // The file just written is not read back.
    await fetchModelsDevCostMap(agentDir);
    expect(cacheReads).toBe(0);
    expect(fetchCalls).toBe(1);
  });

  it("waits longer after each failed fetch and keeps the stale prices meanwhile", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000_000_000 });
    writeCache({
      timestamp: Date.now() - MODELS_DEV_CACHE_TTL_MS - 1,
      costOnly: true,
      providers: modelsDevPayload(),
    });
    mockFetch(() => Promise.reject(new Error("offline")));

    const stale = await fetchModelsDevCostMap(agentDir);
    expect(matchModelCost("gpt-5", stale).input).toBe(1.25);
    expect(fetchCalls).toBe(1);

    // Within the first wait, no request is made.
    vi.advanceTimersByTime(MODELS_DEV_RETRY_BASE_MS - 1);
    expect(matchModelCost("gpt-5", await fetchModelsDevCostMap(agentDir)).input).toBe(1.25);
    expect(fetchCalls).toBe(1);

    vi.advanceTimersByTime(1);
    await fetchModelsDevCostMap(agentDir);
    expect(fetchCalls).toBe(2);

    // The second failure doubles the wait.
    vi.advanceTimersByTime(MODELS_DEV_RETRY_BASE_MS);
    await fetchModelsDevCostMap(agentDir);
    expect(fetchCalls).toBe(2);
    vi.advanceTimersByTime(MODELS_DEV_RETRY_BASE_MS);
    mockFetch(async () => Response.json(modelsDevPayload(2.5)));
    const fresh = await fetchModelsDevCostMap(agentDir);
    expect(fetchCalls).toBe(3);
    expect(matchModelCost("gpt-5", fresh).input).toBe(2.5);
  });

  it("a failed fetch without any cache backs off too", async () => {
    mockFetch(async () => new Response("unavailable", { status: 503 }));

    const empty = await fetchModelsDevCostMap(agentDir);
    await fetchModelsDevCostMap(agentDir);

    expect(empty.exact.size).toBe(0);
    expect(fetchCalls).toBe(1);
  });

  it("a cancelled refresh does not count as a failed fetch", async () => {
    const controller = new AbortController();
    mockFetch(() => {
      controller.abort();
      return Promise.reject(new DOMException("aborted", "AbortError"));
    });
    await fetchModelsDevCostMap(agentDir, false, controller.signal);

    mockFetch(async () => Response.json(modelsDevPayload()));
    const catalog = await fetchModelsDevCostMap(agentDir);

    expect(fetchCalls).toBe(2);
    expect(matchModelCost("gpt-5", catalog).input).toBe(1.25);
  });
});
