# @luxass/pi-cost-explorer

## 0.2.4

### Patch Changes

- [#170](https://github.com/luxass/agent-extensions/pull/170) [`a636a22`](https://github.com/luxass/agent-extensions/commit/a636a22ea01ad73abd311af44b031ba8ee885c68) Thanks [@luxass](https://github.com/luxass)! - Correct the agent cost note in `/cost`. Pi's footer includes native usage records but not older custom entries. The count shows usage records, not agent runs.

## 0.2.3

### Patch Changes

- [#76](https://github.com/luxass/agent-extensions/pull/76) [`bce75cb`](https://github.com/luxass/agent-extensions/commit/bce75cbb721cfb2bec943951df6d1699ff76d0c7) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Make `/cost` respond instantly on large sessions by formatting only the visible rows and reusing them between key presses.

## 0.2.2

### Patch Changes

- [#71](https://github.com/luxass/agent-extensions/pull/71) [`79ecb22`](https://github.com/luxass/agent-extensions/commit/79ecb22c018b9d6b9896317bc0738372885861ef) Thanks [@luxass](https://github.com/luxass)! - Use the new cover image URL for the Pi package gallery.

## 0.2.1

### Patch Changes

- [#57](https://github.com/luxass/agent-extensions/pull/57) [`2fe8778`](https://github.com/luxass/agent-extensions/commit/2fe877817b1da60a125019261ce4adab6dad8e07) Thanks [@luxass](https://github.com/luxass)! - Include subagent usage in Pi's footer and session stats when `pi.appendUsage()` is available. Keep the existing format on older hosts and count both formats in `/cost`.

## 0.2.0

### Minor Changes

- [#39](https://github.com/luxass/agent-extensions/pull/39) [`f19acfb`](https://github.com/luxass/agent-extensions/commit/f19acfbc0b16cb9e6d3e3289c612695f11f06d84) Thanks [@luxass](https://github.com/luxass)! - Include the cost of agents from `@luxass/pi-subagents` in `/cost`, as the source "Agents". Each agent run is one row with its own model, and the Overview says how much went to agents.

## 0.1.0

### Minor Changes

- [#34](https://github.com/luxass/agent-extensions/pull/34) [`3b6bea8`](https://github.com/luxass/agent-extensions/commit/3b6bea8df8b9c16fdfbef69f9ebbfaf3743b0581) Thanks [@luxass](https://github.com/luxass)! - Add `/cost`, a dialog that breaks down a session's cost by model, prompt, tool, and request.
