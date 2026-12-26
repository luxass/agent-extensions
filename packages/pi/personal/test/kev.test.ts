import { fileURLToPath } from "node:url";

import { createModels, InMemoryCredentialStore, type Provider } from "@earendil-works/pi-ai";
import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";

import kev from "../src/relay/kev.ts";

it("Pi's extension loader registers Kev as a native classifier", async () => {
  const entry = fileURLToPath(new URL("../src/relay/kev.ts", import.meta.url));
  const { errors, runtime } = await discoverAndLoadExtensions(
    [entry],
    import.meta.dirname,
    import.meta.dirname,
  );
  expect(errors).toStrictEqual([]);
  const [registration] = runtime.pendingNativeProviderRegistrations;
  expect(registration?.provider.id).toBe("kev");
  expect(typeof registration?.provider.classify).toBe("function");
});

function loadKev(env: Record<string, string> = {}) {
  const models = createModels({
    credentials: new InMemoryCredentialStore(),
    authContext: { env: async (name) => env[name], fileExists: async () => false },
  });
  kev({
    registerProvider(provider: Provider | string) {
      if (typeof provider === "string") throw new TypeError(`Not a native provider: ${provider}`);
      models.setProvider(provider);
    },
  });
  return models;
}

it("Kev offers login without environment variables and only exposes a text classifier", async () => {
  const models = loadKev();
  expect(await models.checkAuth("kev")).toBeUndefined();
  const model = models.getModelOfType("classifier", "kev", "kev-latest");
  if (!model) expect.fail("Missing model");
  expect(model.input).toStrictEqual(["text"]);
  expect(model.api).toBe("typesafe-system-one");
  expect(models.getAllModels("kev")).toStrictEqual([model]);
  expect(models.getModels("kev")).toStrictEqual([]);

  const credential = await models.login("kev", "api_key", {
    prompt: async ({ type }) =>
      type === "text" ? "https://kev.example.com" : "!op read 'op://Private/Kev/token'",
    notify() {},
  });
  expect(credential).toStrictEqual({
    type: "api_key",
    key: "!op read 'op://Private/Kev/token'",
    env: { KEV_BASE_URL: "https://kev.example.com/v1" },
  });
  await models.logout("kev");
  expect(await models.checkAuth("kev")).toBeUndefined();
});

it("the stored endpoint and key take precedence over ambient settings", async () => {
  const models = loadKev({ KEV_BASE_URL: "https://other.example.com/v1/", KEV_API_KEY: "ambient" });
  expect((await models.getAuth("kev"))?.auth.apiKey).toBe("ambient");
  await models.login("kev", "api_key", {
    prompt: async ({ type }) => (type === "text" ? "https://kev.example.com/api/v1/" : "saved"),
    notify() {},
  });
  const auth = await models.getAuth("kev");
  expect(auth?.env?.KEV_BASE_URL).toBe("https://kev.example.com/api/v1");
  expect(auth?.auth.apiKey).toBe("saved");
});

it("invalid endpoints fail before requesting the key", async () => {
  for (const url of ["http://kev.example.com/v1", "https://key@kev.example.com/v1"]) {
    const models = loadKev();
    const prompt = vi.fn(async () => url);
    const login = models.login("kev", "api_key", { prompt, notify() {} });
    await expect(login, url).rejects.toThrow(/HTTPS API base/);
    expect(prompt, url).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "text" }));
    expect(await models.checkAuth("kev"), url).toBeUndefined();
  }
});
