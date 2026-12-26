# @luxass/pi-charts

## 0.4.0

### Minor Changes

- [#113](https://github.com/luxass/agent-extensions/pull/113) [`e262b7a`](https://github.com/luxass/agent-extensions/commit/e262b7a02cdd0f33db53a07bfb915fe6bc474576) Thanks [@luxass](https://github.com/luxass)! - Set `legend` on a chart or panel to choose where its legend goes: `right` (the default), `left`, `top`, `bottom`, a position inside the plot such as `upper left`, or `none`.

### Patch Changes

- [#174](https://github.com/luxass/agent-extensions/pull/174) [`da6657a`](https://github.com/luxass/agent-extensions/commit/da6657a1934a585cc558eb964a80a5990bfca387) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Make room for every line of a chart title, subtitle, or metric label, so text with line breaks no longer runs into the plot or its legend.

- [#113](https://github.com/luxass/agent-extensions/pull/113) [`5cd5c04`](https://github.com/luxass/agent-extensions/commit/5cd5c04f0d76271e03e301f7a3fca18c4076d1e5) Thanks [@luxass](https://github.com/luxass)! - By default, place each legend beside its plot so it no longer covers bars, lines, or other chart data.

- [#175](https://github.com/luxass/agent-extensions/pull/175) [`2356d36`](https://github.com/luxass/agent-extensions/commit/2356d36809c369131f31c632db9a1155458f93ae) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Keep the labels of a pie inside the image and out of the next panel. A pie with long labels in a narrow space gets smaller, and the image grows before the pie becomes too small to read.

## 0.3.0

### Minor Changes

- [#141](https://github.com/luxass/agent-extensions/pull/141) [`a89c047`](https://github.com/luxass/agent-extensions/commit/a89c047503ac7e3a5fb717149004743978b44e77) Thanks [@luxass](https://github.com/luxass)! - Embed one plot in a Pi extension with `createComponent`. The caller controls the available space, surrounding text and keyboard input.

- [#124](https://github.com/luxass/agent-extensions/pull/124) [`b83aa63`](https://github.com/luxass/agent-extensions/commit/b83aa63542e0c56d03a15a29e3df012e1a89e81f) Thanks [@luxass](https://github.com/luxass)! - Press `s` in `/chart` to save a new PNG or SVG file. Existing files are never overwritten.

- [#142](https://github.com/luxass/agent-extensions/pull/142) [`bd27a55`](https://github.com/luxass/agent-extensions/commit/bd27a556e335616113111a9df0ccc4e9694a6bec) Thanks [@luxass](https://github.com/luxass)! - Arrange chart components in a responsive grid with `createGrid`. Use the arrow keys to move focus between plots.

- [#128](https://github.com/luxass/agent-extensions/pull/128) [`bd482f7`](https://github.com/luxass/agent-extensions/commit/bd482f7cac969727c67a098223fc1ac7586a27a6) Thanks [@luxass](https://github.com/luxass)! - In `/chart`, press ← for an older chart or → for a newer one. Press `s` to save the chart on screen.

- [#127](https://github.com/luxass/agent-extensions/pull/127) [`cbb43f4`](https://github.com/luxass/agent-extensions/commit/cbb43f4266cae99477479e6ca874e09c54f0ec2b) Thanks [@luxass](https://github.com/luxass)! - Use `/chart 2` for the previous chart or `/chart` for the newest. Pi Charts keeps up to 10 recent chart specifications in memory, with an 8 MiB total limit.

- [#132](https://github.com/luxass/agent-extensions/pull/132) [`1234d49`](https://github.com/luxass/agent-extensions/commit/1234d49e99438a630e9d99303d1501525d52836d) Thanks [@luxass](https://github.com/luxass)! - Run `/charts` to choose a recent chart by title. Use ↑ and ↓ to select a chart and Enter to open it.

- [#121](https://github.com/luxass/agent-extensions/pull/121) [`61f806c`](https://github.com/luxass/agent-extensions/commit/61f806c86ab783207754831a4d0af666859e7ea9) Thanks [@luxass](https://github.com/luxass)! - Run `/chart` to reopen the last successful interactive chart from codemode without another model call.

- [#108](https://github.com/luxass/agent-extensions/pull/108) [`cf186e3`](https://github.com/luxass/agent-extensions/commit/cf186e32decddcd1627ca288d676ae50ddce8d2b) Thanks [@luxass](https://github.com/luxass)! - Use `charts.show(ctx, spec)` to display a temporary chart from any Pi command. The viewer handles resizing and cleanup. It returns `false` when the caller needs a text fallback.

### Patch Changes

- [#120](https://github.com/luxass/agent-extensions/pull/120) [`923995a`](https://github.com/luxass/agent-extensions/commit/923995a5cbc2864b5403437918ea6b5b100ae3fc) Thanks [@luxass](https://github.com/luxass)! - Use the terminal background for charts instead of the color behind user messages.

## 0.2.0

### Minor Changes

- [#105](https://github.com/luxass/agent-extensions/pull/105) [`5db71f3`](https://github.com/luxass/agent-extensions/commit/5db71f3b7be113d77d179b526437807699f1a49c) Thanks [@luxass](https://github.com/luxass)! - Let other Pi extensions render charts and dashboards through the optional `luxass:charts:v1` event, without a model call or a dependency on Pi Charts.

## 0.1.0

### Minor Changes

- [#102](https://github.com/luxass/agent-extensions/pull/102) [`21d76b1`](https://github.com/luxass/agent-extensions/commit/21d76b19a9477de71a1d309a5dc6d2f9734e5f1c) Thanks [@luxass](https://github.com/luxass)! - Use the `chart_render` tool in Pi's codemode to draw inline charts and dashboards from declarative marks such as lines and bars.
