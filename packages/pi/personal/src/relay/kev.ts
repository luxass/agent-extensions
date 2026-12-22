import { typesafeSystemOneApi } from "@earendil-works/pi-ai/api/typesafe-system-one.lazy";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function kev(pi: Pick<ExtensionAPI, "registerProvider">): void {
  const baseUrl = process.env.KEV_BASE_URL?.trim();
  if (!baseUrl) {
    return;
  }

  const url = URL.parse(baseUrl);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error(
      "KEV_BASE_URL must be an HTTPS API base without credentials, query or fragment.",
    );
  }

  pi.registerProvider("kev", {
    name: "Kev",
    apiKey: "$KEV_API_KEY",
    baseUrl,
    models: [
      {
        type: "classifier",
        id: "kev-latest",
        name: "Kev",
        api: "typesafe-system-one",
        input: ["text"],
        contextWindow: 65_536,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
    classifiers: { "typesafe-system-one": typesafeSystemOneApi() },
  });
}
