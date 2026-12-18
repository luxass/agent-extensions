# @luxass/pi-git-browse

Open a Git branch, file, directory, or commit in your browser from Pi. Copy a permanent link to share specific lines from the current commit.

## Install

```sh
pi install npm:@luxass/pi-git-browse
```

Git must be on your path. To try the local package from the workspace root without loading other extensions, run `pi --no-extensions -e ./packages/pi/git-browse`.

## Use

Run `/gitbrowse` in the Pi terminal. Press Tab to complete options and tracked paths.

| Command                                            | Result                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------ |
| `/gitbrowse`                                       | Open the current branch.                                           |
| `/gitbrowse repo`                                  | Open the repository home page.                                     |
| `/gitbrowse src/`                                  | Open a directory.                                                  |
| `/gitbrowse src/index.ts:12-24`                    | Highlight lines 12 through 24. Use `:12` for one line.             |
| `/gitbrowse HEAD~2`                                | Open a commit. Tags and commit IDs also work.                      |
| `/gitbrowse --copy src/index.ts`                   | Copy the link instead of opening the browser.                      |
| `/gitbrowse --permalink src/index.ts`              | Open the file at the current commit instead of the branch tip.     |
| `/gitbrowse --copy --permalink src/index.ts:12-24` | Copy a link that stays on the same commit when the branch changes. |

Put options before the path. Paths start at Pi's working directory and can contain spaces. A path in the current commit takes precedence over a revision. Use `./repo` for a file named `repo`. Links do not include uncommitted changes.

Git Browse supports GitHub, GitLab, Bitbucket Cloud, Codeberg, Gitea, Forgejo, SourceHut, and Azure DevOps. For an unrecognized host, it shows the repository home page and a warning.

Git Browse prefers the push remote, then the upstream remote, then `origin`. If several candidates remain, Pi asks you to choose. Git Browse uses local Git data and never fetches. If Git has no record of the remote branch, a path uses the remote's default branch or `HEAD` instead. With no path, the command opens the repository home page. Permanent links and detached checkouts use the current commit, even if you have not pushed it.

On macOS, Git Browse uses `open`. On Linux, it uses `xdg-open`. In SSH or mosh sessions, or if the browser fails to open, Pi copies the link instead.

Inspired by [Dillon Mulroy's Git Browse extension](https://github.com/dmmulroy/.dotfiles/tree/main/home/.pi/agent/extensions/git-browse) and [Snacks.gitbrowse](https://github.com/folke/snacks.nvim/blob/main/docs/gitbrowse.md).
