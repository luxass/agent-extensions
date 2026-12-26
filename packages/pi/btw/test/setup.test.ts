import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Provider } from "@earendil-works/pi-ai";
import type {
  AgentSession,
  CreateAgentSessionOptions,
  CreateAgentSessionResult,
  ModelRuntime,
  ResourceLoader,
} from "@earendil-works/pi-coding-agent";
import { afterAll, expect, it, vi } from "vitest";

import {
  createSideSession,
  createSideSessionSetup,
  type SideSessionOptions,
  type SideSessionSdk,
  type SideSessionSetup,
} from "../src/session.ts";
import type { BtwToolName } from "../src/settings.ts";
import { SIDE_MODEL } from "./fake-pi.ts";

// Pi reads models.json and auth.json from the agent directory.
const agentDir = mkdtempSync(join(tmpdir(), "pi-btw-agent-"));
vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(agentDir, { recursive: true, force: true });
});

type ProviderConfig = NonNullable<
  ReturnType<SideSessionOptions["ctx"]["modelRegistry"]["getRegisteredProviderConfig"]>
>;

/** A model runtime that records the providers copied into it. */
interface FakeRuntime {
  native: Provider[];
  configs: [string, ProviderConfig][];
}

/** A Pi SDK that counts loader reloads and runtime creations instead of doing them. */
function countingSdk() {
  const counts = { reloads: 0, runtimes: 0 };
  const created: CreateAgentSessionOptions[] = [];
  let failNextReload = false;
  const sdk: SideSessionSdk = {
    async loadResources() {
      counts.reloads += 1;
      if (failNextReload) {
        failNextReload = false;
        throw new Error("Could not read resources");
      }
      return { id: counts.reloads } as unknown as ResourceLoader;
    },
    async createModelRuntime() {
      counts.runtimes += 1;
      const runtime: FakeRuntime = { native: [], configs: [] };
      return {
        ...runtime,
        registerNativeProvider: (provider: Provider) => runtime.native.push(provider),
        registerProvider: (providerId: string, config: ProviderConfig) =>
          runtime.configs.push([providerId, config]),
      } as unknown as ModelRuntime;
    },
    async createAgentSession(options) {
      created.push(options);
      return { session: {} as AgentSession } as CreateAgentSessionResult;
    },
  };
  return {
    sdk,
    counts,
    created,
    failNextReload: () => {
      failNextReload = true;
    },
  };
}

/** The main chat's registry, with providers that tests register and remove. */
function fakeRegistry() {
  const native = new Map<string, Provider>();
  const configs = new Map<string, ProviderConfig>();
  const registry = {
    getRegisteredProviderIds: () => [...new Set([...configs.keys(), ...native.keys()])],
    getRegisteredNativeProvider: (providerId: string) => native.get(providerId),
    getRegisteredProviderConfig: (providerId: string) => configs.get(providerId),
  };
  return { registry, native, configs };
}

function runtimeOf(options: CreateAgentSessionOptions | undefined): FakeRuntime {
  if (!options) expect.fail("Missing options");
  return options.modelRuntime as unknown as FakeRuntime;
}

function openSide(
  setup: SideSessionSetup,
  sdk: SideSessionSdk,
  registry: ReturnType<typeof fakeRegistry>["registry"],
  { cwd = "/project", tools = ["read"] }: { cwd?: string; tools?: BtwToolName[] } = {},
) {
  const ctx = {
    cwd,
    sessionManager: { getBranch: () => [] },
    modelRegistry: registry,
  } as unknown as SideSessionOptions["ctx"];
  return createSideSession({
    ctx,
    model: SIDE_MODEL,
    thinkingLevel: "low",
    thread: [],
    tools,
    setup,
    sdk,
  });
}

it("opening /btw again reuses the resource loader and model runtime", async () => {
  const { sdk, counts, created } = countingSdk();
  const { registry, configs } = fakeRegistry();
  configs.set("proxy", { baseUrl: "https://proxy.example" });
  const setup = createSideSessionSetup();

  await openSide(setup, sdk, registry);
  await openSide(setup, sdk, registry);
  await openSide(setup, sdk, registry);

  expect(counts).toStrictEqual({ reloads: 1, runtimes: 1 });
  expect(created[2]?.resourceLoader).toBe(created[0]?.resourceLoader);
  expect(created[2]?.modelRuntime).toBe(created[0]?.modelRuntime);
  expect(runtimeOf(created[0]).configs).toStrictEqual([["proxy", configs.get("proxy")]]);
});

