# @luxass/pi-worktrees

Manage Git worktrees from Pi. A worktree is a separate checkout of the same repository. Create one for a branch, GitHub issue, or pull request without moving your current Pi session.

## Install

```sh
pi install npm:@luxass/pi-worktrees
```

Git must be on your path. GitHub actions require an authenticated [GitHub CLI](https://cli.github.com/) and a `github.com` HTTPS or SSH remote named `origin`. Rex is optional.

To try the local package from the workspace root, run `pi --no-extensions -e ./packages/pi/worktrees`.

## Use

Run `/worktrees` in the Pi terminal. The overlay shows each checkout's branch and status, with the selected path below the list.

| Key                        | Action                                                                                   |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| ↑ / ↓, Page Up / Page Down | Move through checkouts.                                                                  |
| /                          | Filter by branch, path, or status. Press Enter to keep the filter or Escape to clear it. |
| Enter                      | Show actions for the selected checkout.                                                  |
| n / i / p                  | Create a checkout manually, from an issue, or from a pull request.                       |
| f / r                      | Fetch origin or refresh the list.                                                        |
| y / o                      | Copy the path or open Pi in Rex, when available.                                         |
| d                          | Review removal options. Nothing is removed until you confirm.                            |
| q / Escape                 | Close the overlay. Escape clears a filter first.                                         |

### Create or update a checkout

| Action                   | Result                                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Create worktree          | Check out an existing local branch or create a branch from a base revision.                                                        |
| Create from GitHub issue | Suggest a branch name from the issue number and title.                                                                             |
| Create from GitHub PR    | Fetch the pull request from `origin` after confirmation. Create a branch at the verified commit, including for fork pull requests. |
| Fetch origin             | Update the remote branches and prune stale references after confirmation.                                                          |
| Refresh list             | Read the checkout paths and status again.                                                                                          |

You can edit the suggested branch and folder before creation. For a new branch, leave the base blank to use the default branch. Manual and issue creation do not fetch.

For a repository at `~/dev/app`, the branch `feature/search` defaults to `~/dev/app.worktrees/feature-search`. Linked checkouts use the same parent folder. For a repository with a shared `.bare` directory, new checkouts go next to `.bare`. Set `WT_DIR` to override the parent folder. Relative paths start at Pi's working directory.

### Use a custom creator

By default, Pi runs `git worktree add`. To replace that step, set `PI_WORKTREE_CREATOR` to the absolute path of an executable you trust. For example, in Fish:

```fish
set -x PI_WORKTREE_CREATOR "$HOME/bin/create-worktree"
```

Pi shows the executable before you confirm. It runs the executable directly from the session directory, with four separate arguments:

1. `new` or `existing`.
2. The absolute destination path.
3. The local branch name.
4. The full commit ID of the new branch's base or the existing branch's tip.

The executable must create the checkout and exit with status zero. Pi verifies the registered path, branch, and commit. If the script fails or verification fails, inspect the destination before retrying. Pi does not retry with Git or delete files left by the script.

### Open a checkout

Select a checkout and choose **Copy worktree path** to use it in another terminal. Inside Rex, choose **Open Pi in a new Rex tab** to start a fresh session in that checkout. The original session stays open.

### Remove a checkout

Select **Remove worktree** and confirm the path. Git keeps the local branch by default. You can also ask Git to delete the branch with `git branch -d`. The extension never forces removal or branch deletion.

Pi blocks removal of the current, primary, locked, or unavailable checkout. Changed, untracked, or ignored files also block removal. If a detached commit has no branch or tag, save it on one before removal.

Inspired by [Dillon Mulroy's Pi Worktrees](https://github.com/dmmulroy/.dotfiles/tree/main/home/.pi/agent/extensions/pi-worktrees). Adapted from [the worktree extension in luxass/dots](https://github.com/luxass/dots/tree/main/stow/pi/.pi/agent/extensions/pi-worktrees).
