---
name: rex-effort
description: Run multi-agent efforts in Rex with rex-effort - one Rex session per effort, an Orchestrator window, agent blocks detached into folders, serve as the engine and an optional Board cockpit, burst, handoff, the NEEDS YOU, DONE and RECORD conventions. Use when you are the orchestrator or an agent in a rex-effort session, when asked about a block ("how does X work in block Y"), to kick off or burst agents for an effort, or to set up a new effort.
---

# rex-effort

A Rex session = one effort. Tool: `rex-effort` (see the README in the source checkout).
Config `~/.rex-effort/efforts/<name>.json` (`"session"` = Rex session label); state `~/.local/state/rex-effort/<name>/`.
Check you are in one: `rex-effort config` (resolves the current session). After a compaction or a fresh start, run `rex-effort handoff` first.

Use Rex's terms with users: **session** (the effort), **window**, **block** (a terminal pane;
id `block:…`), **placed** / **detached** (in a window / running in no window), **label**.

## Reading live terminals from a source checkout

Use `rex-effort live sessions`, then `rex-effort live blocks SESSION_ID` and `rex-effort live capture BLOCK_ID`.
Choose full IDs from the lists. `rex-effort live watch` streams events without acting on efforts.
The CLI and terminal Board use Node 24. The Mac app starts or reconnects to the TypeScript service automatically.
Burst, signals, transcript hooks and other effort commands use the same CLI as before.
In the Mac app, a live orchestrator or agent without recorded chat history shows its Rex terminal. Its composer still sends to the block.

## Switching harnesses

Use the model picker beside Send or `rex-effort switch BLOCK --agent codex --model MODEL`.
A working block requires `--interrupt`. The chat keeps its earlier recorded sessions. The new agent begins with its
handoff. New agents keep the same Rex block ID. On the first switch of an older agent, use the successor ID printed
by the CLI for raw Rex commands. The old ID continues to open its chat and works in rex-effort commands.
If a supervised harness exits, press Enter in its block to restart it.

Claude Code invokes the orchestrator skills as `/re:effort-handoff`, `/re:effort-status`, etc. In Codex type `$` and
pick the corresponding effort skill. The README shows how to link `skills/effort-*` into `~/.agents/skills`.

## Roles (inferred, no registration)
- **Orchestrator**: the one block labeled by config `orchestrator`. Receives kickoffs: "Work through XXX-NNN and all its subtickets."
- **Agent**: any block running Claude Code / Codex. Folder = basename of its git checkout (worktrees resolve to the main repo).
- **Recorder**: block name matches config `recorder.match` (default `^recorder`).
- **Service**: a block running a non-shell process (dev servers).
- **Board / Block windows**: the cockpit; never touch them.

## Orchestrator: delegate, don't build
- Implementation goes to agent blocks; the orchestrator plans, briefs, watches and reviews, it does not build inline.
- "New session / new agent for a task" means a block in **this** session: `rex-effort burst`, never `rex-effort new`.
- `rex-effort burst --name DEMO-123 -p <profile> --repo <repo> --brief <file>` (new worktree `<worktrees>/<repo>-<name>`) or
  `rex-effort burst -p <profile> --dir <checkout> "one line"`. A profile is who (harness, model, prompt, skills, finish mode: `report`,
  `pr`, `green`, `standing`); `rex-effort profiles` lists them. Built-in harnesses: `claude`, `claude-lean`, `codex`, `opencode`
  (each with a `kind`, which the Board's `harness` and the Mac app's chat follow; a Codex burst starts its thread in
  Codex's app-server daemon and runs `codex resume <thread>`, so its chat's rollout file is recorded exactly and the
  app sends to it over the daemon, not by typing; with the daemon down it starts as before and its rollout is found by
  the brief its first message names, so keep `{brief}` in `texts.read`). It starts the agent on the brief plus a conventions footer, detaches the
  block into its folder and records it. Name = ticket id when there is one (PRs map to it); without `--name` it is `BURST-n`.
  A ticket id alone (`rex-effort burst DEMO-123 --repo <repo>`) takes the brief from the ticket itself: its markdown brief in `tickets_dir`, else Linear (images saved beside the brief).
  Profiles are global (`~/.rex-effort/burst.json`; prompts in `~/.rex-effort/prompts`, or `$REX_EFFORT_HOME/prompts` when set, skills by name or path); change one for this effort only under `burst` in the effort config.
  Use the profile's harness, model and skills unless the human says otherwise; `--skill` / `--without-skill` change one run, never
  the profile. A skill the harness cannot find by itself (Codex and OpenCode read `.agents/skills` and `~/.agents/skills`, not
  `~/.claude/skills`) stops the burst or switch with the fix; `burst --check` / `switch --check` show it without starting anything.
  Never link or copy a skill into a harness folder to get past it: ask the human.
  The Mac burst dialog checks skills in the selected location. With Repo and Directory blank, it resolves the profile’s place and directory from the selected effort’s orchestrator checkout. Enter an absolute location if that checkout is unavailable.
  In the Mac app, Settings → Agents → Profiles and the dashboard’s Setup section edit the harness and model for future bursts. Harness default lets the harness choose. Resetting a field restores inheritance.
  Change it with `rex-effort config set burst.profiles.<p>.<key> <value>` (`--global` for every effort). `rex-effort settings` lists every setting, where its value comes from, and what is broken (e.g. a model or effort on a harness that takes none, as opencode's TUI: `burst` warns, the burst runs on opencode's own). `--agent codex` on a profile with a Claude model runs Codex's default model, and `burst` says so: pass `--model gpt-…` for another.
