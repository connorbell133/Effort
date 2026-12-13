# rex-effort

A cockpit for running a multi-agent effort in a [Rex](https://www.superlogical.com/rex) session, for any repo.

Rex terms used throughout: a **session** holds **windows** (tabs); a window shows **blocks** (terminal
panes). A block is **placed** in a window or **detached** (still running, in no window). Every block
has a **block id** (`block:…`) and a **label**; rex-effort labels detached blocks `Folder/name`.
rex-effort uses Rex's names wherever Rex has the thing (session, window, block, label, placed / detached,
host, client) and its own only where Rex has none: effort, orchestrator, burst, profile, finish mode, hold,
and **folder**, which is a label prefix, not a Rex primitive.

Everything is inferred from the session: roles from processes and Rex program status, folders and
repos from each block's git checkout. A config is optional.

## Files

Read the one file your task needs. Each starts with a contents list.

| File | Read it for |
| --- | --- |
| [cli.md](cli.md) | Every `rex-effort` command, the JSON it prints for the app, and how `burst` picks who, where and what. |
| [bursts.md](bursts.md) | Profiles and burst config, harness switches, finishing and its checks, kickoffs, and accept, reject and queued bursts. |
| [checkouts.md](checkouts.md) | Worktrees, shared checkouts, the checkout map, Jujutsu, checkout policy and bootstrap, and ports, services and holds. |
| [config.md](config.md) | Every config key, project settings and dedicated leads, remote hosts, and where files live. |
| [engine.md](engine.md) | The service (`serve`), its link to Rex, the action log, signals, and what the host records locally. |
| [board.md](board.md) | The Board's panes and keys, and the recorders that post proof. |
| [app.md](app.md) | The desktop and browser app: dashboards, sidebar, chat, right panel, notifications, and the HTTP bridge. |
| [setup.md](setup.md) | Putting the CLI and skills in place, and what Setup checks on a Mac. |
| [scorecard.md](scorecard.md) | The weekly product and release scorecard and publishing it to PostHog. |

## Agent conventions

- Run `rex-effort ask "<question>"` when you need the human, and `rex-effort done <report path or one line>` when
  finished (Signals). Each reaches the Inbox and, once, the orchestrator. A printed `NEEDS YOU:` / `DONE:` line still
  works as a fallback.
- Writers split a shared checkout by area: a helper (burst `--as helper` or `--shared`) never commits, switches
  branch, stashes or resets there; it leaves changes uncommitted and puts `rex-effort changed` in its report. A writer
  commits only in its area (Shared checkouts).
- Recorder plugin: `RECORD #<pr> <worktree> <tickets>` → `RECORDED #<pr> <url>` or `RECORDER BLOCKED …`;
  the proof comment's first line carries the recorded commit SHA.
