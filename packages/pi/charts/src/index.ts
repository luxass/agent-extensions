import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { registerChartsApi, renderChartImage } from "./api.ts";
import { chartListLabel, rememberChart } from "./history.ts";
import { chartParameters } from "./spec.ts";
import { showChart } from "./viewer.ts";

const instructions = `Display the result directly with image(). Do not return or log the base64 data.
image(await tools.chart_render({title:"Activity", x:["Mon","Tue"], marks:[{type:"bar",y:[8,13]}]}));

Use JavaScript to prepare arrays. For expensive queries store the data in a separate successful script and load it to render. A failed script loses its store() writes. The sandbox lacks Intl; use axis formats below.

A chart accepts title, subtitle, x, marks, xAxis, yAxis, barMode and horizontal. Only marks is required.
- line, area, point, bar: {type, y:number[], x?, label?, color?, opacity?}. x is a shared or per-mark array of numbers or labels; default 0,1,... . Use equal lengths. null is a gap except in bars. Use the same categories for all marks. Label creates a legend entry.
- barMode: "group" (default) or "stack". horizontal:true for bars: keep categories in x and values in y, including axis options.
- interval: {type:"interval",start:[0,1.5],end:[3,2],color:"teal"}. Use one interval mark alone per panel, without barMode. Give 1–500 finite start/end pairs with start <= end. Each pair spans one category in x (shared or per mark, same length, default 0,1,...). Optional label, color, opacity. Set horizontal:true for rows. Format the offsets with yAxis in either orientation.
- rule: {type:"rule",y:200,label:"SLA",style:"dashed"}. Give exactly one scalar x or y. style: solid, dashed, dotted. Optional color, opacity.
- text: {type:"text",x:3,y:7,text:"Release",color?:string}.
- histogram: {type:"histogram",x:samples,bins:20}. No shared x. Optional label, color, opacity.
- pie: {type:"pie",values:[3,2],labels:["A","B"],innerRadius:0.5,format:"percent"}. innerRadius and format optional.
- heatmap: {type:"heatmap",values:[[1,2],[3,4]],x:["A","B"],y:["C","D"]}. x/y labels optional. Use pie or heatmap alone without panel axes.
- Colors: blue, purple, green, orange, red, teal, yellow, pink or #RRGGBB. Omit for theme defaults. opacity: 0–1.
- xAxis and yAxis: {label?,format?,currency?}. Formats: number, integer, compact, percent (fraction), currency (default USD), bytes, milliseconds, duration (seconds). xAxis also takes date or time for ISO strings in UTC.

Dashboard: use panels instead of marks. Each panel is one chart. Optional title, subtitle, columns (1–3), metrics (up to 6 numeric {label,value,format?,currency?,color?}). Example:
image(await tools.chart_render({columns:2,panels:[{title:"Changes",x:weeks,marks:[{type:"line",y:changes}]},{title:"Authors",horizontal:true,x:authors,marks:[{type:"bar",y:counts}]}]}));`;

/** Share one renderer with Pi extensions and the codemode-only chart tool. */
export default function charts(pi: ExtensionAPI) {
  registerChartsApi(pi);

  const history: Buffer[] = [];
  let branch = new AbortController();
  function clearHistory() {
    history.length = 0;
    branch.abort();
    branch = new AbortController();
  }
  pi.on("session_shutdown", clearHistory);
  pi.on("session_tree", clearHistory);

  async function openRecentChart(ctx: ExtensionCommandContext, index?: number) {
    if (!history.length) return ctx.ui.notify("Run chart_render in codemode on this branch first.");
    // Keep numbers stable from the picker through the viewer, even if a render finishes.
    const snapshots = history.slice();
    const { signal } = branch;
    try {
      if (index === undefined) {
        if (ctx.mode !== "tui") return ctx.ui.notify("/charts needs the interactive terminal.");
        const labels = snapshots.map(chartListLabel);
        const choice = await ctx.ui.select("Charts", labels, { signal });
        if (choice === undefined || signal.aborted) return;
        index = labels.indexOf(choice);
        if (index < 0) return;
      }
      if (index >= snapshots.length) {
        const available = snapshots.length === 1 ? "1 chart" : `${snapshots.length} charts`;
        return ctx.ui.notify(`Only ${available} in history. Use /chart for the newest.`, "warning");
      }
      const shown = await showChart(pi, ctx, { history: snapshots, index }, signal);
      if (!shown) ctx.ui.notify("Viewing charts needs a terminal with inline images.");
    } catch (error) {
      if (!signal.aborted)
        ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
    }
  }

  pi.registerCommand("chart", {
    description: "Reopen a recent codemode chart. /chart 2 opens the previous one.",
    async handler(args, ctx) {
      const number = args.trim() || "1";
      if (!/^[1-9]\d*$/.test(number))
        return ctx.ui.notify("Usage: /chart [positive number]", "warning");
      await openRecentChart(ctx, Number(number) - 1);
    },
  });

  pi.registerCommand("charts", {
    description: "Choose a recent chart by title",
    async handler(_args, ctx) {
      await openRecentChart(ctx);
    },
  });

  pi.registerTool({
    name: "chart_render",
    label: "Draw chart",
    description:
      "Show a chart with image(await tools.chart_render({x, marks: [{type: 'bar', y}]})). See describeNamespace('charts') for marks and dashboards.",
    namespace: { name: "charts", instructions },
    exposure: "codemode",
    parameters: chartParameters,
    outputSchema: Type.Object({
      type: Type.Literal("image"),
      mimeType: Type.Literal("image/png"),
      data: Type.String(),
    }),
    async execute(_id, input, signal, _update, ctx) {
      const current = branch;
      const image = await renderChartImage(input, {
        theme: ctx.mode === "tui" ? ctx.ui.theme : undefined,
        signal,
      });
      // A render started on the previous branch must not repopulate this one.
      if (ctx.mode === "tui" && current === branch && !rememberChart(history, input)) {
        ctx.ui.notify(
          "Chart rendered but exceeds the 8 MiB history limit. Previous charts kept.",
          "warning",
        );
      }
      return { content: [image], structuredContent: image, details: {} };
    },
  });
}
