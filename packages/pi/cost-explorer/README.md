# @luxass/pi-cost-explorer

See where a [Pi](https://pi.dev) session spent its money. The cost explorer breaks the session down by model, prompt, tool, and request in a tabbed dialog.

## Install

```sh
pi install npm:@luxass/pi-cost-explorer
```

To try the extension from this checkout:

```sh
pi -e ./packages/pi/cost-explorer
```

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

### Optional dashboard

Run `/cost chart` for a snapshot of all session branches. If Pi Charts provides a viewer, use the keyboard to select bars and inspect their values. Older versions that only render images still show a static snapshot. Press Esc or `q` to close it. Run the command again to refresh the snapshot.

The total and metrics cover the entire session. With two or more prompts, the dashboard shows costs for up to 16 recent prompts by number, without their text. It shows the six most expensive models and groups the rest under “Other”. As in the Models tab, records without a model use the source name.

For a single model, the dashboard shows costs by token type if they add up to the session total. Otherwise, it shows the model total because the provider can charge a different amount from the catalog estimate.

The dashboard needs [Pi Charts](https://www.npmjs.com/package/@luxass/pi-charts) with the `luxass:charts:v1` API and a terminal that supports inline images. It makes no model call. If either requirement is missing, the chart cannot open, or the session cost is zero, `/cost chart` opens the regular text dialog.

### Limits

- Pi uses the billed total when the provider reports it. Otherwise, Pi estimates costs from its model prices. A $0 request can mean a missing price or a confirmed zero charge.
- The **≈ Calling** column in Tools is an estimate. One request can call several tools, so it splits the request's cost evenly between them. The **Nested** column is exact: it is usage that a tool reports for its own model calls, for example subagents.
