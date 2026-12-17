import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";

import { createComponent } from "./component.ts";
import { createGrid } from "./grid.ts";
import { parseChart } from "./spec.ts";
import { showChart } from "./viewer.ts";

interface RenderOptions {
  theme?: Theme;
  signal?: AbortSignal;
}

/** The v1 event returns this API synchronously. */
export interface ChartsApi {
  createComponent: typeof createComponent;
  createGrid: typeof createGrid;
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
    reply({
      createComponent,
      createGrid,
      render: renderChartImage,
      show: (ctx, spec, options) => showChart(pi, ctx, { input: spec }, options?.signal),
    });
  });
}
