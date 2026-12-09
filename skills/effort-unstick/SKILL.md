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
   - Anything else: one `rex-effort send <block> '<instruction>'` that names the cause and the next step
     ("CI fails on test_x because …; fix that, push, then wait for green"). Not "keep going".
   - If the last line of its screen holds text nobody sent, someone is typing there: leave it.
4. Check back with `capture` after it has had time to act. Two sends that change nothing: reassign to a real `rex-effort burst`
   in an isolated checkout if the task and authority are clear, or report the blocker and decision needed to the human.
   Include the old brief, current evidence and remaining acceptance checks in a reassignment; avoid concurrent writers.
   Delegate substantive investigation and fixes instead of doing the blocked worker's work yourself.

Never fix the work in its worktree yourself, and never close the block.
