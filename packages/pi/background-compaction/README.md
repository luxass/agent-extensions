# @luxass/pi-background-compaction

Pi can prepare a summary while the agent keeps working. When the conversation needs more space, Pi can use the prepared summary instead of stopping to write one.

## Install

```sh
pi install npm:@luxass/pi-background-compaction
```

To try the local package from the repository root, run `pi -e ./packages/pi/background-compaction`.

Keep automatic compaction enabled in Pi. No other setup is required. Run `/background-compaction` to see the current state, context usage, preparation and application thresholds, and whether idle compaction is on.

## When Pi compacts

On a 500,000-token model with a small first prompt, preparation starts at 365,000 tokens. At the first turn boundary at or above 425,000 tokens, the extension uses the summary. Pi keeps the response that followed the summarized input and everything added since, including tool results.

The extension reserves 15% of the context window or Pi's default reserve, whichever is larger. If you set `compaction.reserveTokens` globally or for the current model, the extension uses your value instead. After compaction, preparation starts halfway from the first measured prompt to the application threshold, but never more than 60,000 tokens early.

The status bar shows when Pi is preparing, ready, waiting, or has applied the summary. If a single turn crosses both thresholds, Pi may have to wait. All requests for one preparation share a two-minute deadline. Manual `/compact`, overflow recovery and Pi's own automatic threshold remain available.

## Cost and reliability

The active model writes the summary. The extension tries to reuse the latest prompt cache when the adapter supports it and the input matches. Otherwise it uses Pi's standard summary request. Cache hits are not guaranteed. Replaying a long prompt on a cold cache can cost more than a standard request.

When Pi reports the input size of a matching request, the extension uses that measurement to budget the summary. Otherwise it estimates the request size. It caps output at the model limit or 32,768 tokens, whichever is smaller, and leaves room for estimation error.

If the provider rejects the replay as too large, the extension tries Pi's standard request. If that still cannot fit, it can shorten long tool outputs and replies, then omit older exchanges. It keeps the previous checkpoint and latest user turn. If those cannot fit, it leaves compaction to Pi.

Your provider may charge for a summary even if you never use it. Prepared summaries stay in memory until applied or discarded. The extension discards a checkpoint if the history changes or the new conversation exceeds 40% of the application threshold.

If a reply lacks the expected headings, the extension asks once more for the required format. After a failed attempt, it waits for a new snapshot before trying again. After two failed attempts in one cycle, it leaves compaction to Pi. A saved summary can still omit details.

## Subagents

When applying a checkpoint, the extension lists active and recently finished `pi-subagents` runs from the current branch. It includes at most 20 runs, up to 10 of them finished. The list records only task names, run numbers and last known statuses, not prompts or results. The subagent extension still manages resuming agents and delivering results.

## Idle compaction

Idle compaction is off by default. To allow paid preparation while you are away, add this setting to `~/.pi/agent/settings.json` and restart Pi:

```json
{
  "backgroundCompaction": { "idle": true }
}
```

For a top-level session with at least 200,000 measured input tokens, preparation starts at 90% of the model's prompt cache lifetime. The extension checks cache settings on the outgoing request before falling back to Pi's model metadata. It recognizes explicit prompt cache lifetimes and ephemeral message markers. It respects disabled caching and skips known lifetimes below 30 minutes. If the lifetime is unknown, it prepares after 54 minutes of inactivity and treats the session as cold after one hour.

On the first regular prompt after that deadline, Pi can apply a ready summary. It never waits for idle preparation or requests a replacement on return. Idle preparation uses Pi's recent-history setting. The extension skips child and forked sessions, queued messages, and active jobs reported by `pi-subagents`. Pi has no shared registry for other extensions' background jobs.
