import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import type { ProviderConfig } from "@earendil-works/pi-coding-agent";

import kev from "../src/relay/kev.ts";

const originalUrl = process.env.KEV_BASE_URL;

afterEach(() => {
  if (originalUrl === undefined) {
    delete process.env.KEV_BASE_URL;
  } else {
    process.env.KEV_BASE_URL = originalUrl;
  }
});

function loadKev() {
  const providers = new Map<string, ProviderConfig>();
  kev({
    registerProvider(id, config?: ProviderConfig) {
      assert.ok(typeof id === "string" && config);
      providers.set(id, config);
    },
  });
  return providers;
}

test("Kev stays disabled without a configured endpoint", () => {
  delete process.env.KEV_BASE_URL;
  assert.equal(loadKev().size, 0);
});

test("Kev registers a text classifier without replacing TypeSafe", () => {
  process.env.KEV_BASE_URL = "https://kev.example.com/v1";
  const providers = loadKev();
  assert.deepEqual([...providers.keys()], ["kev"]);
  const config = providers.get("kev");
  assert.equal(config?.baseUrl, process.env.KEV_BASE_URL);
  assert.equal(config?.apiKey, "$KEV_API_KEY");
  const model = config?.models?.[0];
  assert.equal(model?.type, "classifier");
  assert.equal(model.id, "kev-latest");
  assert.deepEqual(model.input, ["text"]);
  assert.equal(model.api, "typesafe-system-one");
  assert.equal(typeof config.classifiers?.[model.api]?.classify, "function");
});

test("Kev rejects plaintext endpoints and credentials in the URL", () => {
  for (const url of ["http://kev.example.com/v1", "https://key@kev.example.com/v1"]) {
    process.env.KEV_BASE_URL = url;
    assert.throws(loadKev, /KEV_BASE_URL/);
  }
});
