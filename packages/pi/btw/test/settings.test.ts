import { describe, expect, it } from "vitest";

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
  it("unset uses the main chat's model and thinking level", () => {
    expect(select(undefined)).toStrictEqual({
      model: MAIN_MODEL,
      thinkingLevel: "medium",
      warnings: [],
    });
    expect(select({ tools: ["read"] }).model).toStrictEqual(MAIN_MODEL);
  });

  it("unset with no main model leaves the choice to Pi", () => {
    expect(select(undefined, { ...DEFAULTS, mainModel: undefined })).toStrictEqual({
      model: undefined,
      thinkingLevel: "medium",
      warnings: [],
    });
  });

  it("provider/modelId selects that model", () => {
    expect(select({ model: "openai/gpt-side" })).toStrictEqual({
      model: SIDE_MODEL,
      thinkingLevel: "medium",
      warnings: [],
    });
  });

  it("the provider ends at the first slash, so model ids can contain slashes", () => {
    expect(select({ model: "openrouter/qwen/qwen3-coder" }).model).toBe(SLASHED_MODEL);
  });

  it("an unknown model warns and falls back to the main chat's model", () => {
    expect(select({ model: "openai/gpt-9" })).toStrictEqual({
      model: MAIN_MODEL,
      thinkingLevel: "medium",
      warnings: ["Ignoring btw.model, no such model: openai/gpt-9"],
    });
  });

  it("a model whose provider has no credentials warns and falls back", () => {
    expect(fakeModelRegistry.find("google", "gemini-no-auth")).toBe(NO_AUTH_MODEL);
    expect(select({ model: "google/gemini-no-auth" })).toStrictEqual({
      model: MAIN_MODEL,
      thinkingLevel: "medium",
      warnings: ["Ignoring btw.model, provider has no credentials: google/gemini-no-auth"],
    });
  });

  it("a value that is not provider/modelId warns and falls back", () => {
    for (const [value, shown] of [
      ["gpt-side", "gpt-side"],
      ["openai/", "openai/"],
      ["/gpt-side", "/gpt-side"],
      [42, "42"],
      [{ provider: "openai" }, '{"provider":"openai"}'],
    ] as const) {
      expect(select({ model: value })).toStrictEqual({
        model: MAIN_MODEL,
        thinkingLevel: "medium",
        warnings: [`Ignoring btw.model, expected "provider/modelId": ${shown}`],
      });
    }
  });
});

describe("btw.thinking", () => {
  it("a valid level replaces the main chat's level", () => {
    expect(select({ thinking: "high" })).toStrictEqual({
      model: MAIN_MODEL,
      thinkingLevel: "high",
      warnings: [],
    });
    expect(select({ thinking: "off" }).thinkingLevel).toBe("off");
  });

  it("an invalid level warns and keeps the main chat's level", () => {
    expect(select({ thinking: "huge" })).toStrictEqual({
      model: MAIN_MODEL,
      thinkingLevel: "medium",
      warnings: [
        "Ignoring btw.thinking, expected one of off, minimal, low, medium, high, xhigh, max: huge",
      ],
    });
    expect(select({ thinking: true }).warnings).toStrictEqual([
      "Ignoring btw.thinking, expected one of off, minimal, low, medium, high, xhigh, max: true",
    ]);
  });

  it("a model without thinking support turns thinking off, as Pi does", () => {
    expect(select({ model: "openai/gpt-plain", thinking: "high" })).toStrictEqual({
      model: PLAIN_MODEL,
      thinkingLevel: "off",
      warnings: [],
    });
    expect(select({ model: "openai/gpt-plain" }).thinkingLevel).toBe("off");
  });

  it("a level the model lacks is clamped to one it supports", () => {
    // Without a thinkingLevelMap entry, Pi treats xhigh as unsupported and clamps down to high.
    expect(select({ thinking: "xhigh" }).thinkingLevel).toBe("high");
  });

  it("both settings can be invalid at once", () => {
    expect(select({ model: "nope", thinking: "nope" }).warnings).toStrictEqual([
      'Ignoring btw.model, expected "provider/modelId": nope',
      "Ignoring btw.thinking, expected one of off, minimal, low, medium, high, xhigh, max: nope",
    ]);
  });
});
