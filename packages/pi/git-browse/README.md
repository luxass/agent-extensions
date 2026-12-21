# @luxass/pi-git-browse

Open a Git branch, file, directory, or commit in your browser from Pi. Copy a permanent link to share specific lines from the current commit.

## Install

```sh
pi install npm:@luxass/pi-git-browse
```

Git must be on your path. To try the local package from the workspace root without loading other extensions, run `pi --no-extensions -e ./packages/pi/git-browse`.

## Use

Run `/gitbrowse` in the Pi terminal. Press Tab to complete commands, options, and tracked paths in the current checkout.

| Command                                                | Result                                                                    |
| ------------------------------------------------------ | ------------------------------------------------------------------------- |
| `/gitbrowse`                                           | Open the current branch.                                                  |
| `/gitbrowse repo`                                      | Open the repository home page.                                            |
| `/gitbrowse src/`                                      | Open a directory.                                                         |
| `/gitbrowse src/index.ts:12-24`                        | Highlight lines 12 through 24. Use `:12` for one line.                    |
| `/gitbrowse HEAD~2`                                    | Open a commit. Tags and commit IDs also work.                             |
| `/gitbrowse --copy src/index.ts`                       | Copy the link instead of opening the browser.                             |
| `/gitbrowse --permalink src/index.ts`                  | Open the file at the current commit instead of the branch tip.            |
| `/gitbrowse --copy --permalink src/index.ts:12-24`     | Copy a link that stays on the same commit when the branch changes.        |
| `/gitbrowse --remote upstream --ref v2.0 src/index.ts` | Read a file from another revision without switching branches.             |
| `/gitbrowse --markdown --permalink src/index.ts:12`    | Copy a Markdown link labeled `src/index.ts:12`.                           |
| `/gitbrowse --ref v2.0 pick`                           | Find a file in the selected revision.                                     |
| `/gitbrowse compare main...HEAD`                       | Compare the current commit with the common ancestor of `main` and `HEAD`. |
| `/gitbrowse history src/index.ts`                      | Open the file's commit history.                                           |
| `/gitbrowse blame src/index.ts:12-24`                  | See who last changed those lines.                                         |
| `/gitbrowse issue 42`                                  | Open issue 42.                                                            |
| `/gitbrowse pr 17`                                     | Open pull request 17 or GitLab merge request 17.                          |

Put options before the command or path. Paths start at Pi's working directory and can contain spaces. A path in the selected revision takes precedence over a revision name. Prefix a name that matches a command with `./`, for example `./history`. Links do not include uncommitted changes.

Use `pick` to search paths in the current directory and its subdirectories. Type part of a path or press Enter to list all files. Choose a match or press Escape to cancel.

### Revisions and remotes

Use `--remote` to select a configured remote. For `--ref` and `compare`, Git Browse first looks for a branch on that remote. It resolves tags and expressions such as `HEAD~2` to local commit IDs. Use `--permalink` with `--ref` to pin a branch to its last known commit. If you have not pushed a commit, the link might not work.

The `compare`, `history`, `blame`, `issue`, and `pr` commands support GitHub, GitLab, Gitea, Forgejo, and Codeberg.

Git Browse supports GitHub, GitLab, Bitbucket Cloud, Codeberg, Gitea, Forgejo, SourceHut, and Azure DevOps. For an unrecognized host, it shows the repository home page and a warning.

Git Browse prefers the push remote, then the upstream remote, then `origin`. If several candidates remain, Pi asks you to choose. Git Browse uses local Git data and never fetches. It checks paths and lists picker files at the last known commit of the remote branch. If that branch is missing, Git Browse uses the remote's default branch for paths or opens the repository home page when you omit the path. If Git does not know the default branch either, Git Browse checks local `HEAD` and warns that it cannot verify the link.

For a file you have committed but not pushed, use `--permalink`. Permanent links and detached checkouts use the current commit unless you specify `--ref`. Line numbers refer to the linked revision. Git Browse rejects ranges past the end of the file and warns if the file differs from your working tree. It does not adjust line numbers.

On macOS, Git Browse uses `open`. On Linux, it uses `xdg-open`. In SSH or mosh sessions, or if the browser fails to open, Pi copies the link instead.
