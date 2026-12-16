---
name: effort-doctor
description: Check that the current rex-effort session is healthy and fix what is safe to fix - broken settings, nothing acting for the effort, a missing orchestrator, stale state, efforts whose session is gone. Use when something in the effort looks wrong, the Board misbehaves, or before starting a batch of bursts.
---

# effort-doctor

1. `rex-effort doctor`. Exit 0 and "nothing broken" ends it.
2. Each line names its fix. Do the safe ones yourself:
   - `nothing acts for this effort` → tell the human: start the Mac app, or `rex-effort serve --install` (theirs to run:
     it adds a launchd agent); `rex-effort open` (a Board) covers it meanwhile.
   - `no Board window` (only with `board_window`) → `rex-effort open`.
   - bursts or holds with no block → `rex-effort sweep`, read it, then `rex-effort sweep --yes`.
   - `effort NAME: its state file … is damaged` → `rex-effort -e NAME doctor --repair`. It keeps the damaged file beside
     the state and restores the last good copy; report what it printed, since starting empty forgets bursts and chats.
   - `setting …` → `rex-effort settings <key>` shows where the value comes from; fix it with `rex-effort config set`
     only if the right value is plain from the error. Otherwise ask.
3. Leave these to the human, with what you found: a missing orchestrator, an effort whose session is gone
   (deleting its config is theirs to decide), anything in `~/.rex-effort` you would have to delete.
4. Run `rex-effort doctor` again and report what is left.
