# @luxass/pi-subagents

## 0.2.4

### Patch Changes

- [#99](https://github.com/luxass/agent-extensions/pull/99) [`a0140fe`](https://github.com/luxass/agent-extensions/commit/a0140febe6e8e07d19301f01d029ee60abac3e9e) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Update Pi's main cost total after each finished subagent reply on Pi 1.8 and later. Keep the separate agent cost subtotal on older Pi versions.

## 0.2.3

### Patch Changes

- [#92](https://github.com/luxass/agent-extensions/pull/92) [`048ed20`](https://github.com/luxass/agent-extensions/commit/048ed202e5bbd3f95845398b3536b3c2ecc39282) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Keep Pi responsive while agents stream replies: redraw only when an agent's progress changes, and reuse finished `Agent` cards instead of drawing them again on every frame.

- [#92](https://github.com/luxass/agent-extensions/pull/92) [`4c26292`](https://github.com/luxass/agent-extensions/commit/4c26292285870702a45c72ebaceddf327514ea5b) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Make the `/agents` conversation view fast on long transcripts: new messages no longer redraw the whole conversation, and a finished agent's conversation loads in the background instead of freezing the terminal.

## 0.2.2

### Patch Changes

- [#71](https://github.com/luxass/agent-extensions/pull/71) [`79ecb22`](https://github.com/luxass/agent-extensions/commit/79ecb22c018b9d6b9896317bc0738372885861ef) Thanks [@luxass](https://github.com/luxass)! - Use the new cover image URL for the Pi package gallery.

## 0.2.1

### Patch Changes

- [#57](https://github.com/luxass/agent-extensions/pull/57) [`2fe8778`](https://github.com/luxass/agent-extensions/commit/2fe877817b1da60a125019261ce4adab6dad8e07) Thanks [@luxass](https://github.com/luxass)! - Include subagent usage in Pi's footer and session stats when `pi.appendUsage()` is available. Keep the existing format on older hosts and count both formats in `/cost`.

## 0.2.0

### Minor Changes

- [#52](https://github.com/luxass/agent-extensions/pull/52) [`c52af47`](https://github.com/luxass/agent-extensions/commit/c52af47f7a36c0679ebb44f298b40c9cbdcd4d4f) Thanks [@luxass](https://github.com/luxass)! - Report each running subagent to Rex by task name instead of sending a single count. Clear each status when that subagent finishes or stops.

### Patch Changes

- [#51](https://github.com/luxass/agent-extensions/pull/51) [`d3a8c47`](https://github.com/luxass/agent-extensions/commit/d3a8c4761530fdb6379b14053cce82556f11b8c9) Thanks [@luxass](https://github.com/luxass)! - Deliver background results only to branches that started the run and have not received it. Switching branches with `/tree` no longer sends results to an unrelated conversation.

## 0.1.1

### Patch Changes

- [#48](https://github.com/luxass/agent-extensions/pull/48) [`3abf34f`](https://github.com/luxass/agent-extensions/commit/3abf34f70fe9e3ff3c0f27f989f48aee01065821) Thanks [@luxass](https://github.com/luxass)! - Install `pi-schema` as a runtime dependency so Pi can load Subagents from npm.

## 0.1.0

### Minor Changes

- [#39](https://github.com/luxass/agent-extensions/pull/39) [`e73b143`](https://github.com/luxass/agent-extensions/commit/e73b143632462219af2f47341447c747dfa4db59) Thanks [@luxass](https://github.com/luxass)! - Add `@luxass/pi-subagents`: delegate tasks to named agents, receive their results in the chat, and follow their conversations in `/agents`.

- [#45](https://github.com/luxass/agent-extensions/pull/45) [`de27fd5`](https://github.com/luxass/agent-extensions/commit/de27fd51449bf8521fff0802f9e467d81d5fc5d2) Thanks [@luxass](https://github.com/luxass)! - Report running subagents to Rex even after Pi's main turn ends. Clear the report when the last running subagent finishes or is stopped.

### Patch Changes

- [#47](https://github.com/luxass/agent-extensions/pull/47) [`bcec048`](https://github.com/luxass/agent-extensions/commit/bcec04828d6bf1853bc8f4ae68bef573749d3146) Thanks [@luxass](https://github.com/luxass)! - Support Pi 1.6's read-only render output while keeping compatibility with Pi 1.5.
