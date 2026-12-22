import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createModels, InMemoryCredentialStore, type Provider } from "@earendil-works/pi-ai";
import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";

import kev from "../src/relay/kev.ts";

test("Pi's extension loader registers Kev as a native classifier", async () => {
  const entry = fileURLToPath(new URL("../src/relay/kev.ts", import.meta.url));
  const { errors, runtime } = await discoverAndLoadExtensions(
    [entry],
    import.meta.dirname,
    import.meta.dirname,
  );
  assert.deepEqual(errors, []);
  const [registration] = runtime.pendingNativeProviderRegistrations;
  assert.equal(registration?.provider.id, "kev");
  assert.equal(typeof registration.provider.classify, "function");
});

function loadKev(env: Record<string, string> = {}) {
  const models = createModels({
    credentials: new InMemoryCredentialStore(),
    authContext: { env: async (name) => env[name], fileExists: async () => false },
  });
  kev({
    registerProvider(provider: Provider | string) {
      assert.ok(typeof provider !== "string");
      models.setProvider(provider);
    },
  });
  return models;
}

test("Kev offers login without environment variables and only exposes a text classifier", async () => {
  const models = loadKev();
  assert.equal(await models.checkAuth("kev"), undefined);
  const model = models.getModelOfType("classifier", "kev", "kev-latest");
  assert.ok(model);
  assert.deepEqual(model.input, ["text"]);
  assert.equal(model.api, "typesafe-system-one");
  assert.deepEqual(models.getModels("kev"), []);

  const credential = await models.login("kev", "api_key", {
    prompt: async ({ type }) =>
      type === "text" ? "https://kev.example.com" : "!op read 'op://Private/Kev/token'",
    notify() {},
  });
  assert.deepEqual(credential, {
    type: "api_key",
    key: "!op read 'op://Private/Kev/token'",
    env: { KEV_BASE_URL: "https://kev.example.com/v1" },
  });
  await models.logout("kev");
  assert.equal(await models.checkAuth("kev"), undefined);
});

test("the stored endpoint and key take precedence over ambient settings", async () => {
  const models = loadKev({ KEV_BASE_URL: "https://other.example.com/v1/", KEV_API_KEY: "ambient" });
  assert.equal((await models.getAuth("kev"))?.auth.apiKey, "ambient");
  await models.login("kev", "api_key", {
    prompt: async ({ type }) => (type === "text" ? "https://kev.example.com/api/v1/" : "saved"),
    notify() {},
  });
  const auth = await models.getAuth("kev");
  assert.equal(auth?.env?.KEV_BASE_URL, "https://kev.example.com/api/v1");
  assert.equal(auth?.auth.apiKey, "saved");
});

test("invalid endpoints fail before requesting the key", async () => {
  for (const url of ["http://kev.example.com/v1", "https://key@kev.example.com/v1"]) {
    const models = loadKev();
    await assert.rejects(
      models.login("kev", "api_key", {
        prompt: async ({ type }) => {
          assert.equal(type, "text");
          return url;
        },
        notify() {},
      }),
      /HTTPS API base/,
    );
    assert.equal(await models.checkAuth("kev"), undefined);
  }
});
