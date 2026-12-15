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

The tool returns a PNG image block. Pi's `image()` displays it and saves a temporary copy. The tool does not write chart files.

### Inspect the last chart

After a successful `chart_render` call, run `/chart` in Pi's terminal. Use the arrow keys to move the highlight. On a bar chart, the other bars in the panel dim. A tooltip shows the selected value, for example `Parser · 5 seconds` for a duration axis. Press `d` for the original values. Without inline images, the inspector starts in this table. It does not call the model.

| Key                    | Action                                                             |
| ---------------------- | ------------------------------------------------------------------ |
| Left, Right, Home, End | Select an observation.                                             |
| Up, Down               | Switch marks. Keep the same category if the next series has it.    |
| Tab, Shift+Tab         | Switch panels.                                                     |
| Enter                  | Expand the selected panel or return to the dashboard.              |
| `d`                    | Toggle between the image and a table.                              |
| `s`                    | Save the current chart or expanded panel as a new PNG or SVG file. |
| Esc, `q`               | Close.                                                             |

Save asks for a filename ending in `.png` or `.svg`. Relative paths start in Pi's working directory. The file contains the original chart without the highlight or tooltip. Pi Charts never overwrites an existing file.

Only the latest successful interactive tool call stays in memory. A failed call does not replace it. Changing branches through Pi's session tree, switching sessions, or reloading clears it. Charts from other extensions do not enter this history.

## Render from another Pi extension

Ask for the renderer inside a command or UI handler, after Pi loads the extensions. You do not need to import Pi Charts or add it as a dependency.

```ts
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";

interface ChartView {
  update(spec: unknown): Promise<boolean>;
  close(): void;
  closed: Promise<void>;
}

interface Charts {
  open?(
    ctx: ExtensionContext,
    spec: unknown,
    options?: { signal?: AbortSignal },
  ): Promise<ChartView | undefined>;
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

`show` uses Pi's theme and displays the chart in place of the editor. It supports the same keyboard controls as `/chart`, except for saving files. It does not replace the chart in `/chart`. It resolves to `true` after Esc, `q`, or session shutdown. Outside the terminal UI or without inline images, it returns `false` without rendering. Check for the method because Pi Charts 0.2 only provides `render`. Invalid charts reject. Pass `{ signal }` as the third argument to cancel rendering or close the viewer. Cancellation rejects with the abort reason.

If you already have a UI, use `const image = await charts.render(spec, { theme: ctx.ui.theme })` instead.

`render` accepts the same charts and dashboards as `chart_render`. It returns a PNG image block with base64 data. The caller decides how to display it. Rendering does not write a file, add a session message, or call a model. Pass the current theme for terminal colors or omit it for the default dark palette. Invalid input rejects with the same field paths as the tool. Pass an `AbortSignal` to cancel before rasterization starts.

The standalone [session chart example](https://github.com/luxass/agent-extensions/blob/main/packages/pi/charts/examples/session-chart.ts) shows output tokens and tool calls for the last 60 assistant replies on the current branch. From a built checkout, run:

```sh
pi -ne -e ./packages/pi/charts -e ./packages/pi/charts/examples/session-chart.ts
```

After a reply, run `/session-chart`. Press Esc to close. Omit `-e ./packages/pi/charts` to try the text summary. Terminals without inline images also get the summary.

### Update a chart in place

For a live dashboard, use `open` instead of `show`. It returns a handle after the initial render, or `undefined` when images are unavailable. For example, count tool calls while a task runs:

```ts
let calls = 0;
const snapshot = () => ({
  title: "Tool calls since opening",
  x: ["Calls"],
  marks: [{ type: "bar", y: [calls] }],
});
const view = await getCharts(pi)?.open?.(ctx, snapshot());
if (!view) return ctx.ui.notify("Live charts are unavailable.");

const stop = pi.on("tool_execution_start", async () => {
  calls++;
  await view.update(snapshot());
});
try {
  await view.closed;
} finally {
  stop();
}
```

Each update supplies a complete chart. If several updates arrive together, only the latest can replace the image. An update returns `true` for a new frame and `false` if superseded or closed. A failed render rejects and leaves the previous frame visible. Rasterization is synchronous once started, so throttle frequent data sources.

Call `view.close()` to dismiss the view yourself. Esc, `q`, session shutdown and an optional abort signal also close it. Use `view.closed` to stop your own listeners and timers.

## Renderer

The [vendor/mpl Git submodule](https://github.com/luxass/agent-extensions/tree/main/vendor/mpl) pins [Ivar Vong's mpl](https://github.com/ivarvong/mpl). The first local build initializes the submodule. The build applies [local mpl fixes](https://github.com/luxass/agent-extensions/tree/main/patches/mpl) to a temporary copy. The npm package includes the resulting browser modules, the ISC license, and third-party notices under `src/vendor/mpl`. Installing from npm requires no build, Python, or browser.
