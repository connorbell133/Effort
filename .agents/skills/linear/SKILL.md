---
name: linear
description: How the Effort repo uses Linear (team EFT). Use when creating, shaping, picking up, updating or closing a Linear issue for Effort, when kicking off or bursting work from an EFT ticket, when filing a bug or follow-up found while working, or when asked what to work on next.
---

# Linear for the Effort repo

Effort is built with Effort. Linear holds the plan: what to build, in what order, and what state each piece is in.
Agents read and update it through the Linear MCP tools (`list_issues`, `get_issue`, `save_issue`, `save_comment`,
`list_issue_statuses`, `list_issue_labels`). If those tools are missing, say so and use `rex-effort board --json`
for ticket state. Never paste a Linear API key anywhere.

## How work maps into Linear

| Effort | Linear | Rule |
| --- | --- | --- |
| A capability with an end | Project | The spec lives in its description. Example: "Checkout management". |
| An ordered phase | Milestone | Numbered: "1. Starting and seeing". |
| One effort (one orchestrator kickoff) | Parent issue | Holds the outcome and *Done when*. Nobody codes it directly. |
| One burst | Sub-issue | One branch, one PR, one agent from start to finish. |
| A dependency | *Blocks* / *Blocked by* | Ordering only. Use *Related* for context. |

The orchestrator's kickoff is "Work through EFT-N and all its subtickets". The Board shows progress per parent.
When an issue needs more than one PR, it becomes a parent: the lead proposes the sub-issues as its plan.

## Statuses

Always read the real list first with `list_issue_statuses` for team `EFT`. The intended workflow is:

| Status | Category | Meaning |
| --- | --- | --- |
| Triage | Triage | Captured, not accepted: a dogfooding bug, a reviewer finding, a CI failure, an agent's follow-up. |
| Idea | Backlog | A thought worth keeping. |
| Exploring | Backlog | Research or a design study is working out what to build. |
| Shaped | Backlog | Brief written: problem, *Done when*, decisions answered. |
| Ready | Unstarted | Meets the definition of ready. Can be burst once blockers are done. |
| Building | Started | A burst is running. |
| Agent review | Started | An independent reviewer is checking the candidate. |
| Proof | Started | Hands-on check in the live or packaged app, evidence being attached. |
| Merge review | Started | PR open, CI green, proof posted. Waiting for the human. |
| Done | Completed | Merged. |
| Canceled / Duplicate | | Won't do / duplicate of another issue. |

Open every PR ready for review, never as a draft. GitHub moves issues when a PR names the issue: an opened PR to
Merge review, and a merged PR to Done. Agent review and Proof have no GitHub signal, so when a PR opens while either
step still runs, move the issue to that step yourself, and back to Merge review once review and proof are done.
Never set Done by hand for code work: merging does that. The human owns the merge.

## Labels

Labels in a group are single-select: one per group per issue. Use the exact names.

- **Type** (every issue): Feature, Bug, Improvement, Refactor, Research, Design, Decision, Release, Chore.
- **Area** (every code issue): Engine, Mac app, Bridge & hosts, CLI, Skills & prompts, Rex integration,
  Packaging & CI, Docs. Each label's description names the folders it covers.
- **Profile** (before Ready): Researcher, Backend, UI, Human. It names the burst profile. Human means agents do not
  pick it up.
- **Risk**: One-way door (data or state formats, the app/CLI contract in `engine/node/src/shared/effort.ts`, releases,
  signing) or Two-way door (a revert undoes it).
- **Bugs only**: *Found by* (Dogfooding, Agent review, CI & release, Outside report) and *Build* (Dev build,
  Packaged build, CI build).
- **Flags**: `live-check` (done needs a real Rex session or the packaged app), `agent-filed` (an agent created it),
  `regression` (it worked before; link the PR that broke it).

Do not use the personal-ops labels (money, deadline, recurring, waiting-on, @n8n, @arianna, @claude-code,
quick-win, false-signal) on EFT issues. Add labels with `addLabels`/`removeLabels`. `labels` replaces the whole
set.

## Estimates and priority

Estimates are T-shirt sizes that measure review size and risk, not hours: XS=1 (one file), S=2 (one module and
its test), M=3 (crosses modules, still one PR reviewable in one sitting), L=5, XL=8. A sub-issue is M or smaller.
L or XL means split it into a parent with sub-issues. If the team has estimates turned off, skip this.

Priority: Urgent means Effort can't be used to build itself. High means on the current milestone's critical path.
Medium is planned work and Low is nice to have. No priority means not triaged.

## Writing an issue

Before creating, search with `list_issues` (team `EFT`, `query`) to avoid duplicates. The team's default template,
"Effort issue", has this shape. Write for a person first:

```
Title: the outcome, in the user's words ("See every checkout in the project and who is working in each")

One paragraph: who notices what, and why it matters.

## Done when
- Observable, checkable bullets.

## Today
- What happens now, with file paths and config keys.

## Out of scope
- What not to touch, and the follow-up issue if there is one.

## Verify
- pnpm --dir mac-app typecheck, pnpm --dir mac-app test, the Python unit tests.
- What to try live in Rex, if live-check.

>>> Agent notes
Files likely involved, related PRs, constraints from AGENTS.md.
>>>
```

Put it in a project and milestone unless it is deliberately standalone, as a bug can be. Link blockers with
`blockedBy`/`blocks`, not in prose. Do not invent dependencies the work doesn't have.

**Definition of ready**, needed before an issue moves to Ready:

1. *Done when* exists and every bullet is checkable.
2. Estimate M or smaller, or the issue is a parent with sub-issues.
3. Type, Area and Profile are set, plus Risk when the change is a one-way door.
4. Blockers are linked as relations.
5. Open questions are answered, or split out as Decision issues that block it.

## Working an issue

1. Start from the ticket ID: `rex-effort burst EFT-N` (add `-p PROFILE` from the Profile label). Effort names the
   block after the ticket, and the PR title carries the name, so Linear links the PR. If you open a PR by hand,
   put `EFT-N` in the branch name or title, or `Fixes EFT-N` in the body.
2. Only burst a sub-issue whose blockers are Done. Check with `get_issue` and `includeRelations: true`.
3. One sub-issue, one PR. If you find more work, file it (below) and do not widen the PR.
4. When the reviewer starts, move the issue to Agent review. When proof starts, move it to Proof. Comment the
   report path and proof link with `save_comment`.
5. Put decisions and their reasons in an issue comment, not only in the chat, so a future teammate finds them.

## Views

The team has shared views for the questions agents ask most. Read one with `list_issues` and `customView`:
"Ready for agents" (what can be burst now), "Blocked", "In flight", "Waiting on me", "Needs grooming", "Ideas",
"Bugs", "Agent-filed", "Releases" and "Shipped this week".

## Filing what you find

- **A bug** (including one fixed in the same effort): status Triage, Type Bug, Found by, Build, plus `regression`
  if it worked before. Add `agent-filed` when you are an agent. A screenshot or a one-line capture is fine. If the
  running effort fixes it, make it a sub-issue of that effort's parent.
- **A follow-up**: status Triage, the right Type, `agent-filed`, and `relatedTo` the issue it came from.
- **An open question only a human can answer**: Type Decision, status Triage, and make it block the work that
  waits on it.

## Releases

Each version gets one issue with Type Release, and sub-issues for the test build and the stable build. Releases
follow `docs/macos-release.md`.

## Never

- Merge a PR, or mark code work Done without a merge.
- Change team settings, statuses, label groups or templates. Ask the human.
- Delete issues. Cancel, or mark as duplicate.
- Put secrets, keys or tokens in an issue, comment or attachment.