- A burst is finished when its finish checks pass (PR open, checks green, report written, proof current), not when it prints DONE;
  the engine (`rex-effort serve`; a Board only while no serve runs) nudges idle unfinished bursts and raises them as asks after `nudge_max` nudges. `rex-effort blocks` shows `LEFT` for them.
- One writer per checkout: `--dir` refuses a checkout another block works in; use `--repo`, or `--shared` for a block that
  must not commit there. Declare what a block holds (`--holds db:x`, `rex-effort hold`); ports are found by themselves.
- List blocks: `rex-effort blocks` (role, state, DONE/ASK, ticket or task, PR, holds, now). Read one: `rex-effort capture <block> [-n 200]` (scrollback included). Type into one: `rex-effort send <block> '<text>'`.
  `<block>` = a block name (unique substring works), the full block id the user copies from the Board, or its last 6+ characters (the Board's `block id` column). Raw `rex` needs the full label (`demo/sample-task`) or block id.
- To answer "how does X work in block Y": capture the block for its worktree and recent steps, then read the code in that worktree yourself; ask the block's agent only if its reasoning isn't on screen.
- PR titles/branches must contain the ticket id (config `ticket` regex).

## Every agent: conventions the Board reads
- Need the human? Run `rex-effort ask "<one-sentence question>"` in your block, then end your turn. It lands in the user's Inbox (Mac + Rex iOS) and stands until a reply comes or you work again. Don't use it for status updates.
- Finished? Write your report, then run `rex-effort done <report path or one line>`. Both reach the orchestrator once (`DONE name: …`), so it need not poll `capture`. They are records in the effort's action log, not lines on your screen: a wrapped or scrolled line loses nothing. (A printed `NEEDS YOU:` / `DONE:` line is still read as a fallback, for agents that do not run the commands.)
- Proof video: send a recorder `RECORD #<pr> <worktree> <tickets>`; it answers `RECORDED #<pr> <url>` or `RECORDER BLOCKED ...`.
  Recorders boot the PR's worktree themselves (own isolated server per PR, repo untouched) when config `recorder.setup` is `self` (default);
  with `orchestrator`, the orchestrator points a shared dev server at the worktree before sending RECORD. New recorder: `rex-effort recorder-add` (a burst of the `recorder` profile).
- **Never merge a PR** (CLI, API or script). Merge is the user's only gate; ready = open, not draft, CI green, approved, proof current.
- Don't close or relabel other blocks; finished agent blocks are retired from the Board (archives scrollback first).
  Every block rex-effort closes stays in the effort's archive (`rex-effort archived`): its transcript, saved screen,
  report and PRs, readable in the Mac app.

## Commands
| | |
|---|---|
| `rex-effort new NAME --repo PATH [--agent HARNESS] [--model M] [--effort-level L]` | new session + config + Orchestrator, a Board only with `board_window` (serve is the engine; also Rex action "Effort: New Effort…", and the Mac app's + in the sidebar) |
| `rex-effort burst "task" [-p PROFILE] [--name N] --repo\|--dir … [--brief F] [--parent BLOCK]` | new agent block from a profile, briefed and detached; its parent is the block that ran it (none for the orchestrator) |
| `rex-effort profiles` | burst profiles, harnesses and finish modes (`--json` for the Mac app, as `settings`, `sweep`, `retire`) |
| `rex-effort handoff` / `note "…"` / `holds` | state after losing context / add a note / ports and holds (`hold`, `release`) |
| `rex-effort init` / `open` | adopt the current session / add a Board window (optional: a viewer while serve runs) |
| `rex-effort serve --install` | keep the engine running with the Mac app closed (a launchd agent); `doctor` says when nothing acts for an effort |
| `rex-effort detach` / `place` | detach blocks into folders / place each back in its own window |
| `rex-effort blocks` / `capture` / `send` | list / read / type into blocks |
| `rex-effort board` / `inbox` | plain-text board (what the user sees) / merge-ready PRs, asks, DONEs as JSON |
| `rex-effort retire [--yes]` | close idle agent blocks whose PRs are all merged/closed |
| `rex-effort retire BLOCK` | close exactly that block now and archive it (any but the orchestrator) |
| `rex-effort archived` | the effort's closed blocks, newest first |
| `rex-effort archive [--yes]` | end the effort (alias `close`): final handoff, archive every block, kill the session (orchestrator: the human says so first) |
| `rex-effort doctor` | what is broken in this effort, each with its fix; exit 1 when something is (`--json`: `{"problems": [...]}`, exit 0) |
| `rex-effort sweep [--yes]` | retire, plus remove each merged PR's worktree and local branch when nothing is lost, and update the checkouts |
| `rex-effort portfolio` | working/blocked counts across all sessions (`--json`: every effort, live or not, then live sessions with no effort config, for the Mac app) |
| `rex-effort board --json` | the effort home as JSON for the Mac app: blocks (with parent, transcript), inbox, PRs, tickets |
| `rex-effort serve` | one long-lived Rex link for the Mac app (JSON lines on stdin / stdout, README); the app starts it, never run it by hand |

`burst`, `send`, `retire`, `sweep --yes`, `archive --yes`, `note`, `new`, `done` and `ask` record each action in the effort's action log
(`<state>/actions.jsonl`, with the time and your block): the Mac app shows each as a card on the tool call that ran it.
Nothing is printed for it, so filter, redirect or wrap their output as you like. Fields per action: the README's Action log.

Hotkeys: ⌥⌘A what needs me, ⌥⌘S Board (reopens it if closed; or `rex-effort open`). The Board window's label carries live counts: ⟳ working, ✋ blocked, ✉ needs you.
