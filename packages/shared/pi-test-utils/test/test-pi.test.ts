import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  AgentSession,
  ExtensionRunner,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";

import { createTestPi, scriptedProvider } from "../src/index.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("runs only the supplied extension in print mode with no live model or ambient tools", async () => {
  vi.stubEnv("OPENAI_API_KEY", "test-key-not-for-the-model");
  const fetch = vi.fn(() => Promise.reject(new Error("Unexpected network request")));
  vi.stubGlobal("fetch", fetch);
  const provider = scriptedProvider(["Done."]);
  const modes: string[] = [];
  const extension: ExtensionFactory = (pi) => {
    pi.on("session_start", (_, ctx) => {
      modes.push(ctx.mode);
    });
  };
  await using pi = await createTestPi({ extensions: [extension], provider });
  expect(modes).toStrictEqual(["print"]);
  expect(pi.session.sessionManager.isPersisted()).toBe(false);
  expect(pi.session.settingsManager.getRetryEnabled()).toBe(false);
  expect(pi.session.autoCompactionEnabled).toBe(false);
  expect(pi.session.settingsManager.getCacheWarmingMode()).toBe("off");
  await expect(pi.session.modelRuntime.getAuth("openai")).rejects.toThrow("Unscripted provider");
  await pi.prompt("What can you do?");
  expect(provider.requests[0]?.tools).toStrictEqual([]);
  expect(JSON.stringify(provider.requests)).not.toContain("test-key-not-for-the-model");
  expect(fetch).not.toHaveBeenCalled();
});

it("concurrent sessions isolate their directories, scripts, and history", async () => {
  const a = scriptedProvider(["reply A"]);
  const b = scriptedProvider(["reply B"]);
  await using first = await createTestPi({ provider: a });
  await using second = await createTestPi({ provider: b });
  expect(first.session.sessionManager.getCwd()).not.toBe(second.session.sessionManager.getCwd());
  await expect(createTestPi({ provider: a })).rejects.toThrow(/new scripted provider/);
  await Promise.all([first.prompt("prompt A"), second.prompt("prompt B")]);
  for (const [pi, provider, own, other] of [
    [first, a, "A", "B"],
    [second, b, "B", "A"],
  ] as const) {
    expect(provider.requests).toHaveLength(1);
    const requests = JSON.stringify(provider.requests);
    expect(requests).toContain(`prompt ${own}`);
    expect(requests).not.toContain(`prompt ${other}`);
    expect(JSON.stringify(pi.session.messages)).toContain(`reply ${own}`);
    expect(JSON.stringify(pi.session.messages)).not.toContain(`reply ${other}`);
  }
});

it("aborts a pending reply, shuts down once, and removes the session directory", async () => {
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  const provider = scriptedProvider([
    () => {
      started();
      return new Promise<string>(() => {});
    },
  ]);
  const shutdown = vi.fn();
  const pi = await createTestPi({
    provider,
    extensions: [
      (api) => {
        api.on("session_shutdown", (event, ctx) => {
          shutdown(event.reason, ctx.isIdle(), existsSync(ctx.cwd));
        });
      },
    ],
  });
  const root = dirname(pi.session.sessionManager.getCwd());
  const running = pi.prompt("Wait.");
  await waiting;
  await expect(pi.prompt("Second.")).rejects.toThrow(/current Pi prompt/);
  await pi.dispose();
  await running;
  await pi.dispose();
  expect(shutdown).toHaveBeenCalledExactlyOnceWith("quit", true, true);
  expect(existsSync(root)).toBe(false);
  await expect(pi.prompt("Too late.")).rejects.toThrow(/closed/);
});

it("disposal during prompt preflight cannot leave a run behind", async () => {
  const pi = await createTestPi();
  const running = pi.prompt("Stop before requesting a reply.");
  await pi.dispose();
  await running;
  expect(pi.session.isIdle).toBe(true);
});

it("cleans up a failed factory before creating a session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-failed-load-"));
  try {
    vi.stubEnv("TMPDIR", directory);
    vi.stubEnv("TEMP", directory);
    vi.stubEnv("TMP", directory);
    await expect(
      createTestPi({
        extensions: [
          () => {
            throw new Error("factory failed");
          },
        ],
      }),
    ).rejects.toThrow(/Cannot load <inline:1>: factory failed/);
    expect(await readdir(directory)).toStrictEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(["session_start", "session_shutdown"] as const)(
  "cleans up listeners and directories after a failing %s",
  async (hook) => {
    // The spy below calls the original method with the session's own runner.
    // oxlint-disable-next-line typescript/unbound-method
    const onError = ExtensionRunner.prototype.onError;
    const unsubscribed = vi.fn();
    const removedErrorListener = vi.fn();
    vi.spyOn(AgentSession.prototype, "subscribe").mockReturnValue(unsubscribed);
    vi.spyOn(ExtensionRunner.prototype, "onError").mockImplementation(function (
      this: ExtensionRunner,
      listener,
    ) {
      const remove = onError.call(this, listener);
      return () => {
        remove();
        removedErrorListener();
      };
    });
    const dispose = vi.spyOn(AgentSession.prototype, "dispose");
    let root = "";
    const shutdown = vi.fn();
    const extension: ExtensionFactory = (api) => {
      api.on("session_start", (_, ctx) => {
        root = dirname(ctx.cwd);
        if (hook === "session_start") throw new Error("start failed");
      });
      api.on("session_shutdown", () => {
        shutdown();
        if (hook === "session_shutdown") throw new Error("shutdown failed");
      });
    };
    const setup = createTestPi({ extensions: [extension] });
    if (hook === "session_start") {
      await expect(setup).rejects.toThrow(/session_start.*start failed/);
    } else {
      await expect((await setup).dispose()).rejects.toThrow(/session_shutdown.*shutdown failed/);
    }
    expect(shutdown).toHaveBeenCalledOnce();
    expect(unsubscribed).toHaveBeenCalledOnce();
    expect(removedErrorListener).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(root).not.toBe("");
    expect(existsSync(root)).toBe(false);
  },
);

it("reports a command hook failure instead of silently consuming the command", async () => {
  await using pi = await createTestPi({
    extensions: [
      (api) => {
        api.registerCommand("broken", {
          handler: async () => {
            throw new Error("command failed");
          },
        });
      },
    ],
  });
  await expect(pi.prompt("/broken")).rejects.toThrow(/command:broken.*command failed/);
});
