import { clampThinkingLevel, type Api, type Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ModelRegistry } from "@earendil-works/pi-coding-agent";

type PiSettings = ReturnType<ExtensionAPI["getSettings"]>;
type BtwSettings = PiSettings & { btw?: { tools?: unknown; model?: unknown; thinking?: unknown } };

export type BtwThinkingLevel = ReturnType<ExtensionAPI["getThinkingLevel"]>;

const SUPPORTED_TOOLS = {
  read: true,
  grep: true,
  find: true,
  ls: true,
  bash: true,
  powershell: true,
  edit: true,
  write: true,
};

const THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly BtwThinkingLevel[];

export type BtwToolName = keyof typeof SUPPORTED_TOOLS;

export const DEFAULT_BTW_TOOLS: readonly BtwToolName[] = ["read", "grep", "find", "ls"];

function isBtwTool(value: unknown): value is BtwToolName {
  return typeof value === "string" && Object.hasOwn(SUPPORTED_TOOLS, value);
}

export function getBtwTools({ btw }: BtwSettings): BtwToolName[] {
  const tools = btw?.tools;
  if (tools != null && (!Array.isArray(tools) || !tools.every(isBtwTool))) {
    throw new Error(
      `Invalid BTW settings: btw.tools must be an array of: ${Object.keys(SUPPORTED_TOOLS).join(", ")}.`,
    );
  }

  return [...new Set(tools ?? DEFAULT_BTW_TOOLS)];
}

export interface BtwOverrides {
  model?: string;
  thinking?: BtwThinkingLevel;
}

export interface BtwModelDefaults {
  /** The main chat's model. The side thread uses it when `btw.model` is unset or unusable. */
  mainModel: Model<Api> | undefined;
  /** The main chat's thinking level. The side thread uses it when `btw.thinking` is unset or invalid. */
  mainThinkingLevel: BtwThinkingLevel;
  modelRegistry: Pick<ModelRegistry, "find" | "hasConfiguredAuth">;
}

export interface BtwModelSelection {
  /** Undefined only when the main chat has no model and `btw.model` is unset or unusable. */
  model: Model<Api> | undefined;
  /** Clamped to the levels the model supports, so a model without reasoning gets `off`. */
  thinkingLevel: BtwThinkingLevel;
  /** One message per ignored setting, naming the setting first and its value last. */
  warnings: string[];
}

function displayValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function resolveBtwModelReference(
  value: unknown,
  modelRegistry: BtwModelDefaults["modelRegistry"],
): { model: Model<Api> } | { warning: string } {
  // Same exact `provider/modelId` form as Pi's modelThinkingLevels keys. The provider is everything
  // before the first slash, so model ids that contain slashes (OpenRouter) still resolve.
  const slash = typeof value === "string" ? value.indexOf("/") : -1;
  if (typeof value !== "string" || slash <= 0 || slash === value.length - 1) {
    return {
      warning: `Ignoring btw.model, expected "provider/modelId": ${displayValue(value)}`,
    };
  }

  const model = modelRegistry.find(value.slice(0, slash), value.slice(slash + 1));
  if (model == null) {
    return { warning: `Ignoring btw.model, no such model: ${value}` };
  }
  if (!modelRegistry.hasConfiguredAuth(model)) {
    return { warning: `Ignoring btw.model, provider has no credentials: ${value}` };
  }
  return { model };
}

/**
 * Picks the side thread's model and thinking level from `btw.model` and `btw.thinking`. Invalid or
 * unavailable values fall back to the main chat's model and thinking level with a warning, so a bad
 * setting never stops /btw from opening.
 */
export function getBtwModel(
  settings: BtwSettings,
  { mainModel, mainThinkingLevel, modelRegistry }: BtwModelDefaults,
  overrides: BtwOverrides = {},
): BtwModelSelection {
  const btw = {
    model: overrides.model ?? settings.btw?.model,
    thinking: overrides.thinking ?? settings.btw?.thinking,
  };
  const warnings: string[] = [];

  let model = mainModel;
  if (btw.model != null) {
    const resolved = resolveBtwModelReference(btw.model, modelRegistry);
    if ("model" in resolved) model = resolved.model;
    else warnings.push(resolved.warning);
  }

  let thinkingLevel = mainThinkingLevel;
  const thinking = btw.thinking;
  if (thinking != null) {
    const level = THINKING_LEVELS.find((each) => each === thinking);
    if (level) thinkingLevel = level;
    else
      warnings.push(
        `Ignoring btw.thinking, expected one of ${THINKING_LEVELS.join(", ")}: ${displayValue(thinking)}`,
      );
  }

  // createAgentSession clamps the same way. Clamping here lets the popover title show the real level.
  if (model != null) thinkingLevel = clampThinkingLevel(model, thinkingLevel);

  return { model, thinkingLevel, warnings };
}
