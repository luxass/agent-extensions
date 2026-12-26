import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { CLIPROXYAPI_CODEX_API } from "./relay/crow/codex-stream.ts";
import { resolveIdentity } from "./relay/crow/lib.ts";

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

  function supportsFastMode(model: ExtensionContext["model"]): boolean {
    if (!model?.id.startsWith("gpt-")) return false;
    return (
      (model.provider === "openai" && model.api === "openai-responses") ||
      (model.provider === crow && model.api === CLIPROXYAPI_CODEX_API)
    );
  }

  function updateFooter(ctx: ExtensionContext): void {
    if (!ctx.hasUI) return;
    const active = enabled && supportsFastMode(ctx.model);
    const label = lastTier ? `fast: ${lastTier}` : "fast requested";
    ctx.ui.setStatus("gpt-fast", active ? label : undefined);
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
    updateFooter(ctx);
  });
  pi.on("model_select", (_event, ctx) => {
    lastTier = undefined;
    updateFooter(ctx);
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
        if (enabled !== next) lastTier = undefined;
        enabled = next;
        updateFooter(ctx);
      }
      ctx.ui.notify(describeFastMode(ctx), "info");
    },
  });

  pi.on("before_provider_request", ({ payload }, ctx) => {
    if (!enabled || !supportsFastMode(ctx.model)) return undefined;
    if (typeof payload !== "object" || !payload || !("model" in payload)) return undefined;
    if (payload.model !== ctx.model?.id || !("input" in payload)) return undefined;
    return { ...payload, service_tier: "priority" };
  });

  pi.on("provider_stream_event", ({ provider, api, model, data }, ctx) => {
    if (!enabled || typeof data !== "object" || !data || !("type" in data)) return;
    if (data.type !== "response.completed" || !("response" in data)) return;
    const current = ctx.model;
    if (!current || provider !== current.provider || api !== current.api || model !== current.id)
      return;
    if (!supportsFastMode(current)) return;
    lastTier = reportedTier(data.response);
    updateFooter(ctx);
  });
}
