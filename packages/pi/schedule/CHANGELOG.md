# @luxass/pi-schedule

## 0.2.1

### Patch Changes

- [#165](https://github.com/luxass/agent-extensions/pull/165) [`114c7ff`](https://github.com/luxass/agent-extensions/commit/114c7ffe1e0011120983973c88ec3eb610504ba1) Thanks [@luxass](https://github.com/luxass)! - Show one row per job in `/schedule` and preview the selected prompt or command below the list. Press Space to read the full command and prompt without opening the cancellation dialog.

## 0.2.0

### Minor Changes

- [#162](https://github.com/luxass/agent-extensions/pull/162) [`17e55c1`](https://github.com/luxass/agent-extensions/commit/17e55c1b593235c820254abce8dc2d5f779a9aac) Thanks [@luxass](https://github.com/luxass)! - Watch a background command for completion or new output without starting a model turn for each status check. Use `/schedule` to see and cancel watches alongside timed jobs.

## 0.1.1

### Patch Changes

- [#71](https://github.com/luxass/agent-extensions/pull/71) [`79ecb22`](https://github.com/luxass/agent-extensions/commit/79ecb22c018b9d6b9896317bc0738372885861ef) Thanks [@luxass](https://github.com/luxass)! - Use the new cover image URL for the Pi package gallery.

## 0.1.0

### Minor Changes

- [#59](https://github.com/luxass/agent-extensions/pull/59) [`a8209ee`](https://github.com/luxass/agent-extensions/commit/a8209ee51981a16e3061544c9ed4f1604a3fd685) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Add `@luxass/pi-schedule`. Ask Pi to run a prompt later or on a repeat. Due jobs start a turn when Pi is idle, wait while it works, and survive `/reload` and `/resume`. `skip_if_late` skips runs that would start too late, such as a merge after Pi was closed. `/schedule` lists and cancels jobs, and the footer counts down to the next one.
