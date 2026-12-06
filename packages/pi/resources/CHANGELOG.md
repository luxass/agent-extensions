# @luxass/pi-resources

## 0.1.2

### Patch Changes

- [#89](https://github.com/luxass/agent-extensions/pull/89) [`9c39d61`](https://github.com/luxass/agent-extensions/commit/9c39d6116231a5e7b2dc0bf0fcfad32772ebe175) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Make scrolling in `/resources` smooth with many expanded tools by reusing each tab's wrapped lines instead of rebuilding them on every key press.

## 0.1.1

### Patch Changes

- [#71](https://github.com/luxass/agent-extensions/pull/71) [`79ecb22`](https://github.com/luxass/agent-extensions/commit/79ecb22c018b9d6b9896317bc0738372885861ef) Thanks [@luxass](https://github.com/luxass)! - Use the new cover image URL for the Pi package gallery.

## 0.1.0

### Minor Changes

- [#21](https://github.com/luxass/agent-extensions/pull/21) [`cb27bc7`](https://github.com/luxass/agent-extensions/commit/cb27bc7ab41545d5f96a0394510d637f8ff21f11) Thanks [@luxass](https://github.com/luxass)! - Move `/resources` from `@luxass/pi-personal` into the standalone `@luxass/pi-resources` package. Install the new package to keep the command. Preserve the active resource-loader hook and all five tabs while simplifying loader state and tab summaries. The personal header shows the shortcut only when the command is available.

  Use compact tab labels and shorter summaries on small screens. Tools starts collapsed, with `e` to show descriptions and exposure explanations.
