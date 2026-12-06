import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { getBtwModel, type BtwModelDefaults } from "../src/settings.ts";
import {
  fakeModelRegistry,
  MAIN_MODEL,
  NO_AUTH_MODEL,
  PLAIN_MODEL,
  SIDE_MODEL,
  SLASHED_MODEL,
} from "./fake-pi.ts";

const DEFAULTS: BtwModelDefaults = {
  mainModel: MAIN_MODEL,
  mainThinkingLevel: "medium",
  modelRegistry: fakeModelRegistry,
};

function select(btw: Record<string, unknown> | undefined, defaults = DEFAULTS) {
  return getBtwModel({ btw }, defaults);
}

describe("btw.model", () => {
  test("unset uses the main chat's model and thinking level", () => {
    assert.deepEqual(select(undefined), {
      model: MAIN_MODEL,
      thinkingLevel: "medium",
      warnings: [],
    });
    assert.deepEqual(select({ tools: ["read"] }).model, MAIN_MODEL);
  });

  test("unset with no main model leaves the choice to Pi", () => {
    assert.deepEqual(select(undefined, { ...DEFAULTS, mainModel: undefined }), {
      model: undefined,
      thinkingLevel: "medium",
      warnings: [],
    });
  });

  test("provider/modelId selects that model", () => {
    assert.deepEqual(select({ model: "openai/gpt-side" }), {
      model: SIDE_MODEL,
      thinkingLevel: "medium",
      warnings: [],
    });
  });

  test("the provider ends at the first slash, so model ids can contain slashes", () => {
    assert.equal(select({ model: "openrouter/qwen/qwen3-coder" }).model, SLASHED_MODEL);
  });

  test("an unknown model warns and falls back to the main chat's model", () => {
    assert.deepEqual(select({ model: "openai/gpt-9" }), {
      model: MAIN_MODEL,
      thinkingLevel: "medium",
      warnings: ["Ignoring btw.model, no such model: openai/gpt-9"],
    });
  });

  test("a model whose provider has no credentials warns and falls back", () => {
    assert.equal(fakeModelRegistry.find("google", "gemini-no-auth"), NO_AUTH_MODEL);
    assert.deepEqual(select({ model: "google/gemini-no-auth" }), {
      model: MAIN_MODEL,
      thinkingLevel: "medium",
      warnings: ["Ignoring btw.model, provider has no credentials: google/gemini-no-auth"],
    });
  });

  test("a value that is not provider/modelId warns and falls back", () => {
    for (const [value, shown] of [
      ["gpt-side", "gpt-side"],
      ["openai/", "openai/"],
      ["/gpt-side", "/gpt-side"],
      [42, "42"],
      [{ provider: "openai" }, '{"provider":"openai"}'],
    ] as const) {
      assert.deepEqual(select({ model: value }), {
        model: MAIN_MODEL,
        thinkingLevel: "medium",
        warnings: [`Ignoring btw.model, expected "provider/modelId": ${shown}`],
      });
    }
  });
});

describe("btw.thinking", () => {
  test("a valid level replaces the main chat's level", () => {
    assert.deepEqual(select({ thinking: "high" }), {
      model: MAIN_MODEL,
      thinkingLevel: "high",
      warnings: [],
    });
    assert.equal(select({ thinking: "off" }).thinkingLevel, "off");
  });

  test("an invalid level warns and keeps the main chat's level", () => {
    assert.deepEqual(select({ thinking: "huge" }), {
      model: MAIN_MODEL,
      thinkingLevel: "medium",
      warnings: [
        "Ignoring btw.thinking, expected one of off, minimal, low, medium, high, xhigh, max: huge",
      ],
    });
    assert.deepEqual(select({ thinking: true }).warnings, [
      "Ignoring btw.thinking, expected one of off, minimal, low, medium, high, xhigh, max: true",
    ]);
  });

  test("a model without thinking support turns thinking off, as Pi does", () => {
    assert.deepEqual(select({ model: "openai/gpt-plain", thinking: "high" }), {
      model: PLAIN_MODEL,
      thinkingLevel: "off",
      warnings: [],
    });
    assert.equal(select({ model: "openai/gpt-plain" }).thinkingLevel, "off");
  });

  test("a level the model lacks is clamped to one it supports", () => {
    // Without a thinkingLevelMap entry, Pi treats xhigh as unsupported and clamps down to high.
    assert.equal(select({ thinking: "xhigh" }).thinkingLevel, "high");
  });

  test("both settings can be invalid at once", () => {
    assert.deepEqual(select({ model: "nope", thinking: "nope" }).warnings, [
      'Ignoring btw.model, expected "provider/modelId": nope',
      "Ignoring btw.thinking, expected one of off, minimal, low, medium, high, xhigh, max: nope",
    ]);
  });
});
