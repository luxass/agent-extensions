# @luxass/pi-charts

Draw charts and dashboards inline in [Pi](https://pi.dev) with one codemode tool. JavaScript prepares the data. A list of marks describes what to draw. The renderer handles layout, labels, and theme colors.

## Install

For local development, install the workspace dependencies first. From the repository root, build the renderer and start Pi with codemode enabled:

```sh
pnpm build
pi -e ./packages/pi/charts --tools +codemode
```

To test without other extensions, use `pi -ne -e builtin:codemode -e ./packages/pi/charts --tools +codemode`. This also disables providers from other extensions.

After the first npm release, run `pi install npm:@luxass/pi-charts`. Start Pi with `pi --tools +codemode`. To enable codemode for future sessions, add `"+codemode"` to `defaultTools` in your Pi settings.

## Use

Ask Pi to chart data, or call `tools.chart_render` in codemode. Pass the result directly to `image()`. Do not log or return the image data as text.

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

The tool returns a PNG image block. Pi's `image()` displays it and saves a temporary copy. The extension does not write chart files.

## Renderer

The [vendor/mpl Git submodule](https://github.com/luxass/agent-extensions/tree/main/vendor/mpl) pins [Ivar Vong's mpl](https://github.com/ivarvong/mpl). The first local build initializes the submodule. The build applies [local mpl fixes](https://github.com/luxass/agent-extensions/tree/main/patches/mpl) to a temporary copy. The npm package includes the resulting browser modules, the ISC license, and third-party notices under `src/vendor/mpl`. Installing from npm requires no build, Python, or browser.
