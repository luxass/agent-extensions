# @luxass/pi-btw

## 0.3.2

### Patch Changes

- [#176](https://github.com/luxass/agent-extensions/pull/176) [`5601bd2`](https://github.com/luxass/agent-extensions/commit/5601bd2696ce7c9827b03902129d3dba72d1b96d) Thanks [@luxass](https://github.com/luxass)! - Use Shift+Enter or Ctrl+J to add a line in the BTW popover. Enter sends the whole question.

## 0.3.1

### Patch Changes

- [#97](https://github.com/luxass/agent-extensions/pull/97) [`f9a73a4`](https://github.com/luxass/agent-extensions/commit/f9a73a45fb8c7285a8e0360eaf9b6857906b6a9e) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Count new side questions and summary requests in the main session's token and cost totals on Pi versions that support usage entries.

## 0.3.0

### Minor Changes

- [#77](https://github.com/luxass/agent-extensions/pull/77) [`91cc730`](https://github.com/luxass/agent-extensions/commit/91cc730c0f50841687d676930039d637adb409ed) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Choose the `/btw` side thread's model and thinking level with the `btw.model` and `btw.thinking` settings.

### Patch Changes

- [#77](https://github.com/luxass/agent-extensions/pull/77) [`89dbd52`](https://github.com/luxass/agent-extensions/commit/89dbd520a71445ec7496f9e90004a57d62ac567b) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Keep the `/btw` popover responsive while long answers stream, and skip redraws for thinking updates.

- [#77](https://github.com/luxass/agent-extensions/pull/77) [`7327f38`](https://github.com/luxass/agent-extensions/commit/7327f3861bcffd685be32d0c025075b00d3f8864) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Answer the first `/btw` question sooner when you open the popover again in the same session.

## 0.2.3

### Patch Changes

- [#71](https://github.com/luxass/agent-extensions/pull/71) [`79ecb22`](https://github.com/luxass/agent-extensions/commit/79ecb22c018b9d6b9896317bc0738372885861ef) Thanks [@luxass](https://github.com/luxass)! - Use the new cover image URL for the Pi package gallery.

## 0.2.2

### Patch Changes

- [#47](https://github.com/luxass/agent-extensions/pull/47) [`bcec048`](https://github.com/luxass/agent-extensions/commit/bcec04828d6bf1853bc8f4ae68bef573749d3146) Thanks [@luxass](https://github.com/luxass)! - Support Pi 1.6's read-only render output while keeping compatibility with Pi 1.5.

## 0.2.1

### Patch Changes

- [`1f3d711`](https://github.com/luxass/agent-extensions/commit/1f3d71168916d0d6a65800b6e79c223b796da8b6) Thanks [@luxass](https://github.com/luxass)! - Prepare the repository for plugins from multiple coding agents. Use host-prefixed package directories and update repository metadata and gallery URLs to agent-extensions. Package names, installation commands, and runtime behavior remain unchanged.

## 0.2.0

### Minor Changes

- [`cb798bc`](https://github.com/luxass/agent-extensions/commit/cb798bc86c2af78f32bdb92ef0c9d0d0bcb1a68c) Thanks [@luxass](https://github.com/luxass)! - Add `btw.tools` settings to configure the side conversation's built-in tool access independently of the main chat. Keep the read-only defaults when unset, allow an empty list to disable all tools, and reject invalid tool names. Use Pi's merged user and trusted project settings, and update the side prompt to describe the tools actually enabled.

### Patch Changes

- [`ab869a7`](https://github.com/luxass/agent-extensions/commit/ab869a78e06340357c4f13f6cc3f862421d5f05a) Thanks [@luxass](https://github.com/luxass)! - Add mouse wheel and trackpad scrolling, plus a clickable and draggable scrollbar, to fullscreen BTW popovers. Keep the viewport steady while answers stream, and preserve popup borders and the scroll position counter at narrow widths.

  Fix side conversations with extension-registered providers such as Crow by copying their authentication and streaming handlers without loading their tools or lifecycle hooks.

## 0.1.2

### Patch Changes

- [`d360d67`](https://github.com/luxass/agent-extensions/commit/d360d677c4614dea806303bae5e5d91e577a2b98) Thanks [@luxass](https://github.com/luxass)! - Add PNG cover URLs to the Pi package gallery metadata.

- [`ca0ca13`](https://github.com/luxass/agent-extensions/commit/ca0ca138db5cf0838d1ed548993f8320fe61da42) Thanks [@luxass](https://github.com/luxass)! - Update dependencies

## 0.1.1

### Patch Changes

- [`cb0f5f1`](https://github.com/luxass/agent-extensions/commit/cb0f5f1b6e8bae2c8c86119b3a2cfcb23f371702) Thanks [@luxass](https://github.com/luxass)! - Declare the MIT license and include the license text in each published package.

- [`beac420`](https://github.com/luxass/agent-extensions/commit/beac420041c6718261e49a522d157bb58e8216c0) Thanks [@luxass](https://github.com/luxass)! - Clarify package descriptions and add Pi extension and feature-specific keywords for package discovery.

## 0.1.0

### Minor Changes

- [`9cca545`](https://github.com/luxass/agent-extensions/commit/9cca5451138d8c266d2607ad413ec47cf5306a24) Thanks [@luxass](https://github.com/luxass)! - Add `/btw` for side questions in a popover. The side thread sees the main conversation, uses read-only tools, and can inject a summary into the main chat when closed.
