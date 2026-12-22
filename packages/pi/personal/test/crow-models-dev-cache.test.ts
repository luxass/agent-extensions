import assert from "node:assert/strict";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, mock, test } from "node:test";

import {
  fetchModelsDevCostMap,
  matchModelCost,
  MODELS_DEV_CACHE_TTL_MS,
  MODELS_DEV_RETRY_BASE_MS,
} from "../src/relay/crow/lib.ts";
import type * as CrowLib from "../src/relay/crow/lib.ts";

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
  mock.method(globalThis, "fetch", () => {
    fetchCalls += 1;
    return respond();
  });
}

beforeEach(() => {
  agentDir = fs.mkdtempSync(join(tmpdir(), "crow-models-dev-"));
  cachePath = join(agentDir, "tmp", "models-dev-cache.json");
  cacheReads = 0;
  fetchCalls = 0;

  mock.method(fsPromises, "readFile", (...args: Parameters<typeof fsPromises.readFile>) => {
    if (args[0] === cachePath) cacheReads += 1;
    return readFileUncounted(...args);
  });
  mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
    if (args[0] === cachePath) cacheReads += 1;
    return readFileSyncUncounted(...args);
  });
  // Point the named exports that lib.ts imports at the mocks.
  syncBuiltinESMExports();
  mockFetch(() => Promise.reject(new Error("unexpected models.dev fetch")));
});

afterEach(() => {
  mock.restoreAll();
  mock.timers.reset();
  syncBuiltinESMExports();
  fs.rmSync(agentDir, { recursive: true, force: true });
});

describe("models.dev cost cache", () => {
  test("reads a fresh cache once and reuses it until the file changes", async () => {
    writeCache({ timestamp: Date.now(), costOnly: true, providers: modelsDevPayload() });

    for (let call = 0; call < 3; call++) {
      const catalog = await fetchModelsDevCostMap(agentDir);
      assert.equal(matchModelCost("gpt-5", catalog).input, 1.25);
    }
    assert.equal(cacheReads, 1);
    assert.equal(fetchCalls, 0);

    writeCache({ timestamp: Date.now(), costOnly: true, providers: modelsDevPayload(2.5) });
    const changed = await fetchModelsDevCostMap(agentDir);
    assert.equal(matchModelCost("gpt-5", changed).input, 2.5);
    assert.equal(cacheReads, 2);
  });

  test("keeps the parsed cache when the module is loaded again, as /reload does", async () => {
    writeCache({ timestamp: Date.now(), costOnly: true, providers: modelsDevPayload() });
    await fetchModelsDevCostMap(agentDir);

    const reloaded = (await import(
      `../src/relay/crow/lib.ts?reload=${Date.now()}`
    )) as typeof CrowLib;
    const catalog = await reloaded.fetchModelsDevCostMap(agentDir);

    assert.equal(reloaded.matchModelCost("gpt-5", catalog).input, 1.25);
    assert.equal(cacheReads, 1);
  });

  test("reads a full cache from older versions and rewrites it with costs only", async () => {
    const timestamp = Date.now() - 1000;
    writeCache({ timestamp, providers: modelsDevPayload() });

    const catalog = await fetchModelsDevCostMap(agentDir);

    assert.deepEqual(matchModelCost("gpt-5", catalog), {
      input: 1.25,
      output: 10,
      cacheRead: 0.125,
      cacheWrite: 0,
    });
    assert.deepEqual(matchModelCost("claude-sonnet-9", catalog), {
      input: 3,
      output: 15,
      cacheRead: 0.3,
      cacheWrite: 3.75,
      tiers: [
        { input: 6, output: 22.5, cacheRead: 0.3, cacheWrite: 3.75, inputTokensAbove: 200000 },
      ],
    });
    assert.equal(fetchCalls, 0);

    const rewritten = readCache();
    assert.equal(rewritten.timestamp, timestamp);
    assert.equal(rewritten.costOnly, true);
    assert.deepEqual(rewritten.providers, {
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
    assert.deepEqual(
      matchModelCost("claude-sonnet-9", again),
      matchModelCost("claude-sonnet-9", catalog),
    );
    assert.equal(cacheReads, 1);
  });

  test("stores only costs after fetching models.dev", async () => {
    mockFetch(async () => Response.json(modelsDevPayload()));

    const catalog = await fetchModelsDevCostMap(agentDir);

    assert.equal(fetchCalls, 1);
    assert.equal(matchModelCost("gpt-5", catalog).input, 1.25);
    const written = readCache();
    assert.equal(written.costOnly, true);
    assert.deepEqual(Object.keys(written.providers), ["openai", "anthropic"]);
    assert.deepEqual(written.providers.openai, {
      models: { "gpt-5": { cost: { input: 1.25, output: 10, cache_read: 0.125 } } },
    });

    // The file just written is not read back.
    await fetchModelsDevCostMap(agentDir);
    assert.equal(cacheReads, 0);
    assert.equal(fetchCalls, 1);
  });

  test("waits longer after each failed fetch and keeps the stale prices meanwhile", async () => {
    mock.timers.enable({ apis: ["Date"], now: 1_000_000_000_000 });
    writeCache({
      timestamp: Date.now() - MODELS_DEV_CACHE_TTL_MS - 1,
      costOnly: true,
      providers: modelsDevPayload(),
    });
    mockFetch(() => Promise.reject(new Error("offline")));

    const stale = await fetchModelsDevCostMap(agentDir);
    assert.equal(matchModelCost("gpt-5", stale).input, 1.25);
    assert.equal(fetchCalls, 1);

    // Within the first wait, no request is made.
    mock.timers.tick(MODELS_DEV_RETRY_BASE_MS - 1);
    assert.equal(matchModelCost("gpt-5", await fetchModelsDevCostMap(agentDir)).input, 1.25);
    assert.equal(fetchCalls, 1);

    mock.timers.tick(1);
    await fetchModelsDevCostMap(agentDir);
    assert.equal(fetchCalls, 2);

    // The second failure doubles the wait.
    mock.timers.tick(MODELS_DEV_RETRY_BASE_MS);
    await fetchModelsDevCostMap(agentDir);
    assert.equal(fetchCalls, 2);
    mock.timers.tick(MODELS_DEV_RETRY_BASE_MS);
    mockFetch(async () => Response.json(modelsDevPayload(2.5)));
    const fresh = await fetchModelsDevCostMap(agentDir);
    assert.equal(fetchCalls, 3);
    assert.equal(matchModelCost("gpt-5", fresh).input, 2.5);
  });

  test("a failed fetch without any cache backs off too", async () => {
    mockFetch(async () => new Response("unavailable", { status: 503 }));

    const empty = await fetchModelsDevCostMap(agentDir);
    await fetchModelsDevCostMap(agentDir);

    assert.equal(empty.exact.size, 0);
    assert.equal(fetchCalls, 1);
  });

  test("a cancelled refresh does not count as a failed fetch", async () => {
    const controller = new AbortController();
    mockFetch(() => {
      controller.abort();
      return Promise.reject(new DOMException("aborted", "AbortError"));
    });
    await fetchModelsDevCostMap(agentDir, false, controller.signal);

    mockFetch(async () => Response.json(modelsDevPayload()));
    const catalog = await fetchModelsDevCostMap(agentDir);

    assert.equal(fetchCalls, 2);
    assert.equal(matchModelCost("gpt-5", catalog).input, 1.25);
  });
});
