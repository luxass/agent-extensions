import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

import { dashboardLines } from "./dashboard-layout.ts";
import { createDashboardPlots, type PlotSpec } from "./dashboard-plots.ts";

export interface DashboardPage {
  subtitle: string;
  metrics: [string, string][];
  sections: {
    title: string;
    columns?: [string, string];
    /** Place the next section alongside this one when both fit. */
    pair?: boolean;
    rows: { label: string; value: string; amount?: number; detail?: string }[];
  }[];
  chart?: { panels: readonly PlotSpec[] };
  /** Hide these leading native sections only when the chart represents them. */
  replacedSections?: number;
  warning?: string;
  action?: { label: string; run: () => Promise<"close" | "refresh" | void> };
}

export interface DashboardTab {
  label: string;
  invalidate?(): void;
  load(signal: AbortSignal): DashboardPage | Promise<DashboardPage>;
}

export type OpenDashboard = (ctx: ExtensionCommandContext, tab: string) => Promise<void>;

type Choice = "next" | "previous" | "refresh" | "action" | "close";

interface Position {
  top: number;
  native: boolean;
  plot: number;
}

function displayPage(
  ctx: ExtensionCommandContext,
  tabs: DashboardTab[],
  tab: DashboardTab,
  page: DashboardPage,
  position: Position,
  signal: AbortSignal,
  plots: Awaited<ReturnType<typeof createDashboardPlots>>,
) {
  // Use the editor slot. Overlay clipping can split terminal image sequences.
  return ctx.ui.custom<Choice>((tui, theme, keys, done) => {
    const close = () => done("close");
    signal.addEventListener("abort", close, { once: true });
    let pages = 0;
    let limit = 0;
    let step = 1;
    const accent = (value: string) => theme.fg("accent", value);
    const muted = (value: string) => theme.fg("muted", value);
    return {
      dispose: () => signal.removeEventListener("abort", close),
      invalidate() {
        plots?.invalidate();
      },
      render(width) {
        const rows = Math.max(1, tui.terminal.rows - 6);
        const clip = (text: string) => truncateToWidth(text, width);
        const title = accent(theme.bold("Pi Insights"));
        const labels = tabs
          .map((item) => (item === tab ? accent(theme.bold(item.label)) : muted(item.label)))
          .join("   ");
        const heading =
          visibleWidth(labels) + 15 <= width
            ? title + "    " + labels
            : title + "  " + theme.bold(tab.label);
        const header = [
          clip(heading),
          clip(muted(page.subtitle)),
          theme.fg("borderMuted", "─".repeat(width)),
        ];
        const warning = page.warning ? [clip(theme.fg("warning", page.warning))] : [];
        step = Math.max(1, rows - header.length - warning.length - 1);
        const contentWidth = Math.min(110, width);
        const metrics = dashboardLines({ ...page, sections: [] }, contentWidth, theme);
        const room = Math.min(13, step - metrics.length - 4);
        const picture = position.native
          ? undefined
          : plots?.render(contentWidth, room, position.plot);
        pages = picture?.pages ?? 0;
        const fixed = picture
          ? [...metrics, ...(metrics.length ? [""] : []), ...picture.lines]
          : [];
        const lines = picture
          ? dashboardLines(
              { ...page, metrics: [], sections: page.sections.slice(page.replacedSections ?? 0) },
              contentWidth,
              theme,
            )
          : dashboardLines(page, contentWidth, theme);
        if (picture && lines.length) fixed.push("");
        step -= fixed.length;
        limit = Math.max(0, lines.length - step);
        position.top = Math.max(0, Math.min(position.top, limit));
        const body = [...fixed, ...lines.slice(position.top, position.top + step)];
        const hints = ["Esc Close"];
        if (tabs.length > 1) hints.push("← → Tabs");
        if (page.action) hints.push("Enter " + page.action.label);
        if (picture && pages > 1) hints.push(`[ ] Plots ${picture.page + 1}/${pages}`);
        if (picture || position.native) hints.push(position.native ? "c Chart" : "c Table");
        if (limit) hints.push(`↑ ↓ ${position.top + 1}–${position.top + step}/${limit + step}`);
        hints.push("r Refresh");
        const footer = clip(muted(hints.join("   ")));
        if (rows < header.length + warning.length + 2) return [clip(tab.label + " · Esc Close")];
        return [...header, ...body, ...warning, footer];
      },
      handleInput(data) {
        if (isKeyRelease(data)) return;
        if (keys.matches(data, "tui.select.cancel") || matchesKey(data, "q")) return close();
        if (tabs.length > 1 && (matchesKey(data, "right") || matchesKey(data, "tab")))
          return done("next");
        if (tabs.length > 1 && (matchesKey(data, "left") || matchesKey(data, "shift+tab")))
          return done("previous");
        if (matchesKey(data, "r")) return done("refresh");
        if (page.action && keys.matches(data, "tui.select.confirm")) return done("action");
        if (pages > 1 && (data === "[" || data === "]")) {
          position.plot = (position.plot + (data === "]" ? 1 : pages - 1)) % pages;
          tui.requestRender();
          return;
        }
        if ((pages || position.native) && matchesKey(data, "c")) {
          position.top = 0;
          position.native = !position.native;
          tui.requestRender();
          return;
        }
        if (!limit) return;
        else if (keys.matches(data, "tui.select.down")) position.top++;
        else if (keys.matches(data, "tui.select.up")) position.top--;
        else if (keys.matches(data, "tui.select.pageDown")) position.top += step;
        else if (keys.matches(data, "tui.select.pageUp")) position.top -= step;
        else return;
        position.top = Math.min(limit, Math.max(0, position.top));
        tui.requestRender();
      },
    };
  });
}

/** Load only the visited tabs. Release the editor before opening Pi selectors and confirmations. */
export async function openDashboard(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  tabs: DashboardTab[],
  first: string,
) {
  let index = tabs.findIndex((tab) => tab.label === first);
  if (index < 0) throw new Error("Unknown Pi Insights tab: " + first);
  const controller = new AbortController();
  const { signal } = controller;
  const stop = pi.on("session_shutdown", () => controller.abort());
  const session = ctx.sessionManager.getSessionId();
  const current = () => !signal.aborted && session === ctx.sessionManager.getSessionId();
  const cache = new Map<DashboardTab, { page: DashboardPage; position: Position }>();
  try {
    while (current()) {
      const tab = tabs[index]!;
      let state = cache.get(tab);
      if (!state) {
        const page = await tab.load(signal);
        if (!current()) return;
        if (ctx.mode !== "tui") {
          ctx.ui.notify(
            [page.subtitle, ...dashboardLines(page, 80), page.warning].filter(Boolean).join("\n"),
          );
          return;
        }
        state = { page, position: { top: 0, native: false, plot: 0 } };
        cache.set(tab, state);
      }
      const plots = await createDashboardPlots(
        pi,
        ctx.ui.theme,
        state.page.chart?.panels ?? [],
        signal,
      );
      let choice: Choice;
      try {
        if (!current()) return;
        choice = await displayPage(ctx, tabs, tab, state.page, state.position, signal, plots);
      } finally {
        plots?.dispose();
      }
      if (!current() || !choice || choice === "close") return;
      if (choice === "action") {
        const result = await state.page.action?.run();
        if (result === "close") return;
        if (result === "refresh") cache.delete(tab);
      } else if (choice === "refresh") {
        cache.clear();
        for (const item of tabs) item.invalidate?.();
      } else index = (index + (choice === "next" ? 1 : -1) + tabs.length) % tabs.length;
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    stop();
  }
}
