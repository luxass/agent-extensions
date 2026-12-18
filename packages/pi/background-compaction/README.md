# @luxass/pi-background-compaction

Prepare a summary while [Pi](https://github.com/earendil-works/pi) keeps working. When Pi needs more context space, it can use that summary without pausing to write it.

## Install

```sh
pi install npm:@luxass/pi-background-compaction
```

To try the local package from the repository root, run `pi -e ./packages/pi/background-compaction`.

## Use

Keep automatic compaction enabled. The extension uses Pi's compaction settings, including model-specific overrides. It starts after a turn within 60,000 tokens of the threshold, or 35% of the threshold on smaller windows, whichever gives less lead time.

In the terminal, look for **Compaction: preparing…** and **Compaction: ready** in the status bar. Pi notifies you when it uses or discards the summary. If Pi reaches the threshold first, it waits for the request to finish. Preparation times out after two minutes.

Pi keeps the recent messages from the original snapshot and everything added since. It compacts normally if the history changes, the conversation grows by more than 40% of the threshold, or preparation fails. Manual `/compact` and overflow recovery still use Pi's own behavior.

The active model writes the summary. These requests can cost tokens even if you close the session before Pi uses the result. Unused summaries stay in memory only. Disable the extension to avoid speculative requests.
