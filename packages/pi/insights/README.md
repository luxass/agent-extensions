# @luxass/pi-insights

Explore local [Pi](https://pi.dev) session history independently of [Cost Explorer](../cost-explorer/README.md).

## Install

After publication, run `pi install npm:@luxass/pi-insights`.

To load the extension from this checkout, run `pi -e ./packages/pi/insights`.

## Use

### Trace the active branch

Run `/trace` to see how prompt size, cache reuse, request cost, and output change across assistant requests. Press Enter to browse events. With [Pi Charts](../charts/README.md) component support, the dashboard shows one or two plots at a time. Use `[` and `]` to change plots. Press `c` to hide or show charts. Without inline images or a compatible version of Charts, the native table opens directly. Press `r` to refresh or Esc to close.

Request numbers follow the active branch from the first reply. Prompt size includes input, cache reads, and cache writes. Cache reuse is the fraction of that prompt read from cache. Dashed lines mark compactions between requests. The trace uses only assistant usage, not the cost of summaries, agents, or tools. It sends no message or tool content to the viewer.

Above 240 requests, the chart samples the branch in groups. It keeps both ends of each group, the largest prompt, highest cost, longest output, and lowest cache reuse. It marks the last 12 distinct compaction boundaries and keeps the requests on both sides of each line.

Run `/trace events` to browse all requests and compactions, or `/trace events 42` to inspect request 42. Select an event to see its details and step backward or forward. For a compaction, compare the prompt sizes of the surrounding requests. Browsing does not move your session.

Pi cannot scroll to a message through its public API. To continue from an earlier completed reply or compaction, select `Move session here…` and confirm. Pi changes the active branch without a summary. Later entries remain in `/tree`.
