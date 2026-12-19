# @luxass/pi-worktrees

Manage Git worktrees from Pi. A worktree is a separate checkout of the same repository. Create one for a branch, GitHub issue, or pull request without moving your current Pi session.

## Install

```sh
pi install npm:@luxass/pi-worktrees
```

Git must be on your path. GitHub actions require an authenticated [GitHub CLI](https://cli.github.com/) and a `github.com` HTTPS or SSH remote named `origin`. Rex is optional.

To try the local package from the workspace root, run `pi --no-extensions -e ./packages/pi/worktrees`.

## Use

Run `/worktrees` in the Pi terminal. The list shows each checkout's branch, path, and status. Press Escape to cancel.

| Action                   | Result                                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Create worktree          | Check out an existing local branch or create a branch from a base revision.                                                        |
| Create from GitHub issue | Suggest a branch name from the issue number and title.                                                                             |
| Create from GitHub PR    | Fetch the pull request from `origin` after confirmation. Create a branch at the verified commit, including for fork pull requests. |
| Fetch origin             | Update the remote branches and prune stale references after confirmation.                                                          |
| Refresh list             | Read the checkout paths and status again.                                                                                          |

You can edit the suggested branch and folder before creation. For a new branch, leave the base blank to use the default branch. Manual and issue creation do not fetch.

For a repository at `~/dev/app`, the branch `feature/search` defaults to `~/dev/app.worktrees/feature-search`. Linked checkouts use the same parent folder. For a repository with a shared `.bare` directory, new checkouts go next to `.bare`. Set `WT_DIR` to override the parent folder. Relative paths start at Pi's working directory.

### Open a checkout

Select a checkout and choose **Copy worktree path** to use it in another terminal. Inside Rex, choose **Open Pi in a new Rex tab** to start a fresh session in that checkout. The original session stays open.

### Remove a checkout

Select **Remove worktree** and confirm the path. Git keeps the local branch by default. You can also ask Git to delete the branch with `git branch -d`. The extension never forces removal or branch deletion.

Pi blocks removal of the current, primary, locked, or unavailable checkout. Changed, untracked, or ignored files also block removal. If a detached commit has no branch or tag, save it on one before removal.

Inspired by [Dillon Mulroy's Pi Worktrees](https://github.com/dmmulroy/.dotfiles/tree/main/home/.pi/agent/extensions/pi-worktrees). Adapted from [the worktree extension in luxass/dots](https://github.com/luxass/dots/tree/main/stow/pi/.pi/agent/extensions/pi-worktrees).
