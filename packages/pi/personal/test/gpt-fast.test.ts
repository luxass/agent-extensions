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
    stream: (data: unknown) => emit("provider_stream_event", { ...model, model: model.id, data }),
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
  const { ctx, emit, stream, request } = setup(crow, true);
  expect(request()).toMatchObject({ service_tier: "priority" });
  expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("gpt-fast", "⚡ Fast");
  stream({ type: "response.completed", response: { service_tier: tier } });
  expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("gpt-fast", "⚡ Fast");
  await emit("fast", "status");
  expect(ctx.ui.notify).toHaveBeenLastCalledWith(
    expect.stringContaining(tier ?? "did not report"),
    "info",
  );
  expect(request()).toMatchObject({ service_tier: "priority" });
});

it("estimates streaming speed, then uses output tokens minus reasoning over the visible stream", () => {
  using now = vi.spyOn(performance, "now").mockReturnValue(0);
  const { ctx, stream, request } = setup(openai, true);
  request();
  const chunk = { type: "response.output_text.delta", delta: "a".repeat(80) };
  stream(chunk);
  now.mockReturnValue(100);
  stream(chunk);
  expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("gpt-fast", "⚡ Fast");
  now.mockReturnValue(1000);
  stream(chunk);
  expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("gpt-fast", "⚡ Fast · ~60 tok/s");

  now.mockReturnValue(1400);
  stream({
    type: "response.completed",
    response: {
      service_tier: "default",
      usage: { output_tokens: 96, output_tokens_details: { reasoning_tokens: 20 } },
    },
  });
  expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("gpt-fast", "⚡ Fast · 76 tok/s");
  request();
  expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("gpt-fast", "⚡ Fast");
});

it("keeps the estimate if usage is missing and clears it on a retry", () => {
  using now = vi.spyOn(performance, "now").mockReturnValue(0);
  const { ctx, stream } = setup(crow, true);
  const chunk = { type: "response.function_call_arguments.delta", delta: "a".repeat(40) };
  stream(chunk);
  now.mockReturnValue(500);
  stream(chunk);
  expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("gpt-fast", "⚡ Fast · ~40 tok/s");
  stream({ type: "response.created" });
  expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("gpt-fast", "⚡ Fast");
  stream(chunk);
  now.mockReturnValue(1500);
  stream(chunk);
  stream({ type: "response.completed", response: {} });
  expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("gpt-fast", "⚡ Fast · ~20 tok/s");
});

it.each([
  { ...openai, provider: "other" },
  { ...openai, api: "openai-completions" },
  { ...crow, id: "not-gpt" },
])("pauses on unsupported models and ignores late reports: $provider/$id", (other) => {
  const { ctx, emit, request, stream } = setup(openai, true);
  ctx.model = other;
  emit("model_select");
  expect(request({ ...payload, model: other.id })).toBeUndefined();
  expect(ctx.ui.setStatus).toHaveBeenLastCalledWith("gpt-fast", undefined);
  ctx.ui.setStatus.mockClear();
  stream({ type: "response.completed", response: { service_tier: "priority" } });
  expect(ctx.ui.setStatus).not.toHaveBeenCalled();
});
