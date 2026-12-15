# @luxass/pi-cost-explorer

See where a [Pi](https://pi.dev) session spent its money. The cost explorer breaks the session down by model, prompt, tool, and request in a tabbed dialog.

Run `/insights` to see [spend and usage across local sessions](#cross-session-insights).

## Install

```sh
pi install npm:@luxass/pi-cost-explorer
```

To try the extension from this checkout:

```sh
pi -e ./packages/pi/cost-explorer
```

## Cross-session insights

Run `/insights [7d|30d] [project]`. The default covers all projects for seven local calendar days, from midnight on the first day through now. `/insights 30d project` limits the report to sessions for the current working directory. `/insights project` uses seven days.

The dashboard shows daily spend, token counts, the cache hit rate, and spend by project and model. In project mode, spend by source replaces spend by project. The rankings show the top six and group the rest under Other. If `@luxass/pi-charts` is missing or cannot show the dashboard, Pi displays a text report.

- The command reads the current session from memory instead of its file. It scans regular `.jsonl` files in Pi's sessions folder, its direct subfolders, and the active session directory. It skips symbolic links. The scan runs on demand and stops when the session closes. It writes no files or session entries.
- Totals cover all branches and use the same usage sources as `/cost`. Each record uses its message time if available. Other records use the entry time. A session can span several days. Zero-cost records still count toward token totals.
- Within the selected scope, matching entry IDs, times, sources, models and usage count once across copies and forks. The earliest session gets the spend. Copies with new entry IDs can count twice.
- Unreadable files and malformed records, including legacy records without IDs, can leave gaps. The report flags partial data. Charts receive totals, short project names and model labels, not prompts or session paths.

## Use

Run `/cost` in Pi's terminal interface. The dialog has five tabs:

- **Overview** shows the total cost, token counts, and the cost split between input, output, cache reads, and cache writes. It also shows the cache hit rate, averages, a cost-over-time sparkline, cost by source, and the most expensive model, prompt, and tool.
- **Models** shows requests, tokens, cache hit rate, and cost for each provider and model.
- **Turns** lists each prompt you sent with the cost of everything it caused. Press Enter to see the prompt's breakdown and each usage record.
- **Tools** shows calls, errors, run time, and cost for each tool.
- **Requests** lists every priced event in time order. Press Enter to see its full token and cost breakdown.

The totals use the same sources as Pi's `/session` command: model responses, usage that tools report for their own model calls, background usage such as cache warming, and compaction and branch summaries.

If you use `@luxass/pi-subagents`, the totals include its usage under "Agents". New native usage records show each finished model reply. Older records can report a whole run in one row. Native usage records also count in Pi's footer and `/session`. Custom entries from older Pi versions count in `/cost` but not in Pi's totals.

A Pi session branches when you go back to an earlier message and continue from there. These session branches are not Git branches. By default the dialog covers every session branch, and rows from other branches are dimmed. Press `b` to show only the current branch. While the dialog is open, it refreshes after each turn.

| Controls                     | Action                                                   |
| ---------------------------- | -------------------------------------------------------- |
| Left, Right, Tab, Shift+Tab  | Switch tabs.                                             |
| `1`–`5`                      | Jump to a tab.                                           |
| Up, Down, Page Up, Page Down | Move the selection or scroll.                            |
| Home, End                    | Go to the first or last row.                             |
| Enter                        | Open the selected prompt or request.                     |
| Esc                          | Go back from a detail screen, or close.                  |
| `s`                          | Switch between the two sort orders of a list.            |
| `b`                          | Switch between all session branches and the current one. |
| `r`                          | Refresh.                                                 |
| `q`                          | Close.                                                   |
| Click or mouse wheel         | Switch tabs, select or open rows, or scroll.             |

Mouse input works in fullscreen mode only.

### Limits

- Costs come from the prices in Pi's model configuration. If a model has no price, its requests show $0 and the Overview shows a warning.
- The **≈ Calling** column in Tools is an estimate. One request can call several tools, so it splits the request's cost evenly between them. The **Nested** column is exact: it is usage that a tool reports for its own model calls, for example subagents.

## Trace the active branch

Run `/trace` to see how prompt size, cache reuse, request cost, and output change across assistant requests. The dashboard uses [`@luxass/pi-charts`](../charts/README.md). If the viewer or terminal cannot show the image, Pi shows a text summary instead.

Request numbers follow the active branch from the first reply. Prompt size includes input, cache reads, and cache writes. Cache reuse is the fraction of that prompt read from cache. Dashed lines mark compactions between requests. The trace uses only assistant usage, not the cost of summaries, agents, or tools. It sends no message or tool content to the viewer.

Above 240 requests, the chart samples the branch in groups. It keeps both ends of each group, the largest prompt, highest cost, longest output, and lowest cache reuse. It marks the last 12 distinct compaction boundaries and keeps the requests on both sides of each line.

Run `/trace events` to browse all requests and compactions, or `/trace events 42` to inspect request 42. Select an event to see its details and step backward or forward. For a compaction, compare the prompt sizes of the surrounding requests. Browsing does not move your session.

Pi cannot scroll to a message through its public API. To continue from an earlier completed reply or compaction, select `Move session here…` and confirm. Pi changes the active branch without a summary. Later entries remain in `/tree`.

## Compare two sessions

Run `/compare` in Pi. Press Enter to use the current session from memory, then select a saved session from this project. To compare two saved sessions, select a saved session in each list. Press Esc in either list to cancel.

This is a historical comparison, not a benchmark. Both sides include all session branches. Recorded costs and tokens use the same sources as `/cost`. The token counts separate input, output, cache reads, and cache writes. A request with tokens and zero reported cost can mean a missing price or a confirmed zero charge. Model requests count assistant replies only. Tool attempts count requested calls. Error results count only the results that Pi marked as errors.

The span runs from the first message entry to the last and includes idle time. Request time and tool time each sum the durations that Pi recorded. Parallel tools can overlap. A missing duration makes that sum unavailable. The table shows `n/a` for unavailable values. The dashboard omits them.

`/compare` lists local sessions only when you run it. It does not change sessions or call a model. With a compatible [Pi Charts](../charts/README.md) viewer and terminal image support, it shows a dashboard. The chart uses the list numbers and totals, not names, paths, or message text. Otherwise, Pi shows a text table.
