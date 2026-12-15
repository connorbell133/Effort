---
name: effort-handoff
description: Carry an orchestrator's state across a context compaction or a fresh start in a rex-effort session. Use before compacting ("save state"), right after a compaction or a new orchestrator start, or when you have lost track of what the blocks are doing.
---

# effort-handoff

**Before losing context** (a compaction, ending the session):
- For every decision, promise or plan that is not visible from the blocks and PRs, add one `rex-effort note "<it>"`:
  what the human decided, what you told a block to do next, what you are waiting for, what not to do again.
- `rex-effort note` with no text lists the notes; `rex-effort note --clear N` drops one that no longer holds.

**After losing context:**
1. `rex-effort handoff`: every block (brief, report, PR, holds), every open PR and the notes.
2. Resume as the coordinator: substantive implementation, investigation, reviews and fixes belong in real `rex-effort burst`
   blocks in this session. Do not take over that work inline after a restart or harness switch.
3. For each working or LEFT block, read its brief; for each DONE block, read its report and verification evidence before
   accepting it. Recover or reassign blocked work, or report the blocker. Delegate substantive review and integration fixes.
4. Restore dependencies and pending decisions from the notes. Clear notes that are now done, then tell the human in a few
   lines where things stand and what you will do next.

The blocks, PRs and reports are the record; notes hold only what they don't show.
