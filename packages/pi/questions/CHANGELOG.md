# @luxass/pi-questions

## 0.3.0

### Minor Changes

- [#96](https://github.com/luxass/agent-extensions/pull/96) [`567f1eb`](https://github.com/luxass/agent-extensions/commit/567f1ebdfc0784e1a35be468744910b77445090e) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Let question options show an image, such as a chart, above their preview, with a text fallback in terminals that cannot draw images.

### Patch Changes

- [#90](https://github.com/luxass/agent-extensions/pull/90) [`c1ecb9e`](https://github.com/luxass/agent-extensions/commit/c1ecb9ef38c37c7940b78946d0bcefb22d53f018) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Make the question dialog redraw faster when an option's preview is shown beside the choices, by rendering the choices and the preview once per frame.

## 0.2.1

### Patch Changes

- [#71](https://github.com/luxass/agent-extensions/pull/71) [`79ecb22`](https://github.com/luxass/agent-extensions/commit/79ecb22c018b9d6b9896317bc0738372885861ef) Thanks [@luxass](https://github.com/luxass)! - Use the new cover image URL for the Pi package gallery.

## 0.2.0

### Minor Changes

- [#44](https://github.com/luxass/agent-extensions/pull/44) [`3a3e9b1`](https://github.com/luxass/agent-extensions/commit/3a3e9b13e8d992cf8f53b1ee18bf79b4ffe03d7d) Thanks [@luxass](https://github.com/luxass)! - Show `Waiting for answers` in Rex and other terminals that support Pi's program status while a questionnaire is open. Clear the status when the questionnaire closes.

### Patch Changes

- [#47](https://github.com/luxass/agent-extensions/pull/47) [`bcec048`](https://github.com/luxass/agent-extensions/commit/bcec04828d6bf1853bc8f4ae68bef573749d3146) Thanks [@luxass](https://github.com/luxass)! - Support Pi 1.6's read-only render output while keeping compatibility with Pi 1.5.

## 0.1.3

### Patch Changes

- [#29](https://github.com/luxass/agent-extensions/pull/29) [`42a67dd`](https://github.com/luxass/agent-extensions/commit/42a67dd429fb9a30ad8d10fcb2495b4105b01160) Thanks [@luxass](https://github.com/luxass)! - Make choices and questionnaire actions clickable in fullscreen Pi. Option labels and wrapped descriptions share one clickable area.

- [#29](https://github.com/luxass/agent-extensions/pull/29) [`38880dc`](https://github.com/luxass/agent-extensions/commit/38880dc402d6c017d74d25ff800d97ac343a4968) Thanks [@luxass](https://github.com/luxass)! - Allow up to six options per question. Return every answer as `selected` labels plus optional `custom` text and notes. Single-choice questions in a multi-question form now show a Next row, and custom text counts as soon as you type it.

## 0.1.2

### Patch Changes

- [#25](https://github.com/luxass/agent-extensions/pull/25) [`ec79f39`](https://github.com/luxass/agent-extensions/commit/ec79f39c1084c1b6ae290a3fe45f0018ab67026c) Thanks [@luxass](https://github.com/luxass)! - Show `Waiting for answers` in Herdr's agent sidebar while a questionnaire is open. Use the shared label reporter and clear labels when questions close or Pi shuts down.
- Updated dependencies [[`52e4a5c`](https://github.com/luxass/agent-extensions/commit/52e4a5cc5926a123c89267909b070fd73fff6452)]:
  - @luxass/herdr-agent-shared@0.1.0

## 0.1.1

### Patch Changes

- [`17f301b`](https://github.com/luxass/agent-extensions/commit/17f301bce7c31f2b1799856d8d63bd84b0112e1d) Thanks [@luxass](https://github.com/luxass)! - Notify Herdr's Pi integration while a questionnaire waits for answers. Clear the questionnaire's blocked state on submission, cancellation, abort, or error.

## 0.1.0

### Minor Changes

- [#16](https://github.com/luxass/agent-extensions/pull/16) [`6e4ac76`](https://github.com/luxass/agent-extensions/commit/6e4ac7607930ae7ceb6fa8fa123cef957b3ec385) Thanks [@luxass](https://github.com/luxass)! - Initial release of `@luxass/pi-questions`, an interactive questionnaire for Pi. The `ask_questions` tool supports tabbed questions, single and multiple choices, custom answers, notes, and Markdown previews.