it("without a setup cache every side session loads again", async () => {
  const { sdk, counts } = countingSdk();
  const { registry } = fakeRegistry();
  const ctx = {
    cwd: "/project",
    sessionManager: { getBranch: () => [] },
    modelRegistry: registry,
  } as unknown as SideSessionOptions["ctx"];

  for (let index = 0; index < 2; index += 1) {
    await createSideSession({
      ctx,
      model: SIDE_MODEL,
      thinkingLevel: "low",
      thread: [],
      tools: [],
      sdk,
    });
  }

  expect(counts).toStrictEqual({ reloads: 2, runtimes: 2 });
});

it("another cwd or other tools get their own resource loader", async () => {
  const { sdk, counts } = countingSdk();
  const { registry } = fakeRegistry();
  const setup = createSideSessionSetup();

  await openSide(setup, sdk, registry);
  await openSide(setup, sdk, registry, { cwd: "/other" });
  // The side prompt names the enabled tools.
  await openSide(setup, sdk, registry, { tools: ["read", "bash"] });
  await openSide(setup, sdk, registry);

  expect(counts).toStrictEqual({ reloads: 3, runtimes: 1 });
});

it("providers registered or removed in the main chat get a new model runtime", async () => {
  const { sdk, counts, created } = countingSdk();
  const { registry, native, configs } = fakeRegistry();
  const setup = createSideSessionSetup();
  await openSide(setup, sdk, registry);

  const local = { id: "local" } as Provider;
  native.set("local", local);
  await openSide(setup, sdk, registry);
  expect(counts.runtimes).toBe(2);
  expect(runtimeOf(created[1]).native).toStrictEqual([local]);

  // Registering the same provider id again replaces its config.
  configs.set("proxy", { baseUrl: "https://one.example" });
  await openSide(setup, sdk, registry);
  configs.set("proxy", { baseUrl: "https://two.example" });
  await openSide(setup, sdk, registry);
  expect(counts.runtimes).toBe(4);
  expect(runtimeOf(created[3]).configs).toStrictEqual([["proxy", configs.get("proxy")]]);

  native.delete("local");
  await openSide(setup, sdk, registry);
  expect(counts.runtimes).toBe(5);
  expect(runtimeOf(created[4]).native).toStrictEqual([]);

  await openSide(setup, sdk, registry);
  expect(counts.runtimes).toBe(5);
});

it("changes to models.json or auth.json get a new model runtime", async () => {
  const { sdk, counts } = countingSdk();
  const { registry } = fakeRegistry();
  const setup = createSideSessionSetup();
  await openSide(setup, sdk, registry);

  writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }));
  await openSide(setup, sdk, registry);
  expect(counts.runtimes).toBe(2);

  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({ proxy: { type: "api_key" } }));
  await openSide(setup, sdk, registry);
  expect(counts.runtimes).toBe(3);

  rmSync(join(agentDir, "models.json"));
  await openSide(setup, sdk, registry);
  expect(counts.runtimes).toBe(4);

  await openSide(setup, sdk, registry);
  expect(counts).toStrictEqual({ reloads: 1, runtimes: 4 });
});

it("clear drops the cached loader and runtime", async () => {
  const { sdk, counts } = countingSdk();
  const { registry } = fakeRegistry();
  const setup = createSideSessionSetup();

  await openSide(setup, sdk, registry);
  setup.clear();
  await openSide(setup, sdk, registry);

  expect(counts).toStrictEqual({ reloads: 2, runtimes: 2 });
});

it("a failed resource load is tried again on the next opening", async () => {
  const { sdk, counts, failNextReload } = countingSdk();
  const { registry } = fakeRegistry();
  const setup = createSideSessionSetup();

  failNextReload();
  await expect(openSide(setup, sdk, registry)).rejects.toThrow(/Could not read resources/);
  await openSide(setup, sdk, registry);
  await openSide(setup, sdk, registry);

  expect(counts.reloads).toBe(2);
});
