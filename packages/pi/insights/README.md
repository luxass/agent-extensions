# @luxass/pi-insights

Explore local [Pi](https://pi.dev) session history independently of [Cost Explorer](../cost-explorer/README.md).

## Install

After publication, run `pi install npm:@luxass/pi-insights`.

To load the extension from this checkout, run `pi -e ./packages/pi/insights`.

## Use

The three commands open the same dashboard. `/insights` opens Overview, `/trace` opens Trace, and `/compare` opens Compare with the session picker.

Use ← and → or Tab and Shift+Tab to switch views. Use ↑ and ↓ or Page Up and Page Down to scroll tables. Press `r` to refresh the data or Esc to close. The dashboard loads each view when you first open it.

### Cross-session insights

Run `/insights [7d|30d] [project]`. The default covers all projects for seven local calendar days, from midnight on the first day through now. `/insights 30d project` limits the report to sessions for the current working directory. `/insights project` uses seven days.

The dashboard shows daily spend, token counts, the cache hit rate, and spend by project and model. In project mode, spend by source replaces spend by project. Overview shows the top six and groups the rest under Other. Open Projects, Sources or Models to see the full table. Charts in these tabs show up to 12 entries. Press `c` to see the table.

- The command reads the current session from memory instead of its file. It scans regular `.jsonl` files in Pi's sessions folder, its direct subfolders, and the active session directory. It skips symbolic links. The scan runs on demand and stops when the session closes. It writes no files or session entries.
- Totals cover all branches and use the same usage sources as `/cost`. Each record uses its message time if available. Other records use the entry time. A session can span several days. Zero-cost records still count toward token totals.
- Within the selected scope, matching entry IDs, times, sources, models and usage count once across copies and forks. The earliest session gets the spend. Copies with new entry IDs can count twice.
- Unreadable files and malformed records, including legacy records without IDs, can leave gaps. The report flags partial data. Charts receive totals, short project names and model labels, not prompts or session paths.

### Compare two sessions

Run `/compare` in Pi. Press Enter to use the current session from memory, then select a saved session from this project. To compare two saved sessions, select a saved session in each list. Press Esc in either list to cancel.

This is a historical comparison, not a benchmark. Both sides include all session branches. Recorded costs and tokens use the same sources as `/cost`. The token counts separate input, output, cache reads, and cache writes. A request with tokens and zero reported cost can mean a missing price or a confirmed zero charge. Model requests count assistant replies only. Tool attempts count requested calls. Error results count only the results that Pi marked as errors.

The span runs from the first message entry to the last and includes idle time. Request time and tool time each sum the durations that Pi recorded. Parallel tools can overlap. A missing duration makes that sum unavailable. The table shows `n/a` for unavailable values. The dashboard omits them.

When you switch to Compare from another tab, press Enter to select sessions. You can also press Enter to select a new pair. Pi lists local sessions only when you start a selection. It does not change sessions or call a model. With [Pi Charts](../charts/README.md) and terminal image support, the dashboard shows a chart. The chart uses the list numbers and totals, not names, paths, or message text. Otherwise, Pi shows a text table.

### Trace the active branch

Run `/trace` to see how prompt size, cache reuse, request cost, and output change across assistant requests. Press Enter to browse events. With [Pi Charts](../charts/README.md) component support, the dashboard shows one or two plots at a time. Use `[` and `]` to change plots. Press `c` to hide or show charts. Without inline images or a compatible version of Charts, the native table opens directly. Press `r` to refresh or Esc to close.

Request numbers follow the active branch from the first reply. Prompt size includes input, cache reads, and cache writes. Cache reuse is the fraction of that prompt read from cache. Dashed lines mark compactions between requests. The trace uses only assistant usage, not the cost of summaries, agents, or tools. It sends no message or tool content to the viewer.

Above 240 requests, the chart samples the branch in groups. It keeps both ends of each group, the largest prompt, highest cost, longest output, and lowest cache reuse. It marks the last 12 distinct compaction boundaries and keeps the requests on both sides of each line.

Run `/trace events` to browse all requests and compactions, or `/trace events 42` to inspect request 42. Select an event to see its details and step backward or forward. For a compaction, compare the prompt sizes of the surrounding requests. Browsing does not move your session.

Pi cannot scroll to a message through its public API. To continue from an earlier completed reply or compaction, select `Move session here…` and confirm. Pi changes the active branch without a summary. Later entries remain in `/tree`.
