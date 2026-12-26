import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";

import gptFastMode from "../src/gpt-fast.ts";
import { resolveIdentity } from "../src/relay/crow/lib.ts";

const openai = { id: "gpt-6.3-astra", provider: "openai", api: "openai-responses" };
const crow = {
  ...openai,
  provider: resolveIdentity().providerId,
  api: "cliproxyapi-codex-responses",
};
const payload = { model: openai.id, input: [], reasoning: { effort: "high" } };

type Handler = (event: unknown, ctx: unknown) => unknown;

function setup(model = openai, flag = false) {
  const handlers = new Map<string, Handler>();
  const ui = { setStatus: vi.fn(), notify: vi.fn() };
  const ctx = { model, ui, hasUI: true };
  gptFastMode({
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerCommand: (name: string, options: { handler: Handler }) =>
      handlers.set(name, options.handler),
    registerFlag: vi.fn(),
    getFlag: (name: string) => name === "fast" && flag,
  } as unknown as ExtensionAPI);

  function emit(name: string, event?: unknown) {
    const handler = handlers.get(name);
    if (!handler) throw new Error(`Missing handler: ${name}`);
    return handler(event, ctx);
  }
  emit("session_start");
  return {
    ctx,
    emit,
    request: (body: unknown = payload) => emit("before_provider_request", { payload: body }),
    complete: (tier?: string) =>
      emit("provider_stream_event", {
        provider: model.provider,
        api: model.api,
        model: model.id,
        data: { type: "response.completed", response: { service_tier: tier } },
      }),
  };
}

it.each([openai, crow])(
  "opts in to priority without changing reasoning on $provider",
  async (model) => {
    const { emit, request } = setup(model);
    expect(request()).toBeUndefined();
    await emit("fast", "on");
    expect(request()).toEqual({ ...payload, service_tier: "priority" });
    expect(payload).not.toHaveProperty("service_tier");
    expect(request({ ...payload, model: "gpt-other" })).toBeUndefined();
    expect(request({ model: model.id, messages: [] })).toBeUndefined();
    await emit("fast", "off");
    expect(request()).toBeUndefined();
    await emit("fast", "");
    emit("session_start");
    expect(request()).toBeUndefined();
  },
);

it.each(["priority", "default", undefined])("shows the reported tier: %s", async (tier) => {
  const { ctx, emit, complete, request } = setup(crow, true);
  expect(request()).toMatchObject({ service_tier: "priority" });
  expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("gpt-fast", "fast requested");
  complete(tier);
  expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("gpt-fast", `fast: ${tier ?? "unreported"}`);
  await emit("fast", "status");
  expect(ctx.ui.notify).toHaveBeenLastCalledWith(
    expect.stringContaining(tier ?? "did not report"),
    "info",
  );
  expect(request()).toMatchObject({ service_tier: "priority" });
});

it.each([
  { ...openai, provider: "other" },
  { ...openai, api: "openai-completions" },
  { ...crow, id: "not-gpt" },
])("pauses on unsupported models and ignores late reports: $provider/$id", (other) => {
  const { ctx, emit, request, complete } = setup(openai, true);
  ctx.model = other;
  emit("model_select");
  expect(request({ ...payload, model: other.id })).toBeUndefined();
  expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("gpt-fast", undefined);
  ctx.ui.setStatus.mockClear();
  complete("priority");
  expect(ctx.ui.setStatus).not.toHaveBeenCalled();
});
