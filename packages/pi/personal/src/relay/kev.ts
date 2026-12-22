import { createProvider, envApiKeyAuth, type ApiKeyAuth } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

function apiBase(value: string | undefined): string {
  const url = URL.parse(value?.trim() ?? "");
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("Kev needs an HTTPS API base without credentials, query or fragment.");
  }
  if (url.pathname === "/") {
    url.pathname = "/v1";
  }
  return url.href.replace(/\/+$/, "");
}

const keys = envApiKeyAuth("Kev API key", ["KEV_API_KEY"]);

const auth: ApiKeyAuth = {
  name: keys.name,
  async login(interaction) {
    const baseUrl = apiBase(
      await interaction.prompt({
        type: "text",
        message: "Kev API base URL",
        placeholder: "https://kev.example.com/v1",
      }),
    );
    const key = (
      await interaction.prompt({ type: "secret", message: "Kev API key or !command" })
    ).trim();
    interaction.signal.throwIfAborted();
    if (!key) {
      throw new Error("Kev API key cannot be empty.");
    }
    return { type: "api_key", key, env: { KEV_BASE_URL: baseUrl } };
  },
  async resolve(input) {
    const endpoint = input.credential?.env?.KEV_BASE_URL ?? (await input.ctx.env("KEV_BASE_URL"));
    if (!endpoint) {
      return undefined;
    }
    const baseUrl = apiBase(endpoint);
    const resolved = await keys.resolve(input);
    return resolved && { ...resolved, env: { KEV_BASE_URL: baseUrl } };
  },
};

export default function kev(pi: Pick<ExtensionAPI, "registerProvider">): void {
  // Pi's extension loader exposes providers/all, not individual api/* modules.
  const typesafe = builtinProviders().find((provider) => provider.id === "typesafe");
  const classify = typesafe?.classify?.bind(typesafe);
  if (!classify) {
    throw new Error("Kev requires Pi's built-in TypeSafe classifier.");
  }
  pi.registerProvider(
    createProvider({
      id: "kev",
      name: "Kev",
      auth: { apiKey: auth },
      models: [
        {
          provider: "kev",
          type: "classifier",
          id: "kev-latest",
          name: "Kev",
          api: "typesafe-system-one",
          baseUrl: "{KEV_BASE_URL}",
          input: ["text"],
          contextWindow: 65_536,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        },
      ],
      classifiers: {
        "typesafe-system-one": {
          classify(model, context, options) {
            // Resolve the endpoint per call so /login takes effect without a restart.
            const baseUrl = apiBase(options?.env?.KEV_BASE_URL);
            return classify({ ...model, baseUrl }, context, options);
          },
        },
      },
    }),
  );
}
