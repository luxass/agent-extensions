# @luxass/pi-github-gist

Browse, read, and change your GitHub gists from [Pi](https://pi.dev). The viewer works like `/agents` in [pi-subagents](../subagents/README.md): a list with a preview, and a reading view for one gist.

## Install

```sh
pi install npm:@luxass/pi-github-gist
```

To try it from this repository, run `pi -e ./packages/pi/github-gist`.

The extension uses the [GitHub CLI](https://cli.github.com). Install `gh` and sign in with `gh auth login`. The token needs the `gist` scope, which `gh auth login` gives by default. The extension stores no token of its own.

## Use

Run `/gists` to open a panel with your gists, the most recently updated first. Each gist has two lines: its description, then whether it is public or secret, its number of files, and when it was last changed. The preview shows the selected gist's files and the content of its first file. From 104 columns the list and the preview are side by side.

| Key                   | Action                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| Up / Down             | Select a gist, or scroll the preview when it has the focus.                                       |
| Tab                   | Move the focus between the list and the preview.                                                  |
| `1` / `2` / `3` / `4` | Show all, public, secret, or starred gists.                                                       |
| `/`                   | Search descriptions and file names. Esc clears the search. Each `/gists` starts without a search. |
| Enter                 | Open the gist.                                                                                    |
| `n`                   | Create a gist.                                                                                    |
| `s`                   | Star the gist, or remove the star.                                                                |
| `D`                   | Change the description.                                                                           |
| `x`, then `y`         | Delete the gist. `n` or Esc keeps it.                                                             |
| `o` / `y`             | Open the gist in the browser, or copy its URL.                                                    |
| `r`                   | Load the lists again.                                                                             |
| `f`                   | Switch between the floating panel and fullscreen.                                                 |
| Esc                   | Close the panel.                                                                                  |

The reading view shows every file of the gist. Markdown files are rendered, and code files are highlighted with line numbers. A cursor marks one file, and the keys below act on that file.

| Key                  | Action                                                      |
| -------------------- | ----------------------------------------------------------- |
| `t` / `T`, Tab       | Move to the next or previous file.                          |
| Enter                | Fold or unfold the file. Pi's tool expansion key folds all. |
| `e`                  | Edit the file in Pi's editor.                               |
| `a`                  | Add a file.                                                 |
| `r`                  | Rename the file.                                            |
| `d`, then `y`        | Remove the file. Older revisions of the gist still have it. |
| `c`                  | Copy the file's content.                                    |
| `p`                  | Paste the file into the prompt and close the viewer.        |
| Up / Down, Page keys | Scroll.                                                     |
| Esc                  | Go back to the list.                                        |

The keys `s`, `D`, `x`, `o`, and `y` from the list also work in the reading view.

After you edit a file, a review shows the changes before anything is saved. Press `y` to save, `e` to edit again, or `n` to discard the edit. Before saving, the extension checks that the gist did not change on GitHub after you opened it. If it changed, the review compares your edit with the newest version, and `y` saves over it.

Only the owner can change a gist. For a starred gist of someone else, the change keys are hidden. GitHub keeps every revision of a gist, so an edit or a removed file can be restored on github.com. A deleted gist cannot be restored.

In Pi's fullscreen terminal mode, the mouse wheel scrolls the preview, the gist, and the review.
