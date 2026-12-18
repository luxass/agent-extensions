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

## Test without filling the context window

Use a throwaway conversation. The test makes real model requests and saves a real compaction in the session. It does not change your settings.

1. Send `Remember the word ORCHID. Reply only ONE.`
2. Run `/background-compaction test`. Preparation starts immediately if the session has enough history.
3. When the status says **Compaction: ready**, send `Reply only TWO.` Pi applies the summary at the end of the next successful turn.
4. Ask `What word did I ask you to remember?` Then run `/background-compaction stats`.

The four rows show the visible conversation before and after preparation, then before and after application. Token estimates exclude fixed instructions and tools. **Verified** means Pi saved the expected summary and boundary and kept the later conversation entries. It does not check the accuracy of the summary. Run `/background-compaction defaults` to clear the display.

The two thresholds apply for one cycle. Use token counts (`2000`), thousands (`2k`), or percentages of the model's context window (`1%`). The start must be positive and below the apply threshold. The apply threshold cannot exceed Pi's automatic threshold.

| Command                                                              | Action                                                                                                                                        |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `/background-compaction status`                                      | Show current usage, state, and thresholds. This is also the default command.                                                                  |
| `/background-compaction thresholds 2k 4k`                            | Prepare at 2,000 tokens and apply at 4,000 for one test.                                                                                      |
| `/background-compaction prepare`                                     | Start a summary now without waiting for the start threshold.                                                                                  |
| `/background-compaction apply`                                       | Use the prepared summary. If Pi cannot compact such a short conversation directly, send one more message to apply it at the end of that turn. |
| `/background-compaction cancel` or `/background-compaction defaults` | Discard the pending summary and restore default thresholds. This cannot undo a saved compaction.                                              |
| `/background-compaction stats`                                       | Show session counts, preparation and wait times, and estimated net context tokens saved.                                                      |

If there is too little history for Pi's normal retention setting, manual preparation and test thresholds keep the most recent valid message boundary instead. A summary can be longer than a short conversation, so estimated savings can be negative. The estimate compares conversation text, not billing.

## Check cache reuse

Run `/background-compaction cache` after a few turns. It shows the last 12 recorded requests, including main replies, subagent usage reported to Pi, and summaries. The fraction is cached input divided by all input (including cache writes). Missing or empty usage shows as unknown. These are provider reports, not a guarantee of caching.

Compare the first main request after application with the next few requests. A changed conversation prefix can reduce reuse on the first request. A new subagent can also start cold. Compare successive requests from the same agent. Pi uses a separate summarization prompt, so the summary can have zero cache reads even when the main session has hits.

## Experimental summary cache reuse

To try it locally with Crow's Codex Responses adapter, run:

```sh
pi -e ./packages/pi/background-compaction --background-compaction-cache
```

This experiment is off by default. It reuses the main session's cache key and sends the matching conversation prefix, including the system prompt and tool definitions, on a separate HTTP stream. It disables tool calls for the summary. Pi still writes the checkpoint and keeps the recent messages.

The extension uses Pi's usual request if it cannot match the prefix, the last prompt is at least five minutes old, the prefix contains images, or Pi needs separate history and partial-turn summaries. Other adapters keep their normal behavior. A cold cache can make the longer prompt more expensive. Compare the number of uncached tokens as well as the hit rate.

## Cost

The active model writes the summary. These requests can cost tokens even if you close the session before Pi uses the result. Unused summaries stay in memory only. Disable the extension to avoid speculative requests.
