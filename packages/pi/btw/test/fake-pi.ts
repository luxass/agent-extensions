import type { Api, Model } from "@earendil-works/pi-ai";

import type { BtwModelDefaults } from "../src/settings.ts";

/** A chat model with only the fields BTW reads. */
export function fakeModel(provider: string, id: string, reasoning = true): Model<Api> {
  return { provider, id, name: id, reasoning } as Model<Api>;
}

export const MAIN_MODEL = fakeModel("anthropic", "claude-main");
export const SIDE_MODEL = fakeModel("openai", "gpt-side");
export const PLAIN_MODEL = fakeModel("openai", "gpt-plain", false);
export const SLASHED_MODEL = fakeModel("openrouter", "qwen/qwen3-coder");
export const NO_AUTH_MODEL = fakeModel("google", "gemini-no-auth");

/** A model registry that knows the models above and has credentials for all but Google. */
export const fakeModelRegistry: BtwModelDefaults["modelRegistry"] = {
  find(provider, modelId) {
    return [MAIN_MODEL, SIDE_MODEL, PLAIN_MODEL, SLASHED_MODEL, NO_AUTH_MODEL].find(
      (model) => model.provider === provider && model.id === modelId,
    );
  },
  hasConfiguredAuth(model) {
    return model.provider !== "google";
  },
};
