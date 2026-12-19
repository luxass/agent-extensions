# @luxass/pi-charts

Draw charts and dashboards in [Pi](https://pi.dev) from codemode or another extension. JavaScript prepares the data. A list of marks describes what to draw. The renderer handles layout, labels, and theme colors.

## Install

Run `pi install npm:@luxass/pi-charts`. Start Pi with `pi --tools +codemode`. To enable codemode for future sessions, add `"+codemode"` to `defaultTools` in your Pi settings. Other extensions can use the renderer without codemode.

For local development, install the workspace dependencies first. From the repository root, build the renderer and start Pi with codemode enabled:

```sh
pnpm build
pi -e ./packages/pi/charts --tools +codemode
```

To test without other extensions, use `pi -ne -e builtin:codemode -e ./packages/pi/charts --tools +codemode`. This also disables providers from other extensions.

## Use

Ask Pi to chart data, or call `tools.chart_render` in codemode. Pass the result directly to `image()`. Do not log or return the image data as text.

Charts use the terminal background and Pi's theme colors for labels and marks. If the terminal does not report its background, Pi Charts uses black for dark themes and white for light themes.

```js
image(
  await tools.chart_render({
    title: "Weekly code changes",
    x: ["Week 1", "Week 2", "Week 3"],
    marks: [
      { type: "line", y: [98, 137, 110], label: "Added", color: "green" },
      { type: "line", y: [25, 52, 16], label: "Deleted", color: "red" },
    ],
  }),
);
```

Run `return await describeNamespace("charts")` for the supported options. A mark is one visual element, such as a line, a set of bars, or a reference line. Pass arrays, not field names. Use JavaScript to filter, group, and sort rows before rendering.

- `line`, `area`, `point`, `bar`: pass numeric `y` values. Share `x` across marks or set it on each mark. Without `x`, positions start at zero. Use `null` for a gap in a line, area, or point series. A dot marks an isolated observation. Bars require numbers.
- `rule`: give either `x` or `y` as a single coordinate. `text` takes `x`, `y`, and `text`.
- `histogram`: pass numeric samples in the mark's `x` and optionally set `bins`. Other series in the same panel must use numeric coordinates.
- `pie`: pass `labels` and `values`. Set `innerRadius` between 0 and 1 for a donut. Set `format: "percent"` for percentages.
- `heatmap`: pass a rectangular matrix in `values`. Optional `x` and `y` arrays label the columns and rows. Use a pie or heatmap alone in its panel.

Set `xAxis` or `yAxis` to an object with `label` and/or `format`. Formats are `number`, `compact`, `integer`, `percent` (fractions), `bytes`, `milliseconds`, `duration` (seconds), and `currency` (default USD). Use `currency: "EUR"` to change the currency. The x axis also accepts `date` and `time` for ISO date strings in UTC.

### Dashboards

Use `panels` instead of `marks` at the top level. Each panel is a chart. The dashboard can contain up to nine panels, three columns, and six numeric metrics.

```js
image(
  await tools.chart_render({
    title: "Session overview",
    columns: 2,
    metrics: [{ label: "Total", value: 0.85, format: "currency" }],
    panels: [
      {
        title: "Cost by turn",
        x: ["Turn 1", "Turn 2", "Turn 3"],
        barMode: "stack",
        yAxis: { format: "currency" },
        marks: [
          { type: "bar", label: "Input", y: [0.1, 0.2, 0.15] },
          { type: "bar", label: "Output", y: [0.23, 0.09, 0.08] },
        ],
      },
      {
        title: "Tool calls",
        horizontal: true,
        x: ["Read", "Edit", "Write"],
        marks: [{ type: "bar", y: [21, 12, 4] }],
      },
    ],
  }),
);
```

The chart grows to fit named categories. If the labels need more space than one image allows, split the data across images.

By default, bars appear side by side. Set `barMode: "stack"` on the panel to stack them. For horizontal bars, set `horizontal: true`. Keep categories in `x` and quantities in `y`, including the axis options.

### Errors and retries

An invalid specification rejects the call with paths such as `panels[1].marks[0].y`. Fix the reported options together and render again. For expensive queries, use `store()` in a separate successful script and `load()` when rendering. Codemode discards writes from failed scripts.

The tool returns a PNG image block. Pi's `image()` displays it and saves a temporary copy. The tool itself does not write chart files.

### Reopen a recent chart

Run `/charts` to choose a chart by title. The newest chart appears first. Use ↑ and ↓ to select, Enter to open, or Esc to cancel. The list numbers distinguish repeated titles.

Run `/chart` or `/chart 1` for the newest chart, `/chart 2` for the previous one, and so on. Each successful interactive `chart_render` call counts separately. Reopening a chart does not change the order. Pi redraws it with the current theme in a terminal with inline images, without a model call. Press Esc or `q` to close it.

Pi Charts keeps up to 10 specifications in memory, newest first, with an 8 MiB total limit. It drops the oldest entries first. A chart larger than the limit still renders but does not enter history. Failed calls, print mode, and charts from other extensions do not enter history either. Switching branches in the session tree, changing sessions, or reloading clears the list.

When there is more than one chart, the footer shows your position, for example `Chart 2/6`. Press ← for an older chart or → for a newer one. The order stays fixed while the viewer is open. The keys stop at the oldest and newest charts.

Press `s` in the viewer and enter a new filename ending in `.png` or `.svg`. Relative paths start in Pi's working directory. The file contains the chart you are viewing, without any selection highlight. Pi Charts never overwrites an existing file. Temporary dashboards opened with `charts.show()` do not offer saving.

### Inspect values (optional)

Inspection is off by default. To enable it, add this entry to `~/.pi/agent/settings.json` or a trusted project's `.pi/settings.json`, then run `/reload`:

```json
{
  "charts": {
    "inspection": "values"
  }
}
```

- `"off"` (default): Enter does nothing in the viewer. The arrow keys switch charts.
- `"values"`: Press Enter to read the selected value below the chart without changing the image.
- `"highlight"`: Press Enter to read the value and highlight it on the chart. Esc restores the original image.

This setting applies to `/chart`, `/charts` and temporary `charts.show()` dashboards. In the `/charts` list, Enter always opens the selected chart. Once you start inspecting, the footer shows an observation such as `2/4  Parser · 5 seconds`. Missing values read `No data`.

- Left and Right move between observations instead of switching charts. Home and End go to the first and last.
- Up and Down switch marks. When possible, the viewer keeps the same x value.
- Tab and Shift+Tab switch dashboard panels.
- Esc returns to the full chart. Press Esc again or `q` at any time to close the viewer.

In `"highlight"` mode, the other bars dim as you move between bars. A gap in a line has no point marker. Only the viewer draws highlights. Inline images and `charts.render()` stay unchanged.

## Render from another Pi extension

Ask for the renderer inside a command or UI handler, after Pi loads the extensions. You do not need to import Pi Charts or add it as a dependency.

```ts
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";

interface Charts {
  show?(ctx: ExtensionContext, spec: unknown, options?: { signal?: AbortSignal }): Promise<boolean>;
  render(
    spec: unknown,
    options?: { theme?: Theme; signal?: AbortSignal },
  ): Promise<{ type: "image"; mimeType: "image/png"; data: string }>;
}

function getCharts(pi: ExtensionAPI) {
  let charts: Charts | undefined;
  pi.events.emit("luxass:charts:v1", (api: Charts) => {
    charts = api;
  });
  return charts;
}
```

Pi delivers the callback before `emit` returns. If Pi Charts is missing or predates this API, `getCharts` returns `undefined`. Look it up on each invocation rather than caching the result across reloads.

```ts
// Inside a command handler:
const spec = { x: ["Mon", "Tue"], marks: [{ type: "bar", y: [3, 5] }] };
if (!(await getCharts(pi)?.show?.(ctx, spec))) {
  ctx.ui.notify("Mon: 3 commits · Tue: 5 commits");
}
```

`show` uses Pi's theme and displays the chart in place of the editor. It resolves to `true` after Esc, `q`, or session shutdown. Outside the terminal UI or without inline images, it returns `false` without rendering. Check for the method because Pi Charts 0.2 only provides `render`. Invalid charts reject. Pass `{ signal }` as the third argument to cancel rendering or close the viewer. Cancellation rejects with the abort reason.

If you already have a UI, use `const image = await charts.render(spec, { theme: ctx.ui.theme })` instead.

`render` accepts the same charts and dashboards as `chart_render`. It returns a PNG image block with base64 data. The caller decides how to display it. Rendering does not write a file, add a session message, or call a model. Pass the current theme for terminal colors or omit it for the default dark palette. Invalid input rejects with the same field paths as the tool. Pass an `AbortSignal` to cancel before rasterization starts.

The standalone [session chart example](https://github.com/luxass/agent-extensions/blob/main/packages/pi/charts/examples/session-chart.ts) shows output tokens and tool calls for the last 60 assistant replies on the current branch. From a built checkout, run:

```sh
pi -ne -e ./packages/pi/charts -e ./packages/pi/charts/examples/session-chart.ts
```

After a reply, run `/session-chart`. Press Esc to close. Omit `-e ./packages/pi/charts` to try the text summary. Terminals without inline images also get the summary.

### Embed one plot

Use `createComponent` on the same event API to put one chart between native terminal rows. Check for the method before calling it. Older versions do not provide it.

```ts
const plot = await charts.createComponent(
  { x: ["Mon", "Tue", "Wed"], marks: [{ type: "bar", y: [18, 32, 27] }] },
  { theme, requestRender: () => tui.requestRender(), signal },
);
const rows = plot.render(width, 12);
```

Pass a single chart, not a dashboard. Width and height are terminal cells. Insert all returned rows in the editor slot without trimming or slicing them. An empty array means no image is available. Keep headings and summaries in native text.

The component caches the last size. Forward theme changes to `invalidate()` and release the component with `dispose()` or the abort signal. Set focus with `setFocused(boolean)`, or forward input to `handleInput(data)`. It returns true when Enter focuses the plot or Esc clears focus.

Run `pi -ne -e ./packages/pi/charts -e ./packages/pi/charts/examples/component.ts` from a built checkout, then enter `/chart-component` to try the sample report.

### Arrange charts in a grid

Use `createGrid` to arrange live components from the same Pi Charts instance. It composes the plots into one image instead of joining terminal escape sequences.

```ts
const grid = charts.createGrid({ children: [builds, duration], columns: 2, gap: 2 });
const rows = grid.render(width, 14);
```

Pass 1–9 components and 1–3 columns. The grid reduces the column count below 36 cells per plot. The gap is a multiple of the chart font size, from 0 to 8. The first child supplies the theme and redraw callback. Use the same options for all children.

Forward input to `grid.handleInput(data)` before handling shortcuts. Enter focuses the grid. Arrow keys move focus between plots. Esc releases focus. Set `label` on each series to show a separate legend in each plot. The caller owns the children. Dispose of the grid and the components separately. A disposed or aborted child makes the grid unavailable.

Run `pi -ne -e ./packages/pi/charts -e ./packages/pi/charts/examples/grid.ts` from a built checkout, then enter `/chart-grid` to try the two-plot report.

## Renderer

The [vendor/mpl Git submodule](https://github.com/luxass/agent-extensions/tree/main/vendor/mpl) pins [Ivar Vong's mpl](https://github.com/ivarvong/mpl). The first local build initializes the submodule. The build applies [local mpl fixes](https://github.com/luxass/agent-extensions/tree/main/patches/mpl) to a temporary copy. The npm package includes the resulting browser modules, the ISC license, and third-party notices under `src/vendor/mpl`. Installing from npm requires no build, Python, or browser.
