---
name: effort-burst
description: Start an agent block for a task or a ticket in the current rex-effort session. Use when the orchestrator is asked to start, burst, spawn or hand off a piece of work ("/effort-burst fix the login redirect", "/effort-burst DEMO-123").
---

# effort-burst

Start one agent block with `rex-effort burst`. The argument is a task in words, or a ticket id alone.

1. Run `rex-effort profiles` and pick the profile that fits the work. Use the default (marked `*`) unless another one clearly fits.
2. Pick where it works, within the Checkout policy your first message named:
   - Code change: `--repo <checkout>` (a new worktree). Its branch starts from the latest remote default branch (fetched
     first); `--base REF` to start elsewhere. Under the manual policy the default is HEAD, so give `--base`.
   - Reading only, or no repo: `--dir <folder>` (`--shared` in a checkout another block writes in).
   - `rex-effort burst … --check` with the same flags prints its `layout` (checkout, writer or helper, base, who else is
     there) and whether the policy refuses it. Under the ask policy, show that layout to the human in plain words and wait
     for their yes before running it with `--approved`.
3. Say what the work is:
   - A ticket id: `rex-effort burst DEMO-123 --repo … --base …`. The brief is the ticket's own text and images, from the
     effort's ticket source; the block is named after the ticket. Add nothing unless the ticket leaves out something the agent needs.
   - A task: if one line says it all, pass it as the prompt. Otherwise write a brief file (goal, what done means, what is out of
     scope, dependencies, acceptance evidence and how to verify) and pass `--brief FILE`.
4. Run it, then report the block name and profile in one line. The engine (serve) types its DONE or NEEDS YOU
   (`rex-effort done` / `ask` in that block) into your block. Continue coordinating independent work; start dependent work only
   after its inputs are accepted. Read its report and verification evidence before accepting DONE.

Use bursts for substantive implementation, investigation, reviews and fixes, including integration fixes. Keep status reads,
briefs, instructions, evidence checks and decisions in the orchestrator. If a worker is blocked, recover it, reassign the work
in an isolated checkout, or report the blocker; do not silently implement its task yourself.

Do not build the task yourself, and do not start a second block for the same checkout with `--dir`.
