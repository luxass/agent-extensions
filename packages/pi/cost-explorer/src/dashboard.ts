import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

interface Charts {
  show?(ctx: ExtensionCommandContext, spec: unknown): Promise<boolean>;
}

/** Discover the viewer per invocation. A missing or incompatible viewer needs a text fallback. */
export async function showDashboard(pi: ExtensionAPI, ctx: ExtensionCommandContext, spec: unknown) {
  if (ctx.mode !== "tui" || !spec) return false;
  try {
    let charts: Charts | undefined;
    pi.events.emit("luxass:charts:v1", (api: Charts) => {
      charts = api;
    });
    return (await charts?.show?.(ctx, spec)) === true;
  } catch {
    return false;
  }
}
