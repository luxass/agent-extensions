import type { ExtensionAPI, ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  Image,
  isKeyRelease,
  matchesKey,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";

import { dashboardLines } from "./dashboard-layout.ts";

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
  chart?: unknown;
  warning?: string;
  action?: { label: string; run: () => Promise<"close" | "refresh" | void> };
}

export interface DashboardTab {
  label: string;
  load(signal: AbortSignal): DashboardPage | Promise<DashboardPage>;
}

export type OpenDashboard = (ctx: ExtensionCommandContext, tab: string) => Promise<void>;

interface Charts {
  render?(
    spec: unknown,
    options: { theme: Theme; signal: AbortSignal },
  ): Promise<{ data: string; mimeType: string }>;
}

/** Charts 0.2 supports render. Keep Pi Insights in charge of the keyboard and screen. */
async function renderDashboardChart(
  pi: ExtensionAPI,
  theme: Theme,
  spec: unknown,
  signal: AbortSignal,
) {
  try {
    let charts: Charts | undefined;
    pi.events.emit("luxass:charts:v1", (api: Charts) => {
      charts = api;
    });
    const png = await charts?.render?.(spec, { theme, signal });
    if (!signal.aborted && png?.mimeType === "image/png" && png.data) return png.data;
  } catch {
    // Older renderers can reject newer chart specs. The same data is available as rows.
  }
  return undefined;
}

type Choice = "next" | "previous" | "refresh" | "action" | "close";

interface Position {
  top: number;
  native: boolean;
}

function displayPage(
  ctx: ExtensionCommandContext,
  tabs: DashboardTab[],
  tab: DashboardTab,
  page: DashboardPage,
  position: Position,
  signal: AbortSignal,
  png?: string,
) {
  // Use the editor slot. Overlay clipping can split terminal image sequences.
  return ctx.ui.custom<Choice>((tui, theme, keys, done) => {
    const close = () => done("close");
    signal.addEventListener("abort", close, { once: true });
    let image: Image | undefined;
    let height = 0;
    let limit = 0;
    let step = 1;
    const accent = (value: string) => theme.fg("accent", value);
    const muted = (value: string) => theme.fg("muted", value);
    return {
      dispose: () => signal.removeEventListener("abort", close),
      invalidate() {
        image?.invalidate();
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
        const canDraw = !!png && width >= 50 && step >= 10;
        let body: readonly string[] | undefined;
        if (png && canDraw && !position.native) {
          if (!image || height !== step) {
            height = step;
            image = new Image(
              png,
              "image/png",
              { fallbackColor: muted },
              { maxHeightCells: step, maxWidthCells: 136, imageId: image?.getImageId() },
            );
          }
          // Image output must remain intact, never truncated or sliced like text.
          const picture = image.render(width);
          if (
            picture.length <= step &&
            picture.some((line) => line.includes("\x1b_G") || line.includes("\x1b]1337;File="))
          )
            body = picture;
        }
        limit = 0;
        if (!body) {
          const contentWidth = Math.min(110, width);
          const lines = dashboardLines(page, contentWidth, theme);
          limit = Math.max(0, lines.length - step);
          position.top = Math.max(0, Math.min(position.top, limit));
          body = lines.slice(position.top, position.top + step);
        }
        const hints = ["Esc Close"];
        if (tabs.length > 1) hints.push("← → Tabs");
        if (page.action) hints.push("Enter " + page.action.label);
        if (canDraw) hints.push(position.native ? "c Chart" : "c Table");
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
        if (png && matchesKey(data, "c")) {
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
  const cache = new Map<DashboardTab, { page: DashboardPage; png?: string; position: Position }>();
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
        const png =
          page.chart && getCapabilities().images
            ? await renderDashboardChart(pi, ctx.ui.theme, page.chart, signal)
            : undefined;
        if (!current()) return;
        state = { page, png, position: { top: 0, native: false } };
        cache.set(tab, state);
      }
      const choice = await displayPage(
        ctx,
        tabs,
        tab,
        state.page,
        state.position,
        signal,
        state.png,
      );
      if (!current() || !choice || choice === "close") return;
      if (choice === "action") {
        const result = await state.page.action?.run();
        if (result === "close") return;
        if (result === "refresh") cache.delete(tab);
      } else if (choice === "refresh") cache.clear();
      else index = (index + (choice === "next" ? 1 : -1) + tabs.length) % tabs.length;
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    stop();
  }
}
