import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { CLIPROXYAPI_CODEX_API } from "./relay/crow/codex-stream.ts";
import { resolveIdentity } from "./relay/crow/lib.ts";

const OUTPUT_DELTAS = new Set([
  "response.output_text.delta",
  "response.function_call_arguments.delta",
  "response.custom_tool_call_input.delta",
  "response.refusal.delta",
]);

function visibleTokens(response: unknown): number | undefined {
  if (!response || typeof response !== "object" || !("usage" in response)) return undefined;
  const usage = response.usage;
  if (!usage || typeof usage !== "object" || !("output_tokens" in usage)) return undefined;
  const details = "output_tokens_details" in usage ? usage.output_tokens_details : undefined;
  const reasoning =
    details && typeof details === "object" && "reasoning_tokens" in details
      ? details.reasoning_tokens
      : 0;
  if (typeof usage.output_tokens !== "number" || typeof reasoning !== "number") return undefined;
  const tokens = usage.output_tokens - reasoning;
  return Number.isSafeInteger(tokens) && tokens > 0 ? tokens : undefined;
}

function reportedTier(response: unknown): string {
  if (typeof response !== "object" || !response || !("service_tier" in response)) {
    return "unreported";
  }
  const tier = response.service_tier;
  return typeof tier === "string" && /^[a-z_-]{1,32}$/.test(tier) ? tier : "unreported";
}

export default function gptFastMode(pi: ExtensionAPI): void {
  const crow = resolveIdentity().providerId;
  let enabled = false;
  let lastTier: string | undefined;
  let stream: { first: number; last: number; refreshed: number; characters: number } | undefined;

  function supportsFastMode(model: ExtensionContext["model"]): boolean {
    if (!model?.id.startsWith("gpt-")) return false;
    return (
      (model.provider === "openai" && model.api === "openai-responses") ||
      (model.provider === crow && model.api === CLIPROXYAPI_CODEX_API)
    );
  }

  function updateFooter(ctx: ExtensionContext, rate?: string): void {
    if (!ctx.hasUI) return;
    const active = enabled && supportsFastMode(ctx.model);
    const label = rate ? `⚡ Fast · ${rate} tok/s` : "⚡ Fast";
    ctx.ui.setStatus("gpt-fast", active ? label : undefined);
  }

  function resetStream(ctx: ExtensionContext): void {
    stream = undefined;
    updateFooter(ctx);
  }

  function showRate(ctx: ExtensionContext, tokens?: number): void {
    if (!stream) return;
    const elapsed = stream.last - stream.first;
    if (elapsed < 500) return;
    // Pi estimates four characters per token until the provider sends usage.
    const rate = Math.round(((tokens ?? stream.characters / 4) * 1000) / elapsed);
    updateFooter(ctx, `${tokens === undefined ? "~" : ""}${rate}`);
    stream.refreshed = stream.last;
  }

  function describeFastMode(ctx: ExtensionContext): string {
    if (!enabled) return "Fast mode is off.";
    if (!supportsFastMode(ctx.model)) return "Fast mode is paused for this model.";
    if (!lastTier) return "Fast mode requests priority processing. It can cost more.";
    if (lastTier === "unreported")
      return "Fast mode requested priority. The provider did not report a tier.";
    return `Fast mode requested priority. The provider reported ${lastTier}.`;
  }

  pi.registerFlag("fast", {
    description: "Request priority for GPT models on OpenAI or Crow (can cost more)",
    type: "boolean",
    default: false,
  });

  pi.on("session_start", (_event, ctx) => {
    enabled = pi.getFlag("fast") === true;
    lastTier = undefined;
    resetStream(ctx);
  });
  pi.on("model_select", (_event, ctx) => {
    lastTier = undefined;
    resetStream(ctx);
  });

  pi.registerCommand("fast", {
    description: "Toggle GPT priority processing: /fast [on|off|status]",
    handler: async (args, ctx) => {
      const option = args.trim();
      if (option !== "" && option !== "on" && option !== "off" && option !== "status") {
        ctx.ui.notify("Usage: /fast [on|off|status]", "warning");
        return;
      }
      if (option !== "status") {
        const next = option === "on" || (option === "" && !enabled);
        if (next && !supportsFastMode(ctx.model)) {
          ctx.ui.notify("Fast mode requires a GPT model on OpenAI or Crow.", "warning");
          return;
        }
        if (enabled !== next) {
          enabled = next;
          lastTier = undefined;
          resetStream(ctx);
        }
      }
      ctx.ui.notify(describeFastMode(ctx), "info");
    },
  });

  pi.on("before_provider_request", ({ payload }, ctx) => {
    if (!enabled || !supportsFastMode(ctx.model)) return undefined;
    if (typeof payload !== "object" || !payload || !("model" in payload)) return undefined;
    if (payload.model !== ctx.model?.id || !("input" in payload)) return undefined;
    resetStream(ctx);
    return { ...payload, service_tier: "priority" };
  });

  pi.on("provider_stream_event", ({ provider, api, model, data }, ctx) => {
    if (!enabled || typeof data !== "object" || !data || !("type" in data)) return;
    const current = ctx.model;
    if (!current || provider !== current.provider || api !== current.api || model !== current.id)
      return;
    if (!supportsFastMode(current)) return;
    if (data.type === "response.created" && stream) resetStream(ctx);
    // Pi forwards raw events before the Codex adapter normalizes the final response.
    if (
      (data.type === "response.completed" ||
        data.type === "response.incomplete" ||
        data.type === "response.done") &&
      "response" in data
    ) {
      lastTier = reportedTier(data.response);
      showRate(ctx, visibleTokens(data.response));
      stream = undefined;
      return;
    }
    if (!ctx.hasUI || typeof data.type !== "string" || !OUTPUT_DELTAS.has(data.type)) return;
    if (!("delta" in data) || typeof data.delta !== "string" || !data.delta) return;
    const now = performance.now();
    stream ??= { first: now, last: now, refreshed: now, characters: 0 };
    stream.last = now;
    stream.characters += data.delta.length;
    if (now - stream.refreshed >= 500) showRate(ctx);
  });
}
