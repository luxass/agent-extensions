# @luxass/pi-session-search

Find any message in your [Pi](https://pi.dev) sessions and jump straight to it: user prompts, assistant answers, tool calls, tool output, and `!` shell commands, on every branch.

```text
/find retry              search this session
/find-all t:bash deploy  search every session for bash calls and output about deploys
```

## Install

```sh
pi install npm:@luxass/pi-session-search
```

To try it from this repository, run `pi -e ./packages/pi/session-search`. It needs Node.js 24 or later for `node:sqlite`, and Pi's interactive terminal UI.

## Use

`/find` searches the session you are in, in memory. `/find-all` searches every session on this machine through a local index. Anything after the command becomes the starting query, and results update as you type.

Each row shows what kind of message matched, a snippet with the match highlighted, and how old it is. Rows from other sessions also show the session name or folder, and `branch` marks a match that is not on the branch Pi would open. The preview beside or below the list shows the selected match in context.

In `/find-all`, results are grouped by session. Each group starts with the session name or folder, its match count, and the age of its newest match, and your open session is marked `this session`. One session shows at most 20 matches, and `20+` means it has more: narrow the query or run `/find` in that session to see them.

`/find-all` searches your open session in memory, not through the index, so its newest messages show at once, even before Pi has saved the session to a file.

| Key                                         | Action                                              |
| ------------------------------------------- | --------------------------------------------------- |
| Up / Down, Ctrl-P / Ctrl-N, Ctrl-K / Ctrl-J | Select a result                                     |
| PageUp / PageDown                           | Select a page further                               |
| Ctrl-U / Ctrl-D                             | Scroll the preview                                  |
| Tab / Shift-Tab                             | Show all messages, or only user, assistant, or tool |
| Ctrl-S                                      | Switch between this session and all sessions        |
| Enter                                       | Open the selected match                             |
| Alt-Enter                                   | Close and insert the match into the prompt          |
| Ctrl-X                                      | Copy the match and keep the picker open             |
| Esc / Ctrl-C                                | Close                                               |

Copy and insert use the full text of the selected match, not just the visible part of the preview. Both remove terminal escape codes and other control characters but keep newlines and tabs. Insert adds the text at the cursor without replacing your draft. Ctrl-X is Pi's copy key, the same one `/tree` uses. If you change `app.message.copy`, your key works here too.

If the session file changes after your search, you can still copy or insert a result that contains the full text. If the result contains only part of the text and Search cannot read the rest, it asks you to search again.

### Pin a result

If you also load [Message Pins](../pin/README.md), `/find` marks saved messages with ★. Press Alt+P to pin or unpin the selected message without closing Search. Ctrl+P still moves up. If a reply has several tool calls, the star applies to the whole message.

Run `/find is:pinned` to see saved messages or `/find is:pinned a:deploy` to search saved assistant replies. Use `/pins` to edit labels or read without navigating.

This integration only applies to the current session. In `/find-all` or without Message Pins, `is:pinned` remains a literal search term. To search for that text with both extensions loaded, use `/find "is:pinned"`.

### Writing a query

Every word must appear somewhere in the message, in any order. Words match inside other words, so `quest` finds `request`. Case is ignored unless the query has an uppercase letter.

| Write                | To find                                                   |
| -------------------- | --------------------------------------------------------- |
| `"exit code 1"`      | That exact phrase                                         |
| `u:` or `user:`      | Your messages and `!` shell commands                      |
| `a:` or `assistant:` | Assistant answers (thinking is never searched)            |
| `t:` or `tool:`      | Tool calls and their output; `t:bash` for one tool        |
| `tc:` or `call:`     | Tool calls only, such as `tc:edit`                        |
| `tr:` or `result:`   | Tool output only, such as `tr:bash`                       |
| `cwd:dots`           | Sessions whose folder contains `dots` (all sessions only) |
| `name:auth`          | Sessions whose name contains `auth`; `title:` also works  |
| `since:2d`           | Messages from the last 2 days; also `3h`, `1w`, a date    |
| `until:2026-11-01`   | Messages before Nov 1, 2026; also `2d`, `3h`, `1w`        |

A date means the start of that day in your time zone. A query with only filters, such as `since:1d`, lists every matching message, newest first.

A filter can carry a word, so `u:deploy` finds your messages about deploys. Tool names also match without their namespace: `t:bash` finds `mcp__server__bash`. In `/find`, if no message matches exactly, the picker shows fuzzy matches and says `fuzzy`.

### What Enter does

| The match is…                     | Pi…                                                                 |
| --------------------------------- | ------------------------------------------------------------------- |
| On your current branch            | Closes the picker and scrolls to the message                        |
| On another branch of this session | Asks, moves to the newest point of that branch, then scrolls        |
| In another session                | Asks, opens that session, asks again if the branch differs, scrolls |

Enter never opens a result from an older query. If `/find-all` is still updating the list, the status line asks you to press Enter again. Moving to another branch or session waits until Pi is idle.

Scrolling needs Pi's fullscreen mode, which is the default. Pi has no public API to scroll the transcript, so the extension looks up the rendered message by its id, or by its text when there is no id. If the match is inside collapsed tool output, Pi expands that output and scrolls to the matched line. Ctrl-O, Pi's default key for expanding tool output, toggles it again. If the line still can't be shown, the transcript stops at the top of that tool call and Pi tells you. If the message is not shown at all, for example after a compaction, Pi tells you instead.

## The index

`/find-all` keeps its index in `~/.pi/agent/cache/session-search/index.sqlite`. It covers `~/.pi/agent/sessions/`, and the current session's folder if you use a custom session directory. You can delete it at any time; it rebuilds on the next `/find-all`.

- **No copies of your messages.** The index holds trigrams of each message and where the message sits in its session file. Every result is read back from the file and checked with the same rules as `/find`.
- **Kept up to date in the background.** A worker updates the index shortly after Pi starts and whenever you open `/find-all`. It reads only what was added since the last update, and indexes a file again if it was replaced or rewritten. A search never shows text that is no longer in the file.
- **Short words are limited.** Words under three characters can't use the index, so they are checked against recent messages only. A count such as `200+ matches` means the search stopped early.
- **Safe with several Pi windows.** They share one index without indexing anything twice.

## Credits

Inspired by Dillon Mulroy's [session-finder](https://github.com/dmmulroy/.dotfiles/tree/main/home/.pi/agent/extensions/session-finder) extension for Pi.
