# @luxass/pi-personal

## 0.7.0

### Minor Changes

- [#169](https://github.com/luxass/agent-extensions/pull/169) [`be4427b`](https://github.com/luxass/agent-extensions/commit/be4427bf535f015f82d3ee7172cfb20b848aac0e) Thanks [@luxass](https://github.com/luxass)! - Use `/fast` or `pi --fast` to request priority processing for GPT models on Crow and OpenAI. The footer and `/fast status` show which tier the provider reported. Priority can cost more.

### Patch Changes

- [#173](https://github.com/luxass/agent-extensions/pull/173) [`565a013`](https://github.com/luxass/agent-extensions/commit/565a0133e8511beb38b64c56d9241368f0363e71) Thanks [@luxass](https://github.com/luxass)! - Use the final token counts and service tier for the Fast mode footer and `/fast status` when a stream ends with `response.incomplete` or `response.done`.

- [#172](https://github.com/luxass/agent-extensions/pull/172) [`6722c1c`](https://github.com/luxass/agent-extensions/commit/6722c1c1cbf7fe3dc5e134eb09055bfaa6d13bf7) Thanks [@luxass](https://github.com/luxass)! - Show the Fast setting and output speed in the footer. Use `/fast status` to see the service tier the provider reported.

## 0.6.1

### Patch Changes

- [#160](https://github.com/luxass/agent-extensions/pull/160) [`47a1772`](https://github.com/luxass/agent-extensions/commit/47a1772cd8d6e50891afadc404962a700bbe39e1) Thanks [@luxass](https://github.com/luxass)! - Fix Kev failing to register in Pi because the extension loader could not resolve the System One import.

## 0.6.0

### Minor Changes

- [#157](https://github.com/luxass/agent-extensions/pull/157) [`09ba1ea`](https://github.com/luxass/agent-extensions/commit/09ba1ea545d7d19a9298c4d24ca34e80444c8b0a) Thanks [@luxass](https://github.com/luxass)! - Add an opt-in Kev System One classifier alongside Crow under Relay. Use `/login` to save the Kev endpoint and key or 1Password command in Pi instead of configuring the shell. Update any extension filters for `src/crow/index.ts` to `src/relay/crow/index.ts`.

## 0.5.0

### Minor Changes

- [#152](https://github.com/luxass/agent-extensions/pull/152) [`045d021`](https://github.com/luxass/agent-extensions/commit/045d02107971075f8bd51b2d49a37f27f2d08fc4) Thanks [@luxass](https://github.com/luxass)! - Remove the automatic continuation prompt after compaction. Pi now decides when to resume work. Manual compaction no longer starts an extra turn on its own.

  If you load `src/continue-after-compaction.ts` directly, remove that path from your configuration.

## 0.4.1

### Patch Changes

- [#153](https://github.com/luxass/agent-extensions/pull/153) [`f6494e5`](https://github.com/luxass/agent-extensions/commit/f6494e5557d048554689d926d081a2aeb64bb2e3) Thanks [@luxass](https://github.com/luxass)! - Keep Git editor settings local to common commands that can open an editor. Allow documentation searches and commit messages to mention restricted flags while still checking Git operations for hook and signing bypasses.

## 0.4.0

### Minor Changes

- [#100](https://github.com/luxass/agent-extensions/pull/100) [`9658ce9`](https://github.com/luxass/agent-extensions/commit/9658ce938c0805762a42e1fbd85b0b58d2476016) Thanks [@luxass](https://github.com/luxass)! - Replace the robot header with a card that shows Pi's logo, the version, the project, the model and thinking level, and two aligned columns of extension commands (`/resources`, `/find`, `/btw`) and key hints.

## 0.3.1

### Patch Changes

- [#82](https://github.com/luxass/agent-extensions/pull/82) [`7273ea0`](https://github.com/luxass/agent-extensions/commit/7273ea00827fd91374a6e6ae93d46a7ed2ce0e0a) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Make startup, `/new`, `/resume`, `/fork`, and `/reload` stop waiting for the Crow model refresh, and keep a much smaller models.dev price cache.

- [#82](https://github.com/luxass/agent-extensions/pull/82) [`7ddc128`](https://github.com/luxass/agent-extensions/commit/7ddc128912a189e12fa931fb37f7f6a29cef1928) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Make Crow's proactive compaction check cheap on every turn, even in long sessions, by skipping turns without tool calls and rereading settings only when they change.

- [#82](https://github.com/luxass/agent-extensions/pull/82) [`10a8d0e`](https://github.com/luxass/agent-extensions/commit/10a8d0e12982f9d1b311bd9ef7af14e4b33351ea) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Make the custom header reuse its lines between frames instead of rebuilding them and every command on each render.

## 0.3.0

### Minor Changes

- [#74](https://github.com/luxass/agent-extensions/pull/74) [`7fdc479`](https://github.com/luxass/agent-extensions/commit/7fdc4795886ebbb7b409fca062d0ff9f8338274b) Thanks [@luxass-devbox](https://github.com/apps/luxass-devbox)! - Mention skills anywhere in a prompt with `/skill:name`, with autocomplete after a mid-prompt `/`.

## 0.2.3

### Patch Changes

- [#71](https://github.com/luxass/agent-extensions/pull/71) [`79ecb22`](https://github.com/luxass/agent-extensions/commit/79ecb22c018b9d6b9896317bc0738372885861ef) Thanks [@luxass](https://github.com/luxass)! - Use the new cover image URL for the Pi package gallery.

## 0.2.2

### Patch Changes

- [`4105517`](https://github.com/luxass/agent-extensions/commit/410551742e6828297ef5ac88d662f15c3b191acc) Thanks [@luxass](https://github.com/luxass)! - Preserve Git commit signing settings for commits and rebases. Block common signing bypasses and instruct the model to ask for help when signing fails. Leave repositories with signing disabled unchanged.

## 0.2.1

### Patch Changes

- [`34b2b94`](https://github.com/luxass/agent-extensions/commit/34b2b942d28bd14524d83b0cfb1fafc6276da5c2) Thanks [@luxass](https://github.com/luxass)! - Show the remaining cooldown duration and absolute UTC retry time in Crow errors when CLIProxyAPI provides reset_seconds. Keep the original proxy error and label the timing as the next allowed retry, not a guaranteed quota reset.

- [`45f758f`](https://github.com/luxass/agent-extensions/commit/45f758f0b2599b33fecdc2742b9ac63a25e35375) Thanks [@luxass](https://github.com/luxass)! - Preserve CLIProxyAPI error messages in Crow instead of replacing rate-limit errors with a ChatGPT plan warning. When the proxy provides no message, show a neutral rate-limit or quota error.

## 0.2.0

### Minor Changes

- [#21](https://github.com/luxass/agent-extensions/pull/21) [`cb27bc7`](https://github.com/luxass/agent-extensions/commit/cb27bc7ab41545d5f96a0394510d637f8ff21f11) Thanks [@luxass](https://github.com/luxass)! - Move `/resources` from `@luxass/pi-personal` into the standalone `@luxass/pi-resources` package. Install the new package to keep the command. Preserve the active resource-loader hook and all five tabs while simplifying loader state and tab summaries. The personal header shows the shortcut only when the command is available.

  Use compact tab labels and shorter summaries on small screens. Tools starts collapsed, with `e` to show descriptions and exposure explanations.

## 0.1.3

### Patch Changes

- [#14](https://github.com/luxass/agent-extensions/pull/14) [`5afe207`](https://github.com/luxass/agent-extensions/commit/5afe207807f34b244f726264d870bfd01e8f697c) Thanks [@luxass](https://github.com/luxass)! - Add a model instruction that requires explicit user approval before adding, replacing, or upgrading dependencies. Keep routine installs of existing dependencies allowed through Socket Firewall.

- [#20](https://github.com/luxass/agent-extensions/pull/20) [`38196c2`](https://github.com/luxass/agent-extensions/commit/38196c2c143cb80f17a94b5643f33cb2ac86d9f2) Thanks [@luxass](https://github.com/luxass)! - Extract `/resources` from the custom header into its own extension within the personal package. Show all registered tools with descriptions and active status in a scrollable view.

- [#20](https://github.com/luxass/agent-extensions/pull/20) [`aaa4351`](https://github.com/luxass/agent-extensions/commit/aaa435126b4a463156299d9cbee0451fc49df548) Thanks [@luxass](https://github.com/luxass)! - Redesign `/resources` with Tools, Context, Skills, Extensions, and Diagnostics tabs. Open on Tools and support keyboard navigation, clickable tabs, mouse-wheel scrolling in fullscreen mode, and scroll position indicators. Show skills in compact columns and group extensions into Local, Packages, and Built-in sections using Pi’s source metadata. Show compact extension labels and collapsed packages by default. Add an `e` toggle for full source details and package entry paths, while keeping matching labels distinguishable. Replace the sibling-file scan and command/tool inference with a temporary resource-loader hook that reads loaded context files, skills, and extensions, including event-only extensions. Remove the manual context-file directory scan. Show registered tool exposure, preserve package source identity, format configured keys as readable hints, honor configured confirm/cancel keys, and display loader errors and warnings. Limit the dialog size on large terminals.

## 0.1.2

### Patch Changes

- [`1f3d711`](https://github.com/luxass/agent-extensions/commit/1f3d71168916d0d6a65800b6e79c223b796da8b6) Thanks [@luxass](https://github.com/luxass)! - Prepare the repository for plugins from multiple coding agents. Use host-prefixed package directories and update repository metadata and gallery URLs to agent-extensions. Package names, installation commands, and runtime behavior remain unchanged.

## 0.1.1

### Patch Changes

- [`2fe569d`](https://github.com/luxass/agent-extensions/commit/2fe569dc848612f47c52d3ddc19482c30b2a01f1) Thanks [@luxass](https://github.com/luxass)! - Redesign the custom header with an ASCII terminal-robot mascot, more spacing, clearer project and model details, and the current thinking level. Respect configured thinking shortcuts and keep session information visible in narrow panes while dropping complete shortcut hints.

  Use terminal-aware wrapping in `/resources` and label inferred resources as detected rather than claiming a complete inventory of loaded resources.

## 0.1.0

### Minor Changes

- [`d7c5bb1`](https://github.com/luxass/agent-extensions/commit/d7c5bb1ff1da86111f608729f3d4b97095208e6f) Thanks [@luxass](https://github.com/luxass)! - Add `@luxass/pi-personal` and migrate the personal Pi extensions from the dotfiles repository into the package:

  - Continue the active task after compaction.
  - Prevent interactive Git editors and block `--no-verify` hook bypasses.
  - Require Socket Firewall for package-manager installs.
  - Guard Wrangler's generated `worker-configuration.d.ts` against manual changes.
  - Show a custom session header and a `/resources` view.
  - Add the Crow CLIProxyAPI provider with login, model discovery, streaming, retry, and proactive compaction support.

  Expose each extension separately in the Pi package manifest so users can select which ones to load.
