---
name: effort-sweep
description: Clean up finished work in the current rex-effort session - close blocks whose PRs are merged, remove their worktrees and local branches, update the checkouts. Use when asked to clean up, sweep or tidy the effort, or after PRs are merged.
---

# effort-sweep

1. Run `rex-effort sweep` (it changes nothing) and read what it would do.
2. Run `rex-effort sweep --yes`.
3. Report what was removed, and every `kept` line with its reason. A kept worktree has uncommitted changes, commits that are
   not in the merged PR, or a block still working in it: do not remove it by hand; say what is in it and let the human decide.

It only removes a worktree and branch whose PR is merged and which hold nothing else, and it archives a block's scrollback before closing it.
