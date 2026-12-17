import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { openDashboard } from "./dashboard.ts";
import { registerTrace, traceTab } from "./trace.ts";

export default function piInsights(pi: ExtensionAPI) {
  registerTrace(pi, (ctx, tab) => openDashboard(pi, ctx, [traceTab(ctx)], tab));
}
