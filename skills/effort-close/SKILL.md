---
name: effort-close
description: Wind down a rex-effort effort that is finished - clear done work, write the final handoff, and with the human's go-ahead close its Rex session. Use when the human says the effort is done, to close, wrap up or end it.
---

# effort-close

1. `rex-effort sweep`, then `rex-effort sweep --yes`.
2. `rex-effort blocks` and `rex-effort archive` (a dry run). List for the human what is still open: working blocks, open
   PRs, every `kept` worktree from the sweep and why, every `uncommitted in` line from `archive`, notes that are not done.
3. Stop and ask before going further. Closing the session ends every block in it, and that is not undone.
4. With a yes, say what you are about to do, then run `rex-effort archive --yes`. It writes the final handoff, saves
   every block's scrollback and keeps each block in the effort's archive (`rex-effort archived`: transcript, screen,
   report, PRs), then kills the Rex session last, which ends this orchestrator too. The effort config and its state in
   `~/.local/state/rex-effort/<name>/` stay, so the Mac app lists the effort under Archived with its chats readable.

To end one block instead of the effort: `rex-effort retire BLOCK` closes exactly that block and archives it (not the
orchestrator).

Never merge, close or delete a PR, branch or worktree that the sweep kept.
