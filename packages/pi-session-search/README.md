# session-search

Search past Pi conversations from inside Pi, then jump to a match.

| Command | Searches |
| --- | --- |
| `/find [query]` | The current session, every branch, in memory |
| `/find-all [query]` | Every Pi session on this machine, through a local index |

The optional argument fills in the query. Both commands need the interactive terminal UI.

## Picker

The picker has a query prompt, a result list, and a preview. The preview shows the
selected match with the text around it. Matched terms are highlighted.

Each result shows the role, a one-line snippet, and its age. In the all-sessions scope it
also shows the session name, or the working directory when the session has no name.
`branch` marks a match that is not on the branch Pi opens.

| Key | Action |
| --- | --- |
| Up / Down, Ctrl-P / Ctrl-N, Ctrl-K / Ctrl-J | Move the selection |
| PageUp / PageDown | Move by one page |
| Ctrl-U / Ctrl-D | Scroll the preview up or down |
| Tab / Shift-Tab | Cycle the role filter: all, user, assistant, tools |
| Ctrl-S | Switch between this session and all sessions |
| Enter | Open the selected match |
| Esc / Ctrl-C | Close |

Typing filters the list as you type. Index searches run in a worker thread, so typing
never waits for them. While the index updates, the status line shows the progress and the
results refresh.

## Query syntax

- Plain words: every word must appear, in any order.
- `"two words"`: one literal term, spaces included.
- Smart case: the search ignores case unless a term has an uppercase letter.
- `u:` or `user:`: user messages and user shell commands (`!` commands).
- `a:` or `assistant:`: assistant text. Thinking is not searched.
- `t:` or `tool:`: tool calls and tool results. `t:bash` limits them to one tool.
- `tc:` or `call:`: tool calls only. `tr:` or `result:`: tool results only. Both accept a tool name, for example `tr:bash`.
- `cwd:<text>`: in the all-sessions scope, only sessions whose working directory contains the text.

A role prefix can carry a term: `u:deploy` means user messages that contain `deploy`.
A tool name matches the whole name, or the part after the last `__`, so `t:bash` also finds
`mcp__server__bash`.

In the current-session scope, when nothing matches literally, the picker falls back to fuzzy
matching on the start of each message. The status line then says `fuzzy`.

### What is searchable

User text, assistant text, each tool call, full tool results, and user shell commands with
their output. A tool call is searched as the tool name, then its main argument (such as
`command` or `path`), then the other arguments.

### Index matching

The index finds words that start with each term, then every candidate is checked against the
real session text with the rules above. In the all-sessions scope, a term must therefore
start at a word boundary: `retry` finds `retryRequest`, but `request` does not. Terms
without letters or digits, such as `->`, are checked on recent candidates only.

## Opening a match

- Current session, active branch: the picker closes and the transcript scrolls to the message.
- Current session, another branch: Pi asks, switches to that branch without a branch
  summary, then scrolls to the message. The branch opens at its most recent entry.
- Another session: Pi asks, then switches to that session. If the match is on a branch that
  is not active there, Pi asks again before switching the branch.

Branch and session switches need Pi to be idle. If Pi is still working, wait and press Enter
again.

Scrolling to the message needs Pi's fullscreen mode (`tuiMode: "fullscreen"`, the default).
Pi has no public API for it, so `transcript-scroll.ts` reads the fullscreen renderer's
layout. If that is not available, or the message is hidden inside collapsed tool output or
a compaction, the picker closes with a notice instead. The preview works in every mode.

## Index

The index is `~/.pi/agent/cache/session-search/index.sqlite`, in Pi's agent directory. It is
outside the repository and safe to delete. It rebuilds on the next `/find-all`.

- It uses Node's built-in `node:sqlite` with a contentless FTS5 table. It stores no message
  text. Each item keeps the byte offset and length of its session-file line, and searches
  read that line again to check the hit and build the preview.
- It is incremental. Pi appends to session files, so the index remembers how far it read
  each file and continues from there. Deleted files are dropped.
- It uses a file's size and modification time to see whether the file changed. A file with
  both unchanged since the last update is skipped without being read. A file that grew
  counts as an append if the last bytes of the old part are unchanged, and only the new part
  is read. Any other change indexes the file again from the start: a file that shrank, was
  replaced, or was modified without growing.
- It cannot see a rewrite that keeps both the size and the modification time. That needs a
  tool that restores the time, or two writes in one tick of the file system's clock with an
  index update between them. To index such a file again, `touch` it or delete the index.
- It updates once in the background a few seconds after Pi starts, and on each `/find-all`.
- Indexing and searching run in worker threads, never on Pi's main thread.
- Several Pi processes can share the index. Each write is a `BEGIN IMMEDIATE` transaction
  that reads the stored offset again first, so no line is indexed twice. A one-minute claim
  per file keeps two processes from indexing the same file at the same time.

It covers `~/.pi/agent/sessions/`, and also the current session's folder when a custom
session directory puts it elsewhere.

## Files

| File | Role |
| --- | --- |
| `index.ts` | Registers the commands and the background index update |
| `finder-overlay.ts` | The picker component |
| `current-session-search.ts` | `/find` search in memory, with the fuzzy fallback |
| `query.ts` | Query parsing and the exact matching rules |
| `searchable-text.ts` | Turns session entries into searchable items |
| `display-text.ts` | Snippets, preview wrapping, labels, and ages |
| `hits.ts` | The result shape and the text window around a match |
| `index-client.ts` | Main-thread side of the index workers |
| `index-worker.ts`, `worker-protocol.ts` | The worker and its messages |
| `session-index.ts` | SQLite schema, incremental indexing, and index search |
| `jsonl-reader.ts` | Byte-exact JSONL reading |
| `open-match.ts` | What Enter does |
| `transcript-scroll.ts` | The only code that reads Pi internals |

Node runs the worker's TypeScript directly with type stripping. The worker and every module
it imports use erasable syntax only and import no Pi packages. `tsconfig.json` enforces the
erasable syntax.

## Checks

From this folder, after `dot init --only pi`:

```fish
./node_modules/.bin/tsc --noEmit
node --test test/*.test.ts
```

From the repository root, `pnpm --dir stow/pi/.pi run check` runs both for every packaged
extension. The tests use temporary folders only.
