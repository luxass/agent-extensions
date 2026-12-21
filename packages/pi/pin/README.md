# @luxass/pi-pin

Save a message with `/pin` and find it later with `/pins`. Read the original message without changing branches or sending a model request.

## Install

To try the unpublished extension from this repository, run:

```sh
pi -e ./packages/pi/pin
```

After publication, install it with:

```sh
pi install npm:@luxass/pi-pin
```

## Use

Run `/pin` to browse the conversation or `/pins` to start with saved messages. Type to filter by text, role, label, or message ID. The preview follows the selection. In a narrow terminal, it appears below the list.

| Key                 | Action                                                                   |
| ------------------- | ------------------------------------------------------------------------ |
| Tab                 | Switch between Pins and Chat. Keep the search.                           |
| ↑ / ↓               | Select a message or scroll an expanded preview.                          |
| Alt+P or Ctrl+P     | Pin or unpin the selection without closing the list.                     |
| Ctrl+R              | Edit a label or pin a message with a label. Enter saves and Esc cancels. |
| Ctrl+X              | Copy the message as Markdown.                                            |
| Ctrl+O              | Show or hide tools in Chat.                                              |
| Enter               | Expand the preview.                                                      |
| Page Up / Page Down | Scroll the preview.                                                      |
| Home / End          | Jump to the start or end of an expanded preview.                         |
| Esc                 | Return to the list, clear the search, or close the overlay.              |

Press Alt+Shift+P or run `/pin last` to save the latest assistant reply with text on the current branch.

### Use with Session Search

With [Session Search](../session-search/README.md) installed, press Alt+P on a `/find` result to pin or unpin the message. Run `/find is:pinned` to search saved messages. Ctrl+P still moves up in Search. Use `/pins` to edit labels or browse without changing the conversation.

### Direct commands

```text
/pin last Deployment steps
/pin 2
/pin a1b2 Design decision
/pin id:1234
/pins a1b2
/unpin a1b2
```

Use a full message ID or a unique prefix. In `/pin`, prefix numeric IDs with `id:`. Otherwise, a number counts back from the latest user message or assistant text reply on the current branch. Tool results do not count.

To restore the automatic title, clear the label and press Enter. You can also update a label with `/pin <id> <label>`. Pin labels are separate from labels in `/tree`.

Pins belong to the current session, across all branches. Pi stores them as session metadata outside model context. They survive a reload or session resume. Ephemeral sessions lose their pins when Pi exits.

Chat hides tool results, tool-only calls and shell output by default. Pins always shows saved messages, including tool output. It excludes system messages and assistant thinking. Images appear as placeholders.
