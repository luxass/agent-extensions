import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";

import { parseChart } from "./spec.ts";
import { type ChartView, openChart } from "./viewer.ts";

interface RenderOptions {
  theme?: Theme;
  signal?: AbortSignal;
}

/** The v1 event returns this API synchronously. */
export interface ChartsApi {
  render(
    spec: ReturnType<typeof parseChart>,
    options?: RenderOptions,
  ): Promise<{
    type: "image";
    mimeType: "image/png";
    data: string;
  }>;
  show(
    ctx: ExtensionContext,
    spec: ReturnType<typeof parseChart>,
    options?: { signal?: AbortSignal },
  ): Promise<boolean>;
  open(
    ctx: ExtensionContext,
    spec: ReturnType<typeof parseChart>,
    options?: { signal?: AbortSignal },
  ): Promise<ChartView | undefined>;
}

/** Validate before loading mpl. Both the tool and extension callers get the same PNG block. */
export async function renderChartImage(input: unknown, { theme, signal }: RenderOptions = {}) {
  signal?.throwIfAborted();
  const spec = parseChart(input);
  const { renderChart } = await import("./render.ts");
  signal?.throwIfAborted();
  return {
    type: "image" as const,
    mimeType: "image/png" as const,
    data: Buffer.from(renderChart(spec, theme)).toString("base64"),
  };
}

/** Pi owns the subscription and removes it when extensions reload. */
export function registerChartsApi(pi: ExtensionAPI) {
  pi.events.on("luxass:charts:v1", (receive) => {
    if (typeof receive !== "function") return;
    const reply = receive as (api: ChartsApi) => void;
    const open: ChartsApi["open"] = (ctx, spec, options) =>
      openChart(pi, ctx, spec, renderChartImage, options?.signal);
    reply({
      render: renderChartImage,
      open,
      async show(ctx, spec, options) {
        const view = await open(ctx, spec, options);
        if (!view) return false;
        await view.closed;
        options?.signal?.throwIfAborted();
        return true;
      },
    });
  });
}
