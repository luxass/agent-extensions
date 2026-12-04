# @luxass/pi-session-search

Search past [Pi](https://pi.dev) conversations from inside Pi, then jump to a match. `/find` searches the current session, including every branch. `/find-all` searches every Pi session on this machine through a local index.

## Install

```sh
pi install npm:@luxass/pi-session-search
```

To try it from this repository, run `pi -e ./packages/pi-session-search`.

Requires Node.js 24 or later, which provides `node:sqlite`.

## Use

| Command             | Searches                                                |
| ------------------- | ------------------------------------------------------- |
| `/find [query]`     | The current session, every branch, in memory            |
| `/find-all [query]` | Every Pi session on this machine, through a local index |

The optional argument fills in the query. Both commands need the interactive terminal UI.

The picker has a query prompt, a result list, and a preview of the selected match with the text around it. Each result shows the role, a one-line snippet, and its age. In the all-sessions scope it also shows the session name, or the working directory when the session has no name. `branch` marks a match that is not on the branch Pi opens.

| Key                                         | Action                                             |
| ------------------------------------------- | -------------------------------------------------- |
| Up / Down, Ctrl-P / Ctrl-N, Ctrl-K / Ctrl-J | Move the selection                                 |
| PageUp / PageDown                           | Move by one page                                   |
| Ctrl-U / Ctrl-D                             | Scroll the preview up or down                      |
| Tab / Shift-Tab                             | Cycle the role filter: all, user, assistant, tools |
| Ctrl-S                                      | Switch between this session and all sessions       |
| Enter                                       | Open the selected match                            |
| Esc / Ctrl-C                                | Close                                              |

Results update as you type. Enter only opens a match from results for the current query. In the all-sessions scope, if the results are still updating, the status line says so and you press Enter again.

### Query syntax

- Plain words: every word must appear, in any order, anywhere in the text. `quest` finds `request`.
- `"two words"`: one literal term, spaces included.
- Smart case: the search ignores case unless a term has an uppercase letter.
- `u:` or `user:`: user messages and user shell commands (`!` commands).
- `a:` or `assistant:`: assistant text. Thinking is not searched.
- `t:` or `tool:`: tool calls and tool results. `t:bash` limits them to one tool.
- `tc:` or `call:`: tool calls only. `tr:` or `result:`: tool results only. Both accept a tool name, such as `tr:bash`.
- `cwd:<text>`: in the all-sessions scope, only sessions whose working directory contains the text. `/find` shows a note that the filter does not apply there.

A role prefix can carry a term: `u:deploy` means user messages that contain `deploy`. A tool name matches the whole name or the part after the last `__`, so `t:bash` also finds `mcp__server__bash`.

User text, assistant text, each tool call, full tool results, and user shell commands with their output are searchable. In the current-session scope, when nothing matches literally, the picker falls back to fuzzy matching on the start of each message, and the status line says `fuzzy`.

### Opening a match

- Current session, active branch: the picker closes and the transcript scrolls to the message.
- Current session, another branch: Pi asks, switches to that branch without a branch summary, then scrolls to the message. The branch opens at its most recent entry.
- Another session: Pi asks, then switches to that session. If the match is on a branch that is not active there, Pi asks again before switching the branch.

Branch and session switches need Pi to be idle. If Pi is still working, wait and press Enter again.

Scrolling to the message needs Pi's fullscreen mode (`tuiMode: "fullscreen"`, the default). Pi has no public API for it, so the extension finds the rendered message by its entry or tool call id, and falls back to its text. If the message is not rendered, for example inside collapsed tool output or a compaction, the picker closes with a notice instead. The preview works in every mode.

## Index

`/find-all` uses an index at `~/.pi/agent/cache/session-search/index.sqlite`. It covers `~/.pi/agent/sessions/`, plus the current session's folder when a custom session directory puts it elsewhere. The index is safe to delete; it rebuilds on the next `/find-all`.

- It stores no message text. It keeps a case-folded trigram index and the position of each message in its session file. Every candidate is read back from the session file and checked with the same rules as `/find`, so both scopes match the same way.
- It updates in a background worker a few seconds after Pi starts, and on each `/find-all`. Updates read only what was appended since the last one. A file that was replaced, shrank, or was rewritten is indexed again, and a search never shows text that is no longer in its file.
- Terms shorter than three characters cannot use the trigram index. They are checked against the most recent messages only. When that cuts a search short, the match count ends with `+`, such as `200+ matches`.
- Several Pi processes can share the index. Each file is indexed by one process at a time.
