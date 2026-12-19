# @luxass/pi-background-compaction

Prepare a summary while [Pi](https://github.com/earendil-works/pi) keeps working. When Pi needs more context space, it can use that summary without pausing to write it.

## Install

```sh
pi install npm:@luxass/pi-background-compaction
```

To try the local package from the repository root, run `pi -e ./packages/pi/background-compaction`.

## Use

Keep automatic compaction enabled. By default, the extension reserves 15% of the context window, or Pi's default reserve if that is larger. If you set `compaction.reserveTokens` globally or for the current model, the extension uses your value instead. It does not change your Pi settings.

After each compaction, the extension measures the first prompt. It starts the next summary halfway between that measurement and the application threshold, but never more than 60,000 tokens early. With a 500,000-token window and a first prompt below 305,000 tokens, preparation starts at 365,000. At the first turn boundary at or above 425,000 tokens, the extension applies the summary. If a single turn crosses both marks, it can start and wait for the summary at that boundary. Pi still handles its own automatic threshold and overflow recovery.

In the terminal, look for **Compaction: preparing…** and **Compaction: ready** in the status bar. Pi notifies you when it uses or discards the summary. If Pi reaches the threshold first, it waits for the request to finish. Preparation times out after two minutes.

Automatic preparation summarizes the input to the latest measured response. Pi keeps that response and everything after it, including tool results. The extension does not switch to the summary until compaction is due.

If the saved history changes or the new conversation exceeds 40% of the threshold, the extension drops the old summary and can prepare a new one. It rejects replies without a recognizable Pi summary heading. It retries only on a newer response and stops after two failures in the same cycle. If there is no usable summary, Pi compacts normally. Manual `/compact` and overflow recovery still use Pi's own behavior.

## Test without filling the context window

Use a throwaway conversation. The test makes real model requests and saves a real compaction in the session. It does not change your settings.

1. Send `Remember the word ORCHID. Reply only ONE.`
2. Run `/background-compaction test`. Preparation starts immediately if the session has enough history.
3. When the status says **Compaction: ready**, send `Reply only TWO.` Pi applies the summary at the end of the next successful turn.
4. Ask `What word did I ask you to remember?` Then run `/background-compaction stats`.

The four rows show the visible conversation before and after preparation, then before and after application. Token estimates exclude fixed instructions and tools. **Verified** means Pi saved the expected summary and boundary and kept the later conversation entries. It does not check the accuracy of the summary. Run `/background-compaction defaults` to clear the display.

The two thresholds apply for one cycle. Use token counts (`2000`), thousands (`2k`), or percentages of the model's context window (`1%`). The start must be positive and below the apply threshold. The apply threshold cannot exceed the extension's automatic threshold.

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

Compare the first main request after application with the next few requests. A changed conversation prefix can reduce reuse on the first request. A new subagent can also start cold. Compare successive requests from the same agent.

## Prompt cache reuse

By default, the extension tries to reuse the complete latest model input, including system instructions, tool definitions, and recent messages. It appends Pi's summary instructions and disables tool calls. Codex uses a separate HTTP stream so the summary does not continue the main conversation's WebSocket.

Supported routes include Crow's Codex adapter, OpenAI Codex Responses, OpenAI Responses and Completions, Azure OpenAI Responses, Anthropic Messages, Mistral Conversations, and Google's Generative AI, Vertex, and Interactions APIs. Provider support for cache reads varies. The extension uses Pi's standard summary request if the input does not match, contains unsupported media, cannot fit, needs two separate summaries, or uses an unsupported route.

The extension uses the model's prompt cache lifetime for Pi's retention tier when available. Otherwise it assumes five minutes for active work. It skips new automatic preparation when fewer than 30 seconds remain. To use only Pi's standard summary prompt, start Pi with `--no-background-compaction-cache`. The previous `--background-compaction-cache` flag is no longer necessary.

## Idle compaction (opt-in)

Idle compaction is off by default. Enabling it allows paid requests while you are away. To enable it for every session, add this key to `~/.pi/agent/settings.json` and restart Pi:

```json
{
  "backgroundCompaction": { "idle": true }
}
```

Check `/background-compaction status` for **idle compaction on**. To enable it for one session instead, use the flag:

```sh
pi -e ./packages/pi/background-compaction --background-compaction-idle
```

For a top-level session with at least 200,000 measured input tokens, Pi can prepare a summary at 90% of the model's cache lifetime. Known lifetimes below 30 minutes are excluded. If the lifetime is unknown, the extension prepares after 54 minutes of inactivity and considers the session cold after one hour.

On the first regular prompt after that deadline, Pi applies a ready summary before sending the prompt. It does not wait for an unfinished idle summary or request a replacement on return. Idle preparation keeps recent history using Pi's retention setting. The extension skips child and forked sessions, queued messages, and active jobs reported by `pi-subagents`. Pi has no shared registry for other extensions' background jobs.

## Cost

The active model writes the summary. These requests can cost tokens even if you close the session before Pi uses the result. Unused summaries stay in memory only. Replaying a long prompt on a cold cache can cost more than Pi's shorter summary request. Disable the extension to avoid speculative requests.
