import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { openDashboard } from "./dashboard.ts";
import { historyTabs, registerInsights, type HistoryScope } from "./insights.ts";
import { compareTab, registerCompare } from "./session-compare.ts";
import { registerTrace, traceTab } from "./trace.ts";

export default function piInsights(pi: ExtensionAPI) {
  function open(
    ctx: ExtensionCommandContext,
    tab: string,
    scope: HistoryScope = { days: 7, projectOnly: false },
  ) {
    return openDashboard(
      pi,
      ctx,
      [...historyTabs(ctx, scope), traceTab(ctx), compareTab(ctx, tab === "Compare")],
      tab,
    );
  }
  registerCompare(pi, open);
  registerInsights(pi, open);
  registerTrace(pi, open);
}
