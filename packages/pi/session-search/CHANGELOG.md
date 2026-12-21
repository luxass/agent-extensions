# @luxass/pi-session-search

## 0.2.0

### Minor Changes

- [#156](https://github.com/luxass/agent-extensions/pull/156) [`0d8131a`](https://github.com/luxass/agent-extensions/commit/0d8131a604cc454b9768e8db68d8056e932cc5c6) Thanks [@luxass](https://github.com/luxass)! - Show search results beside a preview on wide terminals. With Message Pins installed, use Alt+P in `/find` to toggle a pin and `is:pinned` to filter saved messages in the current session.

### Patch Changes

- Updated dependencies [[`0d8131a`](https://github.com/luxass/agent-extensions/commit/0d8131a604cc454b9768e8db68d8056e932cc5c6)]:
  - @luxass/message-browser@0.1.0

## 0.1.3

### Patch Changes

- [#103](https://github.com/luxass/agent-extensions/pull/103) [`5923ebc`](https://github.com/luxass/agent-extensions/commit/5923ebcbc358e04ff6399cf205671dae03465eca) Thanks [@luxass](https://github.com/luxass)! - Fix `/find-all` failing to start its worker when the extension path contains a symlink.

## 0.1.2

### Patch Changes

- [#79](https://github.com/luxass/agent-extensions/pull/79) [`0d39627`](https://github.com/luxass/agent-extensions/commit/0d39627479b5d281aad4eff443018c0301632e7e) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Make `/find` and `/find-all` faster on large sessions: the picker reuses its rows between key presses, and opening a match does less work to find it in the transcript.

- [#79](https://github.com/luxass/agent-extensions/pull/79) [`b2ee0d5`](https://github.com/luxass/agent-extensions/commit/b2ee0d5c3ec669d34525d4dda4d1503f8764d999) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Show `/find-all` results sooner when it is opened again, and fill its list with more matches from other sessions.

## 0.1.1

### Patch Changes

- [#71](https://github.com/luxass/agent-extensions/pull/71) [`79ecb22`](https://github.com/luxass/agent-extensions/commit/79ecb22c018b9d6b9896317bc0738372885861ef) Thanks [@luxass](https://github.com/luxass)! - Use the new cover image URL for the Pi package gallery.

## 0.1.0

### Minor Changes

- [#62](https://github.com/luxass/agent-extensions/pull/62) [`a7aaa20`](https://github.com/luxass/agent-extensions/commit/a7aaa204c6de72496989242d998278800b55a017) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Copy a match with Ctrl-X, or insert it into the prompt with Alt-Enter, without leaving the current session.

- [#62](https://github.com/luxass/agent-extensions/pull/62) [`6da6380`](https://github.com/luxass/agent-extensions/commit/6da6380201f0d6f487fb0cb13500fc98ddeaf835) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - `/find-all` shows the open session's newest messages right away, without waiting for the index.

- [#62](https://github.com/luxass/agent-extensions/pull/62) [`f5438e2`](https://github.com/luxass/agent-extensions/commit/f5438e2b8e8643e9a19a52cc506328b82774d039) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Add `@luxass/pi-session-search`. `/find` searches every branch of the current session, and `/find-all` searches every Pi session on this machine through a local index. Filter by role, tool, working directory, session name, or time, preview each match, and press Enter to jump to it, switching branch or session after asking.
