# @luxass/pi-schedule

Ask [Pi](https://pi.dev) to act at a set time, when a command finishes, or when new output appears. The result arrives in the same conversation.

## Install

```sh
pi install npm:@luxass/pi-schedule
```

To try it from this repository, run `pi -e ./packages/pi/schedule`.

## Use

### Watch a command

Ask Pi to "watch CI on #57 and tell me when all checks finish" or "watch the deploy log for lines that contain ERROR". Pi starts one background command through its Bash tool. The same Bash permissions and extensions apply. You can keep working while it runs.

The model calls `watch_job` with a name, command, and prompt. The trigger controls when Pi starts a turn:

- `exit` (default) reports the result once, whether the command succeeds or fails. For example, `gh pr checks 57 --watch --interval 15` checks GitHub every 15 seconds without asking the model to check.
- `output` reports new nonempty lines from standard output and standard error. Use `match` to select lines that contain specific text. The match is literal and case-sensitive. Pi reports the first event as soon as it is idle, then groups new events for 30 seconds. When the command ends, Pi sends any remaining lines. A successful exit with no new lines does not start another turn.

Pi asks before sharing live lines with the model and saving them to chat history. Extensions that filter the final Bash result cannot filter live lines. If you decline, the command does not start. An `exit` watch shares only the final Bash result, after extensions have filtered it.

Each report includes up to the last 4,000 characters of output. For noisy streams, filter the output in the command itself. An `output` watch stops if Bash truncates the stream. Pi reports command failures and timeouts even if no line matches.

A watch runs for up to 30 minutes by default. Set `timeout` to a duration from `1s` to `2h`. Watches require Bash and an interactive terminal or RPC session. Pi allows up to one minute for approval and the first Bash update. The built-in Bash tool sends that update even for silent commands. A custom Bash tool must do the same.

Cancellation discards pending events. If you quit Pi, reload extensions, or switch sessions, Pi stops the command. It never restarts a watch from session history.

### Schedule a prompt

Ask Pi to do something later, such as "in 20 minutes, check whether CI on #57 is green" or "every 30 minutes, check the deploy log". The model schedules a job with a name, a prompt, and a time:

- `delay` runs the job after a duration, such as `90s`, `20m`, `1h30m`, or `2d`.
- `at` runs it at a local time. `18:00` means the next time the clock shows 18:00. A date and time such as `2026-12-24T09:00` also works. Add `Z` or an offset for another time zone.
- `every` repeats the job, at most once a minute. The first run is at `delay` or `at`, or one interval from now.
- `skip_if_late` skips a run that would start more than this long after its time, such as `5m`, because Pi was closed or busy. Ask for it with work that must not happen much later, such as a merge or a deploy. A skipped run shows in the chat but does not start a turn.

When a job is due and Pi is idle, its prompt arrives as a message and starts a turn. If Pi is working, the job waits until Pi finishes, so it never interrupts a turn. A repeating job that came due several times while it waited runs once.

To run an agent at a set time, put the agent in the prompt. With [`@luxass/pi-subagents`](../subagents/README.md), the model can start it when the job runs.

### List or cancel jobs

| Control     | Action                                                                               |
| ----------- | ------------------------------------------------------------------------------------ |
| `/schedule` | List pending jobs and watches, then choose one to cancel.                            |
| Footer      | Shows the next timer and the first watch, such as `⏰ standup in 12m · 👀 check-ci`. |

In the terminal, open `/schedule` and use ↑ and ↓ to preview a job. Press Space to read the full prompt and, for a watch, the full command. Use ↑ and ↓ or Page Up and Page Down to scroll. Press Esc to return to the list.

To cancel a job, press Enter in the list and confirm. To close the list without cancelling a job, press Esc. You can also ask the model to list or cancel jobs.

Timed jobs belong to the session. `/reload` and `/resume` keep them, and `/new` and `/fork` start without them. A job that came due while Pi was closed runs once when you open the session again, and its message says how late it is. If the job has `skip_if_late` and is later than that, it is skipped instead. Jobs run only in the interactive terminal and RPC mode. In print and JSON mode, a scheduled job waits for the next interactive run of the session.

A session can have up to 20 pending jobs, including watches. You can schedule a timed job up to a year ahead.
