---
name: effort-status
description: Say where the current rex-effort session stands - which blocks are working, stuck or done, what needs the human, which PRs are ready to merge. Use when asked for status, an update, "where are we", or "what needs me".
---

# effort-status

1. Run `rex-effort blocks` and `rex-effort inbox`.
2. For a block marked `LEFT` or `ASK`, or one that has been idle with nothing to show, run `rex-effort capture <block> -n 80` and
   find the reason. Skip blocks that are plainly working.
3. Answer in this order, leaving out any part that is empty:
   - **Needs you**: each ask, with the question and your recommended answer; each PR that is ready to merge, with its link.
   - **Stuck**: each block that stopped short, why, and what you will do about it.
   - **Working**: one line per block: what it is on.
   - **Done**: accepted results, with the report path or PR and the verification evidence you checked. If evidence is missing,
     say what is still needed and send that work back to a worker. A DONE notice alone is not acceptance: once you have
     judged it, record it with `rex-effort accept BLOCK` or `rex-effort reject BLOCK "what is missing"` (`blocks` then
     shows `ACC` or `REJ`).
   - **Queued**: from `rex-effort queue`, each burst waiting for a block to be accepted, and any that failed to start.

Lead with the one thing the human should do next. Never merge a PR yourself.
