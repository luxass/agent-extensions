import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { registerChartsApi, renderChartImage } from "./api.ts";
import { registerChartInspector } from "./inspector.ts";
import { chartParameters } from "./spec.ts";

const instructions = `Display the result directly with image(). Do not return or log the base64 data.
image(await tools.chart_render({title:"Activity", x:["Mon","Tue"], marks:[{type:"bar",y:[8,13]}]}));

Use JavaScript to prepare arrays. For expensive queries store the data in a separate successful script and load it to render. A failed script loses its store() writes. The sandbox lacks Intl; use axis formats below.

A chart accepts title, subtitle, x, marks, xAxis, yAxis, barMode and horizontal. Only marks is required.
- line, area, point, bar: {type, y:number[], x?, label?, color?, opacity?}. x is a shared or per-mark array of numbers or labels; default 0,1,... . Use equal lengths. null is a gap except in bars. Use the same categories for all marks. Label creates a legend entry.
- barMode: "group" (default) or "stack". horizontal:true for bars: keep categories in x and values in y, including axis options.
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
  const inspector = registerChartInspector(pi);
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
      const remember = ctx.mode === "tui" ? inspector.capture(input) : undefined;
      const image = await renderChartImage(input, {
        theme: ctx.mode === "tui" ? ctx.ui.theme : undefined,
        signal,
      });
      remember?.();
      return { content: [image], structuredContent: image, details: {} };
    },
  });
}
