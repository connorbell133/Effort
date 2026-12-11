---
name: effort-unstick
description: Find out why an agent block in the current rex-effort session stopped, and get it moving again. Use when a block is LEFT, idle with nothing to show, looping on an error, or the human says a block is stuck ("/effort-unstick DEMO-123").
---

# effort-unstick

1. `rex-effort blocks` for its state and what is left; `rex-effort capture <block> -n 200` for what it was doing.
2. Find the one reason it stopped. The usual ones:
   - **Waiting on a dialog or permission prompt** on screen.
   - **Thinks it is done** but a finish check is unmet (the `LEFT` column says which: no PR, CI red, no report, no proof).
   - **Looping** on the same error, or **blocked by the environment** (a server, a port, credentials, a missing dependency).
   - **Needs a decision** it is not allowed to make.
3. Act on it:
   - A decision only the human can make: say so with your recommendation. Do not make it for them.
   - A dialog waits on its screen (a permission prompt, a y/n, a menu): answer it with `rex-effort key <block> …`
     (`y`, `enter`, `down enter`, `esc`) when the answer is clear and within its brief; otherwise ask the human.
   - Anything else: one `rex-effort send <block> '<instruction>'` that names the cause and the next step
     ("CI fails on test_x because …; fix that, push, then wait for green"). Not "keep going".
   - If its prompt holds text nobody sent, someone is typing there: `send` refuses; leave it, or `send --queue`.
4. Wait for it to act instead of polling `capture`: `rex-effort wait <block> --timeout 600` (idle, done or asking; exit 124
   when it is still working), then read what it did. Two sends that change nothing: replace it with
   `rex-effort burst --replace <block> "<what to do next>"` when the task and authority are clear (it retires the block and
   starts a successor in the same checkout with its brief, report so far, branch and what is left: never two writers),
   or report the blocker and decision needed to the human.
   Delegate substantive investigation and fixes instead of doing the blocked worker's work yourself.

Never fix the work in its worktree yourself, and never close the block except through `burst --replace`.
