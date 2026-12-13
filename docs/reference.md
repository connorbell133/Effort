# rex-effort

A cockpit for running a multi-agent effort in a [Rex](https://www.superlogical.com/rex) session, for any repo.

Rex terms used throughout: a **session** holds **windows** (tabs); a window shows **blocks** (terminal
panes). A block is **placed** in a window or **detached** (still running, in no window). Every block
has a **block id** (`block:…`) and a **label**; rex-effort labels detached blocks `Folder/name`.
rex-effort uses Rex's names wherever Rex has the thing (session, window, block, label, placed / detached,
host, client) and its own only where Rex has none: effort, orchestrator, burst, profile, finish mode, hold,
and **folder**, which is a label prefix, not a Rex primitive.

- **Inbox** — PRs ready to merge (green CI, approved, proof current), questions agents ask you,
  pending approvals and agents that say they are done (`rex-effort done`; see Signals). An ask leaves once it no longer
  stands (a reply, the block working again, a later signal); a DONE leaves once every PR of its block is merged or closed. Enter opens the block; `e` replies in place;
  `d` dismisses an ask or DONE; `m` opens the PR's merge page (the tool never merges).
- **Status** — counts, progress per parent ticket, then two tables:
  - **Blocks**: every block in this Rex session, by folder (the agent's repo, Recorders, Services,
    Shells), with its block id, ticket (or the task it was burst with), PR, what it holds (listening
    ports, declared holds, `shared` checkout), age and what it is doing now. Enter places it in the
    single `Block` window; `v` previews its screen in place of the PR table; right-click or `y`
    copies its block id.
  - **Pull requests**: CI, review, proof, Linear state and owning block.
  `k` kicks off a parent ticket on the orchestrator; `b` starts a burst (`[-p PROFILE] [--repo|--dir PATH] task`;
  no place = the orchestrator's checkout); `c` sets a key of the effort config (`KEY VALUE`, or `KEY` to remove it);
  `S` opens Settings;
  `s` detaches all agent, service and recorder blocks.
- **Settings** (`S`) — every setting as this effort resolves it, where each value comes from (this effort's
  config, `~/.rex-effort/burst.json`, or the built-in starter) and what is broken: a prompt or skill that can't be
  found, a check that doesn't exist. Settings are grouped (the effort, each profile, finishing, each harness, wording). `p` shows only problems;
  `c` opens the config box on the selected key for this effort, `g` for every effort.
  `rex-effort settings [FILTER] [--problems]` prints the same.
- **Checkouts** (`3`) — the checkout map as text (see Checkout map below): each checkout with its branch, changes, PR
  and trouble, and an agent row under each. Enter on a checkout opens its available actions, using the same commands as
  the desktop map. Enter on an agent places it in the `Block` window. Enter on `… N finished` opens or folds those checkouts.
  `1` and `2` go back to Inbox and Status.
- **Recorders** (`Q`) — what recorder blocks do, which PRs are due for proof and why not yet, every
  request and result. `R` records the selected PR (on the selected recorder if it is idle), `A`
  toggles auto-record in the effort config, `o` opens the proof or PR, `j` opens the recorder block.
  `recorder.setup` decides how: `"self"` (default) recorders boot
  each PR's worktree on their own isolated server, so `R` and auto-record send `RECORD` straight to them;
  `"orchestrator"` recorders film a shared dev server, so `R` asks the orchestrator (`texts.record_via_orchestrator`) to
  point it first and then run `rex-effort record PR --recorder NAME`, and auto-record stays off.
  `rex-effort record PR [--recorder NAME]` (PR: `N` or `owner/repo#N`; not `#N`, which a shell reads as a comment) is the
  same request from the command line:
  `R`, auto-record and `record` use `texts.record_request` for the request sent to the recorder and shown in its starting
  prompt. An existing `recorder.request` in the effort config takes precedence. Keep the format `VERB #{n} {worktree} {tickets}`
  if you rely on the screen fallback. Effort notes the request in `state.json` `requested` (the PR's head, the recorder)
  and records a `record` action. It needs an
  idle recorder (the named one, else the first that holds no other PR's proof) and the PR's local worktree. With
  `"orchestrator"`, `record` also holds the recorder (`proof:owner/repo#N`, shown by `holds`) until it answers, and
  refuses another PR while it holds one. A `RECORDED #N` / `RECORDER BLOCKED ... #N` line printed on its screen after
  the request counts as the answer and drops the hold too.
  A recorder answers with `rex-effort recorded PR URL` or `rex-effort record-blocked PR "why"` in its block: a
  `recorded` / `record_blocked` action, the request marked answered (the PR column shows `recorded` or `BLOCKED`), the
  hold dropped. A bare `N` is matched against requests still pending, that recorder's own first; pending in two
  repos, it is refused until the repo is named. The history reads those actions first, and falls back to the recorder's screen (`RECORDED #N URL` /
  `RECORDER BLOCKED …` after a typed `RECORD` line, under a Codex `›` or a Claude `>` / `❯` prompt) for requests typed by
  hand and recorders that print instead. `rex-effort recorder-add` starts a recorder: a burst of the `recorder` profile (`-p` picks another), so its
  harness, prompt (`prompts/recorder.md`), proof skill and folder are yours to change.

Everything is inferred from the session: roles from processes and Rex program status, folders and
repos from each block's git checkout. A config is optional.

## Use

Follow the [first-run quickstart](../README.md#quickstart) to install and run the app and shell CLI. The
[GitHub skill installation routes](../README.md#install-effort-skills) cover Claude Code and Codex.

The Claude Code plugin puts `bin/rex-effort` on the PATH inside its plugin environment. For fresh shells,
add the absolute `bin` path from your Effort source checkout to your shell PATH. The plugin's
[SessionStart hook](../hooks/hooks.json) records a Claude session ID and transcript path when it starts in
an Effort Rex block. Use a newly started block to check for chat history. `board --json` exposes the
recorded association as `transcript`.

For Codex, you can also link all direct skills from a persistent local checkout. Run this at its root:

```sh
mkdir -p "$HOME/.agents/skills"
for skill in "$PWD"/skills/*; do
  [ -f "$skill/SKILL.md" ] || continue
  dest="$HOME/.agents/skills/${skill##*/}"
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    printf 'Already present, check its source: %s\n' "$dest"
  else
    ln -s "$skill" "$dest"
  fi
done
```

Direct Codex skills use names like `$effort-status` and `$setup-effort`. In Claude Code, the plugin uses
`/re:effort-status` and `/re:setup-effort`. With the Codex plugin, use the skill name shown in a fresh
thread's `$` picker. Effort Settings checks the direct `rex-effort` skill and its link action installs
that one skill. A plugin-only install can work in Codex while Effort still offers to link the direct skill.

Codex transcript association uses the daemon thread or a matching rollout. A Codex burst
starts its thread in that daemon instead (`apps/desktop/src/engine/codex.ts`: `thread/start` with the harness's `thread`
settings, the profile's model and effort, then a first turn on the brief, since Codex writes no rollout before one) and
the block runs `codex resume <thread>` (the harness's `resume` line), so the record is exact (`transcripts`, with
`kind: "codex"`) and the TUI is a client of the daemon: the Mac app can then send to it without typing (below). The
daemon's socket is used only when it is this user's own, in a folder no one else can write. A `-c` flag (how effort
was set) would take the TUI out of the daemon; `-m` and the bypass flag keep it in. When the daemon is not there, the
block starts on `cmd` as before, and rex-effort finds its thread itself: the rollout file
(`~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<thread>.jsonl`, read only) whose folder is the burst's, started after
the burst, and whose first message names the burst's brief (`effort.find_rollout`). The board records it the first
time it sees one; `codex resume` appends to the same file, so the record holds. A Codex block not started by `burst`
(no brief to match) has no record and shows its terminal. Nothing is written to `~/.codex` by rex-effort; a thread
started with `approvalPolicy: never` and full access makes Codex trust its folder in `~/.codex/config.toml`, as
answering its trust dialog does.

    rex-effort new NAME --repo PATH [--agent HARNESS] [--model M] [--effort-level L]   # session + config + Orchestrator
                               # (+ Board with board_window); the orchestrator runs that burst.json harness (default
                               # claude) with its flags, as a burst would; a raw command also works as --agent
                               # --kickoff FILE|TEXT [--from BLOCK]: the kickoff and its source in the new effort's state
                               # before its orchestrator starts (Kickoff below)
    rex-effort kickoff [--json]          # this effort's kickoff, where it came from, whether it was acknowledged
    rex-effort kickoff --ack "goal; first action"   # the reply, sent to the block the kickoff came from
    rex-effort record PR [--recorder NAME]          # ask a recorder for proof of a PR (Recorders above)
    rex-effort recorded PR URL / record-blocked PR "why"   # a recorder's answer, in its block
                               # text that starts with a dash is text when it has a space in it ("- no server", also
                               # for ask, done, note and any option's value); one dash-led word (-x) is read as an
                               # option: put -- before it
    rex-effort serve --install # a launchd agent keeps the engine (serve --daemon) running with the Mac app closed
    rex-effort serve --http    # the bridge over HTTP with no Mac app, for browsers and other hosts (Remote hosts);
                               # with --install, its own launchd agent
    rex-effort serve --password show   # this host's bridge password (made if there is none); reset, off
    rex-effort init            # starter config for the current session → ~/.rex-effort/efforts/<name>.json
    rex-effort open            # Board window running the cockpit (⌥⌘S also reopens it; q needs two presses); optional:
                               # serve is the engine, a Board acts only while no serve runs
    rex-effort detach          # blocks this effort started (bursts, recorders) into folders; others stay placed
    rex-effort place           # undo: each detached block back in a window of its own
    rex-effort reopen AGENT    # an agent whose block or session is gone: its harness resumes its recorded conversation
                               # (Claude session, Codex thread) in a new block; AGENT is its burst or orchestrator name
                               # or any block ID it ran in. Its state, chat and routes follow; a running one is left alone
    rex-effort board           # plain text; also inbox (JSON), portfolio, retire [--yes], config
    rex-effort doctor          # what is broken: settings, nothing acting (no serve, no Board), no orchestrator, stale state,
                               # efforts whose session is gone
    rex-effort sweep [--yes]   # clear finished work: retire done blocks, remove merged worktrees + branches (and merged-back forks), update checkouts
    rex-effort accept BLOCK [NOTE]            # the orchestrator's verdict, recorded: its DONE leaves the inbox, queued bursts start
    rex-effort reject BLOCK "what is missing" # recorded, and texts.rejected is typed into the block
    rex-effort burst "task" --after BLOCK     # queue it: it starts in BLOCK's checkout, on its branch, once BLOCK is accepted
    rex-effort queue [--json]                 # the queued bursts, in order; queue move NAME N | cancel NAME | start NAME
    rex-effort queue defer BLOCK --after OTHER  # a burst that has not started (no commits, no changes): close it, queue it again
    rex-effort sweep --skip NAME --yes   # ...but leave that block, worktree path or burst alone (repeatable; the app's Sweep checklist)
    rex-effort retire BLOCK    # close exactly that block now (agent, burst, service, shell; never the orchestrator)
    rex-effort archived        # the closed blocks, newest first: transcript, saved screen, report, PRs
    rex-effort archive [--yes] # archive the effort (alias: close): final handoff, archive every block, kill its Rex session;
                               # the app files it under Archived

JSON for the Mac app (`apps/desktop/`; the shapes are `apps/desktop/src/shared/effort.ts`, every one with `host`: `"local"` as an engine prints it, a connection's name once the app has read it from another host, see [Remote hosts](#remote-hosts)):

    rex-effort portfolio --json      # EffortSummary[]: every config in ~/.rex-effort/efforts, live or not, with doctor's problems
                                     # and needs_you (asks and merge-ready PRs); `inbox` also includes completion reports
                                     # (null when not collected), which the app's notifications read,
                                     # then every live Rex session without one (effort: false; -e LABEL init makes it an effort)
    rex-effort -e NAME board --json  # EffortHome: blocks, inbox (ask / done / merge), PRs, tickets; never acts (no nudges, no notices);
                                     # NAME may be a plain session's label: its blocks, roles inferred
    rex-effort doctor --json         # {"problems": [...]}, exit 0
    rex-effort -e NAME settings --json   # SettingRow[]: what `settings` prints, one row per key; outside Rex with no -e,
                                         # the global settings alone (as `config set --global` then works there too)
    rex-effort -e NAME profiles --json   # Profile[]: each profile resolved, with `source` naming the fields the effort or burst.json set
    rex-effort -e NAME prompt FILE --json  # PromptFile: a profile's prompt file, its text, and whether it is yours or built in
    rex-effort -e NAME sweep --json [--yes]    # the lines sweep prints, as a list (dry without --yes); retire and close --json the same
    rex-effort -e NAME retire BLOCK --json     # closes the block, archives it: ["retired NAME → screen path"]
    rex-effort -e NAME archived --json         # ArchivedBlock[], newest first
    rex-effort -e NAME handoff --json          # Handoff: written fresh while live; once its session is gone, the last one (final)
    rex-effort -e NAME note [TEXT] --json      # Note[], newest first, after adding TEXT
    rex-effort new NAME --repo DIR [--agent H --model M --effort-level L] --json   # NewEffort {name, session, path}; refuses a name that is not a plain
                               # label (letters, digits, spaces, _ . -), an existing effort or session, or a missing directory

### Action log

Every action an acting command takes is appended, as one line of JSON, to the effort's action log
(`<state>/actions.jsonl`); nothing is printed for it, so filtering, redirecting or wrapping a command never loses one.
The Mac app's chat cards come from this log (`board --json`'s `actions`, which serve pushes as they are appended). A
preview (no `--yes`) and a read are no action and are not recorded; `--json` runs are. Every line has `action`, `effort`
(the effort's name; for `new`, the new one), `at` (ISO, UTC) and `by`: the block that ran it (`$REX_BLOCK`), `app` (the
Mac app sets `REX_EFFORT_BY=app`), `board` (the Board's retire), or null (a plain shell, or a block of another session).
A line is under 2 KB: long text and lists are cut, and `"cut": true` says so. The shapes are `EffortAction` in
`apps/desktop/src/shared/effort.ts`.

Bounded, not a cache: once `actions.jsonl` passes 128 KB it is renamed `actions.1.jsonl` (replacing the one before), so
at most about 256 KB is kept per effort; an EffortHome carries the last 200 actions. Several writers (CLI, Board,
another block) append under one `flock` on `actions.jsonl.lock`. `new` is recorded in the effort it was run from (its
card belongs in that chat), or in the new effort's own log when run from outside an effort (the app).

| `action` | recorded by | fields |
|---|---|---|
| `burst` | `burst`, `recorder-add` | `block` (id), `name`, `profile`, `harness` (its harness `kind`, else the harness name or command), `branch`, `dir`, `brief`, `report`, `task` |
| `send` | `send` | `block`, `name`, `text` |
| `key` | `key` | `block`, `name`, `keys` (as Rex got them) |
| `retire` | `retire BLOCK`; `retire --yes`, one per block; the Board's retire; `burst --replace` (with `replaced: true`) | `block`, `name`, `screen` (the saved scrollback) |
| `sweep` | `sweep --yes` | `retired` [{`block`, `name`}], `removed` [{`path`, `branch`, `pr`}], `kept` [{`path`, `reason`}], `forgotten` [{`block`, `name`}] |
| `archive` | `archive` / `close --yes` | `session`, `closed` [{`block`, `name`}] |
| `note` | `note TEXT`, `note --clear N` | `text`, or `cleared` (N) |
| `new` | `new NAME` | `session`, `path` (its config), `repo` (the project's checkout), `checkout` (its own worktree, when it has one), `kickoff` (the kickoff's path, with `--kickoff`) |
| `record` | `record PR`, the Board's `R`, auto-record | `block`, `name` (the recorder), `pr` (`owner/repo#N`), `head`, `text` (the request typed) |
| `recorded` / `record_blocked` | `recorded PR URL` / `record-blocked PR WHY`, run by a recorder in its block | `block`, `name`, `pr`, `url` / `text` |
| `done` / `ask` | `done [TEXT]` / `ask QUESTION`, run by an agent in its block; the engine, for a printed marker (below) | `block`, `name`, `text` (report path or one line; the question), `via` (`"screen"`: read off its screen) |
| `accept` / `reject` | `accept BLOCK [NOTE]` / `reject BLOCK "what is missing"` | `block`, `name`, `text` (the note; what is missing), `done` (the time of the DONE it judged, when there was one) |
| `queue` | `burst --after BLOCK` | `name` (the queued burst), `after` (the block id or queued name it waits for), `text` |
| `queue_start` / `queue_failed` | `queue start NAME`, which the engine runs once its block is accepted | `name`, and `block`, `after`, `dir` (started) or `text` (the error) |
| `queue_cancel` / `queue_move` | `queue cancel NAME` / `queue move NAME N` | `name`, `position` (move) |
| `defer` | `queue defer BLOCK --after OTHER` | `block`, `name`, `after`, `text` |

The Mac app does not show the `accept` … `defer` actions as cards yet.

### Signals: DONE and NEEDS YOU

An agent says it is finished with `rex-effort done [REPORT-or-line]` and asks the human with `rex-effort ask "QUESTION"`,
run in its own block (`$REX_BLOCK`; its name from its burst, else from Rex, which also checks it is a block of the
effort's session). Each records a `done` / `ask` action, and that record is what makes the block done or asking in
`collect`, the inbox, `board --json`, the dashboard and the sidebar: the same for every harness, with no screen read.
The host runs these commands when connected. Standalone commands work from the same effort data when no compatible
host is available. A send whose delivery cannot be confirmed shows that result without sending the message again.
Check the target conversation before retrying. Cancelling a queued CLI send before delivery removes its wait, and
`rex-effort wait` returns exit 124 if its deadline passes.
A block's signal is its last `done` / `ask`. It stops standing when:

- the block signals again (an ask replaced by a done, or the reverse);
- a `send` to the block is recorded after it (`rex-effort send`, the Board's reply);
- the block works again after it waited on it: the engine notes in `state.json` `waited` when the block went idle
  after the signal (Rex's status time), and once it sees it working after that the signal is over for good. This is
  how a reply typed in the terminal or the app's chat answers an ask, and review findings sent after a DONE end it;
- for one read off a screen, an ask the screen no longer shows open.

The Board's `d` takes an ask or a DONE out of the inbox only (`answered` / `done_seen`, keyed by the signal's time, so
the same words said again are news). The app shows a DONE report under **Unread messages** until you open its chat
on that device. The recorded signal time distinguishes a later report from one you already read.
The engine (serve, or a Board while no serve runs) acts on the log append it already watches: it types each standing
signal into the orchestrator once (`texts.notice_done` / `notice_ask`; a DONE only once its finish checks pass), with the
signal's time in `state.json` `pushed` under the state lock, so exactly once across serve restarts and a Board engine,
and asks GitHub at once after a DONE.

Fallback: a block that has never run the command (an old session, a harness that ignored the convention) still has
its printed marker (`done_marker` / `ask_marker`, read from its screen as before) taken as its signal. The engine
records it once per text with `via: "screen"` and says so on stderr (`a printed DONE: instead of running rex-effort
done`); a view with no engine shows it without recording it. Once a block has run the command, its screen is not
read for that kind again. A question a harness asks through its own UI (a permission prompt) is Rex status `blocked`,
as before. For Codex the visible screen decides: Codex's startup **Hooks need review** picker, when the whole picker
closes the screen (heading, its three numbered choices, its footer last), becomes an ask that says what it asks
("Codex wants you to trust 2 new or changed hooks …") and carries its choices (Review hooks, Trust all and continue,
Continue without trusting). A copy printed higher up, with Codex's own composer or approval below it, is not taken
for it. Needs you shows the choices as buttons (`answerPrompt`): the bridge reads the screen again and presses that
choice's keys only while the same picker is still on it. Trust all asks once more before it presses anything, and
nothing is trusted unless you pick it. A Codex block Rex still calls `blocked` with no Codex question on its visible
screen (no approval, no `request_user_input` question, no hooks picker) is working when
Codex shows `Working (… esc to interrupt)`, else idle, so it leaves Needs you. Of a block's status records, a
`blocked` one wins only while it is the block's own or no older than it.

### Runtime

The CLI, Mac app bridge, background service, hooks and terminal Board share the TypeScript engine in
`apps/desktop/src/engine/`. The CLI runs from a source checkout with Node 24 and Rex on PATH. The Mac app
uses Electron's own Node runtime. The terminal Board presents its inbox, status and settings as a keyboard-
and mouse-navigable list. POSIX job control and advisory locking use the system Perl on macOS.
Python and uv are needed only to run the release-script tests.
After building the Mac app, `node apps/desktop/scripts/check-runtime.mjs` checks the app and CLI against a private Rex server.

The app connects with `rex-effort serve --connect`. The first connection starts a detached service and
later connections reuse it, including after the app quits. Existing effort configs, state, action logs,
transcripts and locks keep their paths and formats. If the previous service owns the socket, restart it
using the new CLI. For a launchd installation run `rex-effort serve --install` from the new checkout.

For a read-only diagnostic against Rex, use `rex-effort live sessions`, `live blocks SESSION_ID`,
`live capture BLOCK_ID` or `live watch`. Use full Rex IDs. These commands share a separate observer that
has no effort engine lock. `live ping` reports its PID. A custom `REX_EFFORT_READ_SOCKET` connects to an
observer you started with `rex-effort live serve`.

### `rex-effort serve`: the engine, and one long-lived link to Rex

`rex-effort serve` holds every effort in memory and acts for it; the Board is optional. It is:

- **The model.** For each live session that has an effort config: its blocks (status, process, ports, screen facts),
  its bursts and holds (`state.json`, watched), its worktrees, PRs and tickets. It starts with one snapshot per session,
  then changes on events: a status, title, port or notification event asks Rex for that one block (`snap.lua` with
  `only`) and recomputes its `ask`, `done` and `now` without git or GitHub (and an appended action, a signal among
  them, recomputes `ask` and `done` from the log with no Rex call at all);
  a process or folder change, a block or window made, closed or renamed, a state or config file change, a PR poll, and
  every `interval` seconds recompute the effort (a `collect` from the model). A line appended to the action log (by
  anyone) pushes `{effort, fields: {actions}}` within a tick, with no Rex, git or GitHub call. Every read (`board`, `portfolio`,
  `archived`) uses the shared model. Plain sessions (no effort config) are not modelled:
  their board takes the process path, and Rex answers the link one call at a time.
- **The engine.** What only the Board used to do, now from the model and on events: type each new signal (DONE /
  NEEDS YOU, see Signals) into the orchestrator once, nudge unfinished bursts, request proof recordings (recorder `auto`), and detach new
  agent / service / recorder blocks. Exactly one process acts per effort: whoever holds `<state>/engine.lock`
  (`holdEngine` in `acting.ts`). Serve takes it when it can; a Board takes it only while no serve holds it, and is a viewer
  otherwise, so a Board and serve never both act. A Board that took over while serve restarted gives the lock back as soon as
  a serve runs again (serve holds `serve.lock`), so a Board left open on older code never acts in its place. `board --json` says who acts (`engine`: `serve`, `board` or null),
  and `doctor` reports an effort nothing acts for.
- **The one GitHub poller.** The open PRs every `pr_poll_seconds` (default 45), the full lean list every 10 minutes or
  at once when the set of open PRs changed, and at once after a burst says DONE, on new burst branches, and when asked
  (`poll`: the app asks on window focus, so a PR merged on GitHub shows as you come back). `board --json` carries the PR data's age (`prs_at`). Linear states and
  check-command results are kept in the same process, with their own age (5 minutes, 30 seconds).
- **One serve per Mac.** The first serve listens on `~/.local/state/rex-effort/serve.sock` (`serve.lock` decides who);
  a `rex-effort serve` started while one listens only relays its stdin / stdout to it, so every app instance shares
  one model, one engine and one poller. `rex-effort serve --daemon` serves the socket with no stdin until it is
  killed, and `rex-effort serve --install` writes a launchd agent (`~/Library/LaunchAgents/com.rex-effort.serve.plist`,
  `KeepAlive`, log in `serve.log`, under `dev-env --` when `~/.rex-effort/.env.onepass` exists) that keeps one running
  from login, so efforts are nudged and notified with the app closed; `--uninstall` removes it. The Mac app starts the daemon on demand with `--connect` and leaves it running after quit.
- **The Mac app keeps no cache of its own.** Its main process asks serve's model for the portfolio and each board
  and passes serve's `{"patch": …}` lines straight to every window (IPC `rexEffort:patch`, and the
  HTTP bridge's event stream as `{"patch": P}`). One renderer store applies them to the portfolio and the boards on
  screen (`patchHome` / `patchSummaries` in `apps/desktop/src/shared/effort.ts`); a patch for a block the store does not
  have, a resync (`{}`) or serve coming back loads the value again. The dashboard shows the PR data's age (PRs
  checked) and the engine (Running = serve, Board, or Stopped). An effort whose session is gone gets an empty board from
  the model; the app gives it one state, **Session gone**, in the sidebar (a grey dot whose tooltip says why, not
  "has problems"), on the project dashboard and on its page. The page shows why, its chats (read only, from the
  archive: its orchestrator's recorded conversation and its bursts'), its last handoff, **Archive effort** and a way
  back to the project. An archived effort's page and sidebar row list the same chats. `snap.lua` answers a session
  that is gone with no blocks (`gone`), not a Lua error. While serve is down the app takes the process path, slowly and uncached.

#### Engine client protocol

The bridge uses a typed client on the private, owner-only `serve.sock` connection. It discovers the protocol
version and supported operation names through the existing `ping` and caches them while the Rex link is up. An earlier
TypeScript service that returns the original ping result receives the original request format for its existing
operations. An older client can still send that format to a current service. Direct HTTP and Electron callers
continue to use the named bridge methods and their existing caller and host checks.

Version 1 requests carry `version`, a positive integer `id`, `op` and a `params` object. The service validates
the envelope and parameters before dispatch. The Rex adapters exposed in version 1 cover session listing,
process inspection and screen reads. Replies echo the `id` and include `result` or a machine-readable
`code` with an `error` message. Pushed link status, Rex events and model patches carry `version` alongside
their existing fields.

Cancellation during capability discovery reports `cancelled_before_dispatch`. A timeout or disconnect after
the client writes the request reports `timeout_after_dispatch` or `disconnected_after_dispatch`, respectively.
The operation may already have run. The client negotiates compatibility before sending the operation and never
replays it on a timeout, a rejection or a new connection. Callers can still use the existing read fallback.

Desktop and browser preflight use the `burst.check` query when the selected host advertises it. The host runs
the read-only check in a worker, leaving the service free to answer other requests. Hosts without support use
the existing CLI preflight. An error from a supported host is shown by the client.

The versioned `burst.create` command records intent in this host's state directory under `burst-receipts/`.
The request ID identifies one submission and its input fingerprint. A repeat can return the recorded result or
an uncertain outcome. Recovery checks the saved queue and block records for the exact request ID. An uncertain
receipt keeps its identity across an engine restart.

##### Local command traces

Set `REX_EFFORT_TRACE_FILE` to an absolute path for newline-delimited trace output. Tracing is off by default.
For a one-shot check, run `REX_EFFORT_TRACE_FILE=/tmp/effort-trace.jsonl rex-effort settings --global --json`.
To see a client and engine span together, set the variable on both the bridge and the engine daemon, then request
a board or capture a block screen. Restart running processes with the variable set. The app
starts the daemon on demand when there is no running owner, passing its environment to the new process.

Trusted desktop IPC handlers start a trace in the Electron main process. The typed client carries W3C
`traceparent` through its private stdio relay and owner-only Unix socket when the engine's ping advertises
`protocol.traceContext: "w3c"`. The engine records a child span for the validated operation. Without usable
incoming context it starts a new trace. Existing peers can continue using their original request format.
Request IDs still correlate replies. Trace and span IDs are generated independently.

Output contains operation names, timing, span relationships and safe error codes. It excludes operation
arguments, responses, terminal content, error messages and baggage. Each process initializes its OpenTelemetry
SDK once when tracing is enabled. Local trace output is best-effort. On orderly CLI exit, the SDK has up to
250 ms to flush. Export failures leave command output and exit status intact.

Remote diagnostic logs and native operation traces share one local opt-in. Usage events have a separate opt-in. [Telemetry and privacy](effort-telemetry-privacy.md)

##### Local command outcomes

The CLI keeps unsampled outcomes for settled commands in `command-outcomes/` under the local Effort state directory.
Each row holds the registered command name, start and settlement times, release, coarse origin and outcome, and a random
local ID. These counts omit help, read-only burst preflight, dry runs, hooks, long-running services, and commands that end
before the CLI can record a result.
`REX_EFFORT_BY=automation` identifies an automated caller. App calls and terminal invocations are interactive. Invocations
without a reliable origin stay unknown. The files have owner-only permissions, rotate by UTC day, and retain six weeks.
If a file reaches its size limit or part of its history is unreadable, the reader reports incomplete coverage.

##### Local work timing

The host records timing for bursts it observes in configured efforts. The per-effort `state.json.work-timing.json`
file sits beside the existing state and is readable only by its owner. It stores observation times, normalized states,
and opaque local identifiers. Writes are batched and flushed on orderly host shutdown. The file retains up to
90 days of closed history. Its 2 MiB limit drops older settled events and coalesces older intervals into unknown time.
Timing comes from Rex and durable queue facts, independently of command tracing.

An interval between timely observations uses the earlier Rex status. Working is Rex's working state. Waiting is
an observed idle, blocked, or done state while the burst still has a live block. Missing status, a late snapshot,
connection loss, a restart, and the time since the last observation all contribute unknown time. A complete snapshot
can confirm that a block is gone. A status refresh for a different block cannot. A harness switch keeps one burst
history. Two independent bursts can accumulate agent time simultaneously.

Coverage is observed working and waiting time divided by total time in the reporting window. Working and waiting
distributions use bursts with observed time, including ongoing bursts. They report the sample count, arithmetic
mean, median, and nearest-rank p90. Queue delay runs from a known enqueue timestamp to a confirmed start. Ask-to-resume
runs from a fresh waiting snapshot that shows a recorded `rex-effort ask` to a subsequent observed working state
with continuous coverage. Pending or unconfirmed starts and resumes are excluded from completed durations.

The host shares one live `rex do --all rex_effort/link.lua` connection for reads and event delivery. Clients use
host operations for supported workflows, including send, burst creation and sweep. Terminal key input and opening
in Rex can still run directly. If the host is unavailable before dispatch, clients may use their compatibility path.
After a dispatched write loses its reply, the client reports uncertainty so it can be checked safely before retrying.

It speaks JSON lines on stdin / stdout (and on each socket connection), and exits when its stdin closes (its parent
went away), taking the link child with it. Requests carry an `id` of the caller's choosing, answered in any order:

| request | answer `result` |
| --- | --- |
| `{"id", "op": "ping"}` | `{"link": true}` while the Rex link is up, and `engine` lists the efforts this serve acts for. `runtime` identifies TypeScript and `pid` identifies the owner |
| `{"id", "op": "call", "method", "args"}` | any Rex API call (`session.list`, `session.list_blocks`, ...), as `rex api call` answers it |
| `{"id", "op": "block", "block", "method", "args"}` | a block's own method by block id alone (`process`, `format`, ...) |
| `{"id", "op": "snap", "args"}` | what `rex do rex_effort/snap.lua --args ARGS` returns: a session's view and every terminal's status, process, screen, ports (`only`: one block); or `{sid, here}` for `{"name"}` |
| `{"id", "op": "screen", "block", "bytes"}` | the last `bytes` (default 65536) of the block's screen and scrollback, trimmed and unwrapped |
| `{"id", "op": "board", "effort"}` | `board --json` (EffortHome) from the model; a plain session's is collected |
| `{"id", "op": "portfolio"}` | `portfolio --json` from the model |
| `{"id", "op": "handoff", "effort"}` / `{"id", "op": "archived", "effort"}` | `handoff --json`, `archived --json` |
| `{"id", "op": "poll", "effort"?}` | ask GitHub now, for one effort or all |

A failed request answers `{"id", "error": TEXT}`; one failure never stops serve. Pushed without a request:
`{"link": "up" | "down"}` (down: requests fail at once until the link is back, which serve retries every 0.5 s; back,
the model resyncs), `{"event": {"event": NAME, "session": ID, "block": ID}}` for each real Rex event, and
`{"patch": P}` when the model changed: `{effort, block, fields}` (a block's changed fields), `{effort, prs}` (the PR
list), `{effort, fields}` (the rest of the EffortHome; a new `at` alone is not sent), `{effort, home}` (blocks came or
went: the whole EffortHome) and `{summary}` (an EffortSummary). The service drops slow clients once their write buffer exceeds 16 MiB. Reconnecting resyncs the model.

The service requests session snapshots over the link and passes them to the same `collect()` the CLI runs. A `rex do` script can't read its stdin while it listens for events, so the link
reads requests from a FIFO through `rex.exec.start({"cat", FIFO})`; when serve goes, the FIFO closes, `cat` ends and
the link stops itself. State writes stay under `state.json.lock` from every process (CLI, Board, serve), and a write
that changes nothing is not made, so serve's file watch wakes only for real changes.

Whenever rex-effort closes a block (`retire`, `sweep`, `close`), and when `sweep` forgets a burst whose block is gone,
it keeps the block in the effort's state (`archived`, by block id): name, role, profile, task, cwd, transcript path,
the scrollback it saved under `archive/`, report and PRs, and when. Transcripts are never deleted, so a closed block's
chat stays readable. `close` also marks the effort closed: doctor then takes its missing session as meant, and the
config stays, so the app lists the effort as closed with its archive.

The Project dashboard (`/projects/<projectKey>`, using the raw backend project key) opens without creating a lead.
The project sidebar lists Team lead first, Dashboard second, then the Efforts and Bursts folds. The eye beside Efforts (Show active efforts only / Show all efforts, with `aria-pressed`) keeps only the efforts that are working, need you, have problems or have an unread report, each opened so its bursts show; the Bursts fold stays. Dashboard opens without creating a lead and only its route selects that row. Team lead selects only its conversation. Shared main uses the sidebar Team lead and Dashboard leaves instead of a project header toggle; named efforts keep Dashboard | Orchestrator. The picker also offers a separate Dashboard link before a lead exists. Chooser synchronization never starts a lead; explicit item presses, including keyboard commits, do.
It shows project-wide asks and merge decisions separately from unread completion reports, plus named effort links.
Project setup edits the project name, context folders with optional repository and Linear prefixes, Linear project mappings,
and shared burst profiles/default through `projectConfig` / `projectConfigUpdate`. The profile model picker and Reset
operate at project scope; Settings → Agents → Every effort retains global defaults. Folder prefixes provide context,
not exclusive ticket ownership. Adding a folder or renaming the project keeps its route identity.

The Project dashboard's Needs you lists every effort of the project, the Team Lead included, that has an open ask, a
merge decision or a problem (a lost connection, a failed collect, a session that is gone), with its first problem; its
**Problems** count says how many have one. It says "Nothing needs you" only when no effort has either.

The Effort dashboard keeps one effort's current work, asks, unread reports, bursts, linked tickets and PRs. It links back
to its Project dashboard for shared setup; effort settings retain execution controls.

Every view reads one status per block (`apps/desktop/src/shared/blockStatus.ts`): the sidebar, the dashboard's Blocks table
and At a glance counts, the checkout map, the right panel's Bursts tab and the handoff. **Needs you** means an open ask
or merge decision for it is in the inbox; Rex's blocked state alone is not (the engine makes it an ask unless that
question was answered). Then **Working**, **Accepted** (the orchestrator accepted it and nothing new has happened since),
**Unfinished** (finish checks unmet), **Done** (Rex's state or a DONE report), **Exited** and idle. **Done** counts Done
and Accepted bursts; **Live bursts** counts the rest that have not exited, a burst whose PR waits for your merge
included, and the portfolio's `live_bursts` counts the same. A block row shows its open PR only (a merged
one is under Work), and a **Changes** link points only at a block the Blocks table lists. Archive effort is an explicit action
in More actions, with the existing preview and confirmation. No completion automatically archives an effort.

The effort dashboard ends with its Handoff: the notes (newest first, add one inline) and the handoff as markdown, with
its time and a copy button. It is written when the page opens, on Regenerate and after a note, not on every Rex event (it
runs a collect); an archived effort shows its last handoff and notes, read only. The sidebar's + beside the search starts
a new effort (`new`): a name, a working directory (suggestions: where the live efforts' orchestrators, shells and services
work) and the orchestrator's harness and model, from the same list as the model picker (its marks and favourites; only
harnesses that are installed and ready, from the global settings), with an Effort where the harness has levels; nothing
picked is Claude Code on its default model. The new effort's dashboard opens.

The app runs every command without `$REX_BLOCK`, so a burst it starts records the parent it passes (`--parent`), none
by default.

The app's main process also serves its bridge over HTTP on 127.0.0.1 (`REX_EFFORT_HTTP_PORT`, default 5199), and
`rex-effort serve --http` serves the same bridge with no app (`apps/desktop/src/main/headless.ts`; both share
`bridgeServer.ts` and `handlers.ts`, which load no Electron). Only one of them holds the port: the app carries on over
IPC when it is taken, the command says so and exits. `rex-effort serve --http --install` writes a second launchd agent
(`com.rex-effort.bridge`, log in `bridge.log`) beside the engine's; `--http --uninstall` removes it.
`GET /bridge` lists the methods, `GET /bridge/info` adds the Effort version (`{"version", "methods"}`), `POST /bridge/NAME` takes the arguments as a JSON array, `GET /bridge/events` streams
changes (Server-Sent Events). Only a localhost or `*.ts.net` Host is answered (DNS rebinding), a browser's Origin
must be the app's own page (`http://localhost`, `http://127.0.0.1` or `https://*.ts.net`), and a POST must be
`application/json`, which another site's page cannot send without a CORS preflight that fails (CSRF). No other auth. The dev server
proxies `/bridge` to it, so a browser on another device (through `tailscale serve`) shows real data, and writes work.
A browser with no bridge shows fixtures, badged "Sample data". Over HTTP the bridge leaves out what needs the
desktop: Keychain writes for the Linear key and setup commands in Terminal.

The same server also serves the built renderer (`apps/desktop/out/renderer`, from `pnpm build`; its own page's Origin
`http://localhost:5199` passes too): any GET outside `/bridge` is a file from it, or `index.html` for an app route like
`/local/<Effort>/<block>`; `..` and dotfiles are refused, hashed `assets/` are cached for a year, `index.html` is
revalidated. Responses over 1 KB are compressed (brotli, else gzip, when the browser accepts it); the event stream is
not. For another device, prefer it to the dev server (about 16 requests and 420 KB on first load, not 290 and 18.5 MB):
run `pnpm live` in `apps/desktop` instead of `pnpm dev`: the built app, rebuilt on every change and pull (about 1.5 s; reload
the page) and restarted when main-process code changed (`pnpm build:watch` only rebuilds, beside an app you run
yourself), then point
`tailscale serve` at the bridge port instead of the dev port, for example `tailscale serve --bg --https=8445
http://127.0.0.1:5199`. The dev server and its `/bridge` proxy stay for development (live reload).

Added to the Home Screen (iPhone: Share → Add to Home Screen; Android: Install), that URL opens as its own app: the
page links `manifest.webmanifest` (scope and start `/`, standalone) and the Effort icons (`apps/web/public`).
A chat link to the app's own origin (a block, `?file=` included) opens in place; GitHub and other sites still open in
the browser. No service worker: offline, it shows nothing.

Files attached in a block's chat (attach button, paste, drop) are saved by the bridge's `upload` under
`~/.local/state/rex-effort/<effort>/uploads/<block-short>/<time>-<name>` (name sanitized, 25 MB each, never
overwritten; a POST body over the limit gets 413), and the message carries their absolute paths, one per line, after
the text: agents read them by path, and Claude Code attaches an image whose path is in the message. The chat shows
those lines as thumbnails (`file`, which serves only images under an `uploads` dir) and file cards.

**Dictation.** A mic button in the composer (and in the burst task box and the prompt editor) turns speech into text
with Whisper `small.en` on this Mac, through `transcribe-cpp` (pinned) in the app's main process. Tap to start and stop,
or hold to talk; while recording, Enter stops (it does not send) and Esc discards. The page records 16 kHz mono PCM,
cuts it at pauses (0.6 s of quiet after 2 s of speech, or at 28 s) and sends each segment to the bridge's `dictate`, so
text lands at the caret about half a second after each pause; recording stops by itself after 10 s of quiet or 5
minutes. The model is biased by a glossary the main process builds from the effort: its name, block names, branches
and repos, the `dictation_vocabulary` setting, and the files the block changed (never sent by the page). `dictate`
takes only base64 of 0.3 to 30 s of 16-bit PCM (checked before and after decoding), runs one transcription at a time
with at most 3 waiting (more: "this Mac is busy"), answers silence with nothing, and writes nothing to disk. Nothing
of the library is loaded until the first dictation (about 135 MB then), and the model is freed after 10 minutes idle.
The model file (257 MB) is downloaded once, when the button is first pressed ("Download speech model"), from a pinned
Hugging Face revision, checked against its SHA-256, to `~/.local/state/rex-effort/models/whisper-small.en-Q8_0.gguf`;
delete that file to free the space (the button then offers the download again). The button shows only where
recording can work (a secure context, so `https://*.ts.net` or localhost, with `getUserMedia`, and a bridge with
`dictate`), and says when the microphone is denied or missing, the download failed, or the Mac is busy. The Electron
window grants the microphone to its own page only, and no camera or screen capture. The operating system's own
dictation still works in every box.

A file an agent names in its chat (an absolute, `~/` or cwd-relative path, in text, `inline code` or a markdown link)
is a link when it is there: the bridge's `findFiles` checks a chat's paths in one batch. A click opens it in the right
panel's File tab (a sheet on a phone; `?file=PATH` in the block's URL): markdown rendered, with a rendered / source
toggle, its relative links and images read the same way. HTML files open in an isolated preview with a source toggle. HTML fences in chat have a Preview HTML button. Inline scripts, CSS, embedded images and local downloads work. External resources and access to the Effort bridge are restricted. Truncated HTML and other text files open as highlighted source. The report in a
DONE inbox item (right panel or dashboard) and an archived block's report (its read-only chat, Settings → Archived) open
there too. The bridge's `readFile` serves only real paths (symlinks resolved) inside the block's cwd or its git
checkout (never the home folder itself), the effort's state dir and the configured prompts directory (`$REX_EFFORT_HOME/prompts`, default `~/.rex-effort/prompts`); text up to 1 MiB (cut
there, `truncated`), images as data URLs; never `.env*`, `*.pem`, `*.key`, `id_*` keys, `credentials*`, `.netrc` or
anything under `.ssh`, `.aws`, `.gnupg` or `.git` (`apps/desktop/src/main/files.ts`).

What the chat reads of a block's agent depends on its harness `kind` (the board's `harness`): one module per kind in
`apps/desktop/src/main/harness/` (`claude.ts`, `codex.ts`, `opencode.ts`, looked up in `index.ts`) says how that kind's
transcript is read into chat rows, its slash commands and its models; a function a kind does not have yet is `null`
and the block is treated as a shell there. Which kind wrote a transcript comes from its session record in effort
state (`kind`; a record without one is Claude Code's SessionStart hook's). Claude Code and Codex have a chat; opencode
has none yet.

A Codex chat is its thread's items as Codex records each one when it completes (`apps/desktop/src/main/harness/rollout.ts`):
your messages, its messages, reasoning summaries (when Codex keeps one), commands with their output and exit code, file
changes (a row per file, with its diff), MCP calls, web searches, image views (the image itself, from the rollout),
subagents started and ended, compactions, errors and interrupted turns; an exec script that ran nothing of these
(interrupted, or JavaScript only) is a row of its own. The rollout's tool-call lines repeat these for the model and are
skipped; a line or item it does not know shows raw. Not shown yet: a command while it runs (Codex writes it when it
ends), plan updates, approvals. The slash commands that open terminal controls are per kind too
(`TERMINAL_COMMANDS` in `apps/desktop/src/shared/effort.ts`; Codex and opencode use Claude Code's list for now).

Typing `/` at the start of a block's chat opens its harness's slash commands (arrows or tap to pick, Enter or Tab
inserts, Enter again sends; `send` types it into the block). The bridge's `commands` reads the block's foreground
process (`rex block call process`) for the folder, and for the harness when the board names none (a burst's harness
`kind`, else Rex's status, comes first). Claude Code: the built-ins that work typed in
(`apps/desktop/src/main/harnessCommands.ts`), then the skills and commands it loads: `~/.claude/{skills,commands}`,
`.claude/{skills,commands}` in the block's folder and its parents, and the enabled plugins (`installed_plugins.json`
and `enabledPlugins`, synced plugins, and any `--plugin-dir` on its command line) as `plugin:name`, each with its
SKILL.md `description`; `user-invocable: false` is left out. Codex: its 0.174.0 built-ins, then its skills as `$name`
(typed `$` opens the menu on them alone): `.agents/skills` and `.codex/skills` in the block's folder and its parents,
`~/.agents/skills`, `~/.codex/skills` and its bundled `.system` skills (`~/.codex/prompts` is gone from Codex and not
read). A shell gets none. A message you send shows in the chat the moment you press Enter, marked Sending,
then Queued until the transcript records it (mid-turn, when Claude Code takes it from its queue), and the block's row
reads Working at once; a send that fails stays with its error and Retry. Text typed into a block (a send from the app, and the engine's nudges, notices and
answers) gets its Enter at once, except in Codex: there Enter waits 300 ms, since Codex reads an Enter that follows input within
about 120 ms as a newline. A Codex block whose TUI is a client of Codex's app-server daemon (a burst started on its own
thread, above) is not typed into: a send is a `turn/start` on its recorded thread over the daemon's socket
(`apps/desktop/src/main/harness/appserver.ts`, `codexLive.ts`), which starts a turn, or joins the running one (a steer); the
TUI shows it as if typed. A slash command is still typed (it is the TUI's). The bridge's `models` says which way a block
goes (`channel`: `send` `"server"` or `"typed"`, `steer`, `approvals`, `live`; the UI reads these, never the kind), and the composer's placeholder says "to
its thread, not typed" when it is the server. The daemon not there, the thread not loaded in it (a block started the old
way, its TUI gone) or a request refused: typed, as before. A send that got no answer in time fails with an error
instead, so it is never typed a second time. Only a thread recorded for a block of one of your efforts is ever asked.
Such a block also gets, above the composer, its approval questions as cards (a command to run, or a file change, from a
burst in an approval mode: a harness whose `thread` has `approvalPolicy: untrusted` or `on-request`; the starter's
bypass bursts never ask) with Yes / Yes, don't ask again / No, answered over the daemon (bridge `approve`); the same
question stays in its terminal, and an answer in either place closes both. And the message it is writing, as it
streams (`item/agentMessage/delta`); the settled row still comes from the rollout, and the streamed text goes when it
lands. Both are the bridge's `live` (`BlockLive`): what the daemon says now, not history; the app subscribes to a
block's thread (`thread/resume` without turns) only when the daemon already holds it, and the daemon replays a question
asked before then. A question for any thread the app did not subscribe to is never read or answered. A chat opens on its last 100 messages (the
bridge's `transcriptSlice`); scrolling up, or Earlier messages, loads the page before, and each change sends only the
messages appended or changed since. A picker or prompt the harness shows in its terminal (`/model`, a permission question) is not in
the transcript: the native local conversation's **Terminal** view gives keyboard access to the existing Rex block. Browser and remote views offer screen capture and navigation keys (arrows, Enter, Esc, Tab and 1–5 through `rex send-key`).

The effort's recorded actions (Action log above) show as cards. In the chat of the block that ran one (`by`), its card
attaches to the tool call whose run holds the action's time (from the call to its result; a call still running holds
everything after it; of parallel calls, a command before a Read), with the call itself (command and output, one click to open) under it, whatever the command
printed. An action with no such call, and in the orchestrator's chat one no block ran (the app, the Board, a plain
shell), is a card of its own at its time. One action, one card; a closed block's chat keeps its cards while the action
is among the effort's last 200. Cards: Burst started (the harness mark, name, profile, branch, and the block's
state, PR and CI as the board has them now; a click opens its chat, a closed one's from the archive; brief and report
as file links), Sent (to whom, the text clamped, a click expands it), Swept (retired / removed / kept with the reason /
forgotten), Retired, Effort archived, Note added, New effort, Done and Needs you (a block's signal: the block, its
report as a file link or its question). A signal is a card on the `rex-effort done` / `ask` call in the block's own
chat, and a card at its time in the orchestrator's; the line the engine typed there for it (exactly
`texts.notice_done` / `notice_ask` filled, `board --json`'s `notices`) is not shown again, so one signal is one card.
Any other message shows as before.

A tool result that carries an image (a Read of a .png / .jpg / .gif / .webp, an MCP screenshot) shows the file name and
size with an image mark; opened, the image itself, fit to the column, and a click shows it full size. Only a
reference comes with the transcript (`ToolImage`: tool_use id, index, media type, size): the bridge's `toolImage(block,
tool, index)` reads that one image out of the block's transcript (a closed block's too, and after the file is gone),
for a valid block id and tool id, image media types only, up to 10 MB, as a data URL.

A chat block running Claude Code or Codex has a model picker at the composer's bottom right: a chip with the current
model and effort ("Opus 5.5 · High", a bolt in fast mode) beside the harness's mark, that opens a searchable model
list (⌘1-⌘9 pick a row; each row has its harness's mark and a star), an Effort column and a Standard / Fast toggle; on a
phone it is a bottom sheet. A star makes a model a favourite (it does not pick it): once there is one, the favourites of
every harness, and the current model, are the list, and the rest folds under "All models" (closed, grouped by harness);
a search lists every match. Favourites are the global `model_favorites` setting (burst.json), so the Mac and the phone
show the same; the bridge's `favorites` reads them and `favorite(kind, model, on)` toggles one (a plain kind and model
id only). A bare `/model` or `/effort` typed in the
composer opens it instead of being sent; `/model opus` is sent as typed. A pick sends one command line through `send`:
Claude Code `/model <id>`, `/effort <level>`, `/fast on|off` (each applies without Claude Code's own picker, and Claude
Code also saves it as the default for new sessions); Codex `/model <model>`, and an effort as `/model <current model>
--reasoning=<level>` (the bridge's `effortLine`; Codex has no fast from the line). A Codex `/model` line in a TUI that is
the daemon's client changes its thread's model for the next turn, whoever sends it; there is no request that changes it
outside a turn, so a pick stays typed. The bridge's `models` answers the block's list and current choice: Claude Code's
aliases and older models (`apps/desktop/src/main/harnessModels.ts`), Codex's from the daemon's `model/list` with the
thread's model and effort now (`thread/read`) when it is the daemon's client, else from `~/.codex/models_cache.json`
and the rollout, plus the model on the block's command
line (its profile's) when the list lacks it. The current model and effort come from the transcript (Claude Code: an
assistant turn's model, what `/model`, `/effort` and `/fast` printed; Codex: the rollout's last `turn_context`), else the block's `--model` / `--effort`, else the harness's saved
defaults (`~/.claude/settings.json`, `~/.codex/config.toml`). The chip shows a pick at once and settles on what the
transcript records.

The sidebar's project selector above Search uses real project identity, qualified by host. It shows one project
without a project folder level; matching project names do not merge unrelated checkouts. Duplicate names show
their host and checkout in the chooser. Other sessions and Archived remain accessible there. Each project has a
**Team lead** row: it opens the dedicated lead or starts one through the normal launch path. It is one agent leaf,
with a Bot icon, no chevron and no children. An existing ordinary effort is never promoted to lead. The selected
project shows Team lead, **Dashboard**, **Efforts**, then **Bursts** at the first depth. The two groups fold independently even
when empty. Project Bursts holds only that lead's direct bursts and their nested bursts; named efforts keep their
own orchestrator and bursts. The lead's Dashboard keeps services and other lead blocks reachable. Tiny muted
parallelograms identify real efforts, lightning identifies bursts independently of harness, and plain sessions use a
terminal mark. Group labels have no glyph.
True bursts retain the left lightning mark and show their registered effective harness as muted trailing metadata
before status. It replaces secondary profile text when known; row tooltips/accessibility labels and the existing chat
model picker expose full names. Unknown harnesses use the existing named generic mark; absent harnesses omit it.
Named efforts sit in the Efforts section, even when their title matches the project name. Click an effort title
to open its orchestrator and fold the previously selected named effort; its separate chevron expands or folds its
blocks without navigating or folding siblings. A newly created lead opens its orchestrator conversation directly.
Selecting a project opens its team lead. Ordering stays stable as activity changes, and following an effort link,
reloading or using Back selects its project. Sidebar shortcuts, row actions and the mobile
drawer work the same way. A failed lead launch leaves existing work in place and shows an error.

Sidebar actions (a ⋯ button on hover, right-click, or a long press on touch): an effort row has Open in Rex, Sweep
finished work, Make this an effort (a plain session) and Archive effort (a dry run first, uncommitted work named file by
file; the bridge's `closeEffort` runs `archive`; it works on an effort whose session is already gone too). Archived
efforts move to an Archived section at the bottom of the sidebar; expanded, an archived effort or one whose session is
gone lists its orchestrator and block chats, read only. A block row has Open in Rex, Mark read / unread, Copy block id, and
Retire (agents, recorders) or Stop (services, shells), which runs `retire BLOCK` through `closeBlock`; never on the
orchestrator. Cmd-click and shift-click select rows (Select in the Bursts menu does it on touch) for Retire and Mark
read in bulk; the Bursts menu also has Retire finished (done, no open PR) and Mark all read. The right panel's
Bursts tab shows the open burst's Config (its profile's harness command, model, finish mode, skills and prompt, its
folder, branch, brief and report; the brief and report open in the File tab) and lists the running bursts, then a Completed fold: finished ones and closed ones, a closed one opening
read-only (its transcript or saved screen and its PRs; `archived`, after which `transcript` and `capture` serve the
saved chat and screen). Settings → Archived lists every effort's closed blocks. A burst whose block was closed outside
rex-effort is listed at once. The sidebar's Bursts section folds what its Show preset leaves out under Completed
(Active) or Other (Needs you).

The right panel opens on its Session tab: the open block's current harness session, read only from that harness's own
records (the bridge's `session`, from the transcript the block's record names, read incrementally beside the chat).
It shows the model, the context in use (with the window when the harness gives it: Codex always, Claude Code once
`/context` has printed it) and the compactions; the tokens the session spent (Claude Code: input, cache read, cache
write, output; Codex: input with cached, output with reasoning); the account's limits, labelled as the whole account's
and shared with every session of that harness, with when and which session reported them (Codex: its newest
same-account rollout; a window whose reset has passed shows as reset, not stale; Claude Code writes its limits to no file,
so the tab says "Not recorded" and shows a rate-limit message until a turn runs again); and the subagents the session
started (Claude Code's `subagents/*.meta.json`, running until `finished`; Codex's `SubAgentActivity` items), running
first, finished ones folded. A value the harness did not record shows as not recorded, never 0. The tab the human picks
becomes that effort's default (a block's Changes does not); a closed block still opens on Changes.

In the project dashboard, **Recorded Jujutsu changes** enables reading recorded patches for local workspaces
owned by that project. The project setting `jj_enabled` defaults to false. Use
`project-config --update '{"jj_enabled":"true"}'` to enable it from the CLI. In Changes, select **Recorded @**
to compare the workspace’s recorded commit with its parents. Colocated workspaces open on **Live files**. Reads use
`jj --at-op=@ --ignore-working-copy`, so edits appear after jj snapshots them. With multiple operation heads,
Changes reports the ambiguity and leaves the heads intact. Secondary workspaces show their own change
and share their primary project by default. Workspaces with separately saved project settings keep their owners.
Use `burst --dir` to select an existing jj workspace.

In a Git checkout, including a colocated jj workspace, the right panel's Changes tab lists what the block changed, with +/-
counts and the number of files on the tab: its branch against the merge-base with the default branch's remote
(`origin/HEAD`, else `origin/main` or `master`), plus uncommitted and untracked files. A file's row opens its diff in
place in t3code's diff viewer (Pierre), unified or split, with a wrap toggle; one button expands or collapses every
file; the filter takes files to include and to exclude as VS Code's search does (comma-separated; plain text found
anywhere in the path, or globs: `*.ts`, `src/**`, `*.{md,py}`; exclude wins; kept across blocks and reloads). It
refreshes on the block's change events. In an open patch, Tab enters each diff column. Use the arrows to read adjacent lines or Page Up and Page Down to move between hunks. Refresh keeps keyboard focus on the line being read. Switching sources preserves the matching statement as the next keyboard entry. The bridge's `diff`
takes an effort and a block id, plus an optional recorded-source flag and runs read-only git (`GIT_OPTIONAL_LOCKS=0`) in the block's folder as collected;
a file's patch is cut at 3000 lines and the whole diff at 3 MiB, the counts stay complete. A closed burst whose
worktree is gone shows its PR's diff (`gh pr diff`, cached). A PR row and a MERGE item have a Changes action that opens
the owning block's chat on that tab (`?panel=changes`); a closed block's chat now has the right panel too.

Notifications (Settings → Notifications, this device): when an inbox item appears that was not there before, the app
shows a system notification: ASK (the block's name, the question), DONE (its name, the done line), MERGE (the PR's
number, its title). A click brings the window up and opens the block's chat, or the effort's dashboard for MERGE.
Never for items already there when the app starts (nor for an effort's first loaded inbox), once per item (id and
text, so a block asking a new question notifies again; for MERGE also the PR's head commit, so a ready PR that comes
back ready after a push notifies again, while the same head after a failed collect does not), and not for the chat (or, for MERGE, the dashboard) on screen
in the focused window. Each kind can be turned off, and Send a test shows one. The input is the portfolio the sidebar
already holds (`inbox` per effort, kept current by serve's `{summary}` patches): no polling of its own, so an item
shows as soon as serve sees it. The dock badge
(desktop) and the tab title (`(3) …`) count Needs you across efforts. The desktop app shows native notifications from
its main process, which say why when macOS refuses (Send a test prints it: allow the app, Electron in development, in
System Settings → Notifications); a browser uses the Web Notifications API, asking for permission only from the
Settings switch, never on load. iOS Safari notifies only from a web app added to the Home Screen (Share → Add to Home
Screen) and opened from there; there is no push, so only while the app is open.

For agents (the orchestrator):

    rex-effort burst "the task" [-p PROFILE] [--repo PATH | --dir PATH]         # who x where x what; block BURST-n
    rex-effort burst --name DEMO-123 -p backend --repo PATH --brief FILE          # named after its ticket
    rex-effort burst DEMO-123 --repo PATH --base origin/main                      # a ticket id alone: its text is the brief
    rex-effort burst "the task" --parent BLOCK                                   # who started it; default the caller's $REX_BLOCK
    rex-effort settings        # every setting, where its value comes from, and what is broken
    rex-effort profiles        # profiles, harnesses and finish modes as this effort resolves them
    rex-effort prompt ui.md [--set TEXT | --unset]   # a prompt's text; --set writes your copy in ~/.rex-effort/prompts,
                                                    # --unset removes it so the built-in one is read again;
                                                    # only a bare file name or a path a profile's prompt names
    rex-effort blocks | capture BLOCK [-n N] | send BLOCK TEXT [--queue [--timeout S] | --force]
    rex-effort wait BLOCK [--until idle|done|ask] [--timeout S]   # block until then; exit 124 on timeout
    rex-effort key BLOCK enter|esc|up|down|tab|y|n|1|ctrl+c…     # press keys in a block, e.g. to answer a dialog
    rex-effort burst --replace BLOCK ["what to do next"]          # retire BLOCK, start its successor in its checkout
    rex-effort tickets [PARENT] [--json]   # the effort's tickets, or PARENT's subtickets: status, PRs, the burst on each
    rex-effort checkouts [--json]   # every checkout of the effort's repositories and who works in each
    rex-effort fork NAME [--from CHECKOUT | --base REF]   # a new worktree + branch from a known commit (Checkouts)
    rex-effort burst "the task" --fork[=FROM]   # fork a checkout and start the burst there
    rex-effort checkpoint "what this state is"  # commit your checkout as a safe point to fork from
    rex-effort merge-back NAME [--resolve fork|parent]   # merge a fork into its parent's branch locally, never a PR
    rex-effort catch-up [CHECKOUT] | abandon NAME [--force]
    rex-effort burst "the task" --in CHECKOUT [--as helper | --owns AREA…]   # join an existing checkout (a path or a block's name)
    rex-effort writer CHECKOUT BLOCK [--owns AREA]…   # BLOCK writes there (in AREA); writers it overlaps become helpers
    rex-effort changed [BLOCK] [--json]   # the paths a block changed (default: the calling block)
    rex-effort hold [BLOCK] ITEM… [--wait] | release [BLOCK] [ITEM…] | holds   # BLOCK defaults to $REX_BLOCK
    rex-effort port [--for BLOCK] [--json]   # lease a free port to a block (held as port:N until it is retired)
    rex-effort service start NAME [--dir DIR] -- CMD   # a service block running CMD with a leased port in $PORT
    rex-effort handoff         # every block, open PRs, notes → also <state>/handoff.md; run it first after a compaction
    rex-effort note "text"     # dated note in the handoff; note --clear N removes one

`burst` makes an agent block from three independent choices:

- **Who, a profile** (`-p`, default the config's `default`): a harness (`agent`), `model`, `effort`, a `prompt`,
  `skills`, `tools`, and a finish mode (`until`). `--agent`, `--model`, `--effort-level`, `--until` and `--shared`
  override it for one run; `--skill` (repeatable) adds a skill to the profile's and `--without-skill NAME` (repeatable)
  leaves one out, for this run only: neither edits the profile. `--agent` takes a harness name or a raw command.
  `--check` starts nothing and prints, as JSON, the harness, model and skills the burst would run with, judged for
  that harness, plus the other skills it could add, and its `layout` under the [Checkout policy](#checkout-policy) (the Mac app's burst dialog shows this).
- **Where, a place**: `--repo PATH` makes the worktree `<worktrees>/<repo>-<name>` (`worktrees` in `burst.json`) on a new branch
  (`--branch`, `--base`, default the latest remote default branch, fetched first; `HEAD` under the manual policy); `--dir PATH` starts in any existing directory as it is. With neither, the current
  directory is used the way the profile's `place` says (`worktree` or `dir`), or the profile's own `dir`. `--in CHECKOUT`
  starts in an existing checkout too, named by its path or by a block working there. In a checkout another block
  already works in, the new block is a writer only with `--owns AREA` that no writer there has (Shared checkouts);
  otherwise the burst is refused unless it joins as a helper (`--as helper`, `--shared`, or a profile with `shared`).
- **What, a task**: the prompt and/or `--brief FILE` (`--brief -` reads it from stdin, and with no prompt refuses an empty one), or a ticket id alone (the brief is then the ticket's markdown brief
  in `tickets_dir`, else its Linear title and description with its images saved beside it; the block takes the ticket's name), copied to `<state>/briefs/NAME.md` with a conventions footer
  (NEEDS YOU, the finish mode's paragraph, report path `<state>/reports/NAME.md`, the shared-checkout rule, what
  other blocks hold).

`--replace BLOCK` replaces a block that stopped, looped or ran out of context. A block cannot replace itself (the command runs in it): another block, usually the orchestrator, runs it. Once the profile, its skills, the new
block's name and `--parent` check out, it retires BLOCK (its screen archived, as `retire BLOCK`), so it stops being its checkout's writer, then starts a
block of the same name and profile in the same checkout (no new worktree; `--repo` / `--dir` are refused), its writer if
BLOCK was, a helper if BLOCK was one, holding what BLOCK held unless `--holds` is given (`--holds ""` for none). When two replaces of one block run at
once, the second finds BLOCK already gone and is refused before it closes or starts anything. If the new block then
fails to start, BLOCK stays retired: the error names the `rex-effort reopen BLOCK-ID` that brings it back (the id, since
a successor keeps the name). Its brief is `texts.replace_brief` filled with BLOCK's brief (without its footer), the path
of its report so far, its branch, PRs and what was left; a `--brief FILE` and a prompt are added after it. With `--check` it changes nothing and
names BLOCK's checkout. It writes to the same report; its state records `replaces` (the old block id) and keeps the
checkout's `base`, `base_commit` and `parent_checkout`.

A profile with `readonly: true` (the starter `researcher`) may not change its checkout: `rex-effort done` is refused
with `texts.readonly_changed` while the checkout holds changes the block made. Alone in its checkout (no block of any
Rex session works there), that is every path changed since it started (each untracked file counts by itself, also in a folder that was already
untracked; an untracked Git repository nested in the checkout is one entry to Git, so a change inside one that was
already there is not seen); sharing the checkout, only the files its own
transcript edited (Claude's Edit / Write, Codex's patches) that are still changed. A path already changed when it started
and a commit are never charged: they may be the human's or another block's. Its state records the checkout's changed
paths when it started (`readonly`). Only `rex-effort done` is checked: a `DONE:` line read off the screen (Signals) is not.

The block lands in this effort's session, or in the standing `Burst` session (made with a Board on first use) when
the current session is not an effort. It is detached into its folder and recorded in state; `--holds db:x,…`
declares what it holds. Its `parent` is recorded too: the block that ran `burst` (`$REX_BLOCK`), or `--parent BLOCK`;
none when that is the orchestrator or a block outside the effort. The first message is plain text, the same for every harness: the profile's prompt, its
skills, the block, session, checkout and report path, then `Read <brief> and carry it out.` Without a prompt or
skills it is just the last sentence.

The block's state records what it runs with: `agent`, `kind`, `model` and `model_source` (`override` from
`--model`, `profile`, or `default`: the harness's own), and `skills`, each with its name, how it was named (`spec`),
its real path, the folder it was found in (`source`, `scope`) and its `delivery`. A switch keeps that skill set.

### Ports, services and holds

What a checkout runs is held, so two blocks never fight over it:

- **Holds are exclusive.** `hold [BLOCK] ITEM…` claims items (`db:x`, a file, `port:N`) for a block, all or none: it
  is refused, naming the holder, while another live block holds one of them (for `port:N`, also while another block
  listens on N); `--wait` waits until they are free instead. BLOCK is the first word when it names a block exactly
  (name, Rex block id or its last 6+ characters) and items follow, or `--for BLOCK`; otherwise the caller's own block
  (`$REX_BLOCK`) holds every word, so an agent runs `rex-effort hold db:x` for itself. A first word that is only part
  of one block's name is refused rather than held (`release` alike): name that block exactly, or use `--for`. `burst --holds` is refused the
  same way, also when another block claims one of them while the burst starts. A block that is gone holds nothing,
  `retire` (and `archive`) drops a closed block's holds, and `sweep --yes` frees the holds of any other block that is
  gone (an ad hoc holder that closed, or a `service start` killed before its block existed).
- **`port [--for BLOCK]`** leases a free TCP port in `port_range` (default 4100–4999) to a block, the caller's by
  default: one no block listens on or holds, no other effort on this machine has leased, and nothing on this machine
  is listening on (on 127.0.0.1, ::1, 0.0.0.0 or ::). It is recorded as the block's hold `port:N` and released when the block is retired. Each call
  leases another one. Leases are made one at a time on the machine (`ports.lock` in the state directory), so two
  efforts that ask at the same moment get different ports.
- **`service start NAME -- CMD`** starts a service block named NAME in the caller's checkout (the current directory,
  or `--dir`), detached into its folder (`role_folders.service`), running CMD under `sh` with a leased port in
  `PORT` and `REX_EFFORT_PORT`. CMD is one shell line: its words are joined with spaces, so the quoting between them is
  lost. Put the whole line in one pair of single quotes when a word has spaces, shell operators or `$PORT`
  (`service start api -- 'cd api && npm start --port $PORT'`). A name a block already has is refused, also when two
  starts ask at the same moment. The port is the
  service block's hold, its state records the command, port and parent (the caller), and `retire NAME` stops it and
  frees the port.

### Checkout bootstrap

A new worktree has none of the repository's ignored files (`.env`) or installed dependencies. A project's
`bootstrap` setting (project settings live outside the repository: [Project settings](#project-settings-and-dedicated-leads))
brings it to where it runs: `burst --repo` copies the files matching `bootstrap.copy` (globs relative to the
checkout it was made from, never `..` or absolute; `node_modules`, `.git` and `.jj` are skipped; a file the new
checkout already has is kept, and a folder it already has gets the files it lacks) and then runs `bootstrap.setup` with `sh` in the new checkout (10 minutes at most).
`burst` returns only when setup has ended, so run it with a long timeout or in the background. A burst that is
interrupted meanwhile (Ctrl-C, SIGTERM, a closed terminal) ends the setup and removes the new worktree and branch;
one killed outright (SIGKILL) leaves them, and the same burst is then refused with `<path> exists` until
`git worktree remove --force <path>` and `git branch -D <branch>`.
`burst` prints what was copied and whether setup passed (`bootstrap: copied .env from …; setup `pnpm install` passed`), records it in the
block's state (`bootstrap`) and its `burst` action, and tells the agent in its brief (`texts.bootstrap_copied`,
`bootstrap_passed`, `bootstrap_failed` with the end of the setup's output). A failed setup does not stop the burst.
Setup runs outside the effort's burst lock, so other bursts start meanwhile; the burst then checks again that no
block took its name or its `--holds`.
Every path that makes a checkout uses the one function, `bootstrapCheckout` in `checkoutRuntime.ts`: `burst --repo`,
`fork` and `burst --fork` (copied from the fork's parent; `fork` prints the same line and records it on the fork), and a
new effort's own checkout (its orchestrator's first message says what was copied and whether setup passed). A burst
queued with `--after` and a pinned checkout start in a checkout that exists, so nothing is copied.

```sh
rex-effort -e EFFORT project-config --update '{"bootstrap.copy":"[\".env\",\"apps/*/.env\"]","bootstrap.setup":"pnpm install"}'
```

### Switch an agent harness

Use the model picker beside Send, or run:

    rex-effort switch BLOCK --agent codex --model MODEL_ID [--effort-level high]

The picker groups models by harness kind, with the running kind first. Picking another kind asks for confirmation.
The new agent gets a fresh context: an orchestrator reads the effort handoff, and a burst gets its brief, report,
branch and PRs. The chat keeps earlier recorded sessions and marks the switch. A working agent requires an explicit
`--interrupt` on the CLI. A switch to Codex requires its app-server daemon so the new thread is identified exactly.

A switch keeps the skills the block was launched with (its state record), even when the profile has changed since,
and the new harness must be able to use every one of them (see `skills` under Burst config). If it cannot, the switch
is refused before anything happens: the running agent is not interrupted, and its terminal, transcript, record and
generation stay as they were. The error names each skill, the harness and the choices: make the same folder
available where that harness looks (for Codex, `ln -s <skill> ~/.agents/skills/<name>`), leave it out of this switch
with `--without-skill NAME`, or switch to a harness that is handed skills (Claude). `switch --check` prints the same
judgement as JSON and changes nothing; the picker's confirmation shows it and offers the run-only leave-out. A block
started before rex-effort recorded skills gets its profile's current skills, and the switch says so; if a name there
means two different folders it refuses rather than guess.

New bursts, recorders and orchestrators run under `rex-effort supervise`. The harness owns the foreground terminal.
If it exits, press Enter to restart it or run `switch` from another terminal. A supervised switch keeps the Rex block
ID. The supervisor suspends the old process while the replacement starts and resumes it if startup fails.

The first switch of a legacy direct-command block starts a supervised successor, checks startup, transfers its
label, placement, holds and parent, records the predecessor, and closes the old block. Old full IDs still open the chat
and resolve in rex-effort commands. Raw Rex commands use the successor ID. `reopen` links its new block the same way,
so an agent's first block ID is its stable ID: the board's `agent` field (with `previous`, the block IDs before the
current one, and `conversation`, its Claude session or Codex thread ID). Earlier chat comes from the session
files recorded for those blocks. A harness for which the app has no reader can still run through the CLI.

### Burst config

`~/.rex-effort/burst.json` is global and holds only what you changed: it starts empty, and everything else comes
from the built-in starter, so a better built-in default is never hidden by a stale copy. An effort overrides any part of it under
its config's `burst` key (only the differences; the rest is read from global each run). The built-in starter stays
underneath the global file, so new built-in harnesses, keys and finish modes still arrive; a profile can't be deleted
that way, only overridden. Change one key from the orchestrator with `rex-effort config set burst.profiles.ui.model
opus` (`config unset KEY`, which also drops the objects it leaves empty; `--global` edits `burst.json` itself; there the
`burst.` prefix is optional), from the Board with `c`, or in the Mac app's Settings → Agents (harnesses and profiles, each
value marked with where it comes from, edited for every effort or this one). A harness there shows ready only when its
command is on PATH and its `--version` answers within 5 seconds (a quarantined binary or a stale shim sits on PATH and never
starts). Each harness there has a Kind dropdown
(Claude Code, Codex, opencode); changing it writes only `kind`. Add harness starts from a kind, which fills in the
built-in harness of that kind's command, flags and dialogs for you to edit, or from a copy of one you have.

In global Profiles or the Project dashboard’s Burst profiles, choose a harness and pick a model from its kind’s catalog.
Save applies the choice to future bursts at the selected scope. Harness default omits the model override at launch.
The editor saves a harness change and its model together with `config patch KEY OBJECT`, which updates just those fields.
Reset removes a field from the selected scope and restores its inherited value. A warning names any model the CLI would substitute.

While it starts, `burst` answers the harness's known startup dialogs (`dialogs`) and fails, removing a worktree it
made, if the agent exits within a few seconds; it prints the command to run by hand. Both Claude harnesses answer
Claude's folder-trust question ("Yes, I trust this folder"), so a `--dir` burst into a new folder starts working:
you chose that folder when you started it.

| key | meaning |
| --- | --- |
| `agents` | harness name → `cmd`, option fragments `model`, `effort`, `plugin`, `skills`, `tools`, each with its `{placeholder}` (any other key is your own flag, added when the profile sets that key, e.g. `"chrome": "--chrome"` with the profile's `"chrome": true`; a fragment set to `""` is off), `prompt`, how the first message is passed (Claude: `-- {prompt}`), `continue`, the flags that resume a recorded conversation instead (`reopen`; starter Claude: `--resume {conversation}`; Codex uses its `resume` line), `dialogs`, `{screen text: key}` answered once at start (starter: Claude's folder trust, claude-lean's external CLAUDE.md imports, Codex's "Trust this folder?", shown in a git folder Codex has not trusted), `models`, a regex of its kind's model names, and `default_model`: a profile model that is another kind's (it matches another harness's `models`, not this one's, as `sonnet` with `--agent codex`) is never passed; the harness runs its `default_model`, or the CLI's own default without one, and `burst` and Settings say so (a name no kind claims, a proxy's or a gateway's, is passed as it is). Starter: Claude's names on `claude` and `claude-lean`, `gpt-`, `o<n>` and `codex` on `codex`, no `default_model` (Codex's own config picks). And `kind`, which agent CLI it is: `claude`, `codex` or `opencode` (the block's sidebar mark, slash commands and model picker follow it; without one they are guessed from the running process). Starter: `claude` (your normal setup, bypass on), `claude-lean` (no user settings, plugins, hooks or MCP servers; only what the profile's skills and `tools` give it), `codex` (`--dangerously-bypass-approvals-and-sandbox`, `--model`, effort as `-c model_reasoning_effort=`; and `thread`, the `thread/start` settings a burst starts its thread with in Codex's app-server daemon, starter `approvalPolicy: never`, `sandbox: danger-full-access`, with `resume`, the line the block then runs, `codex resume {thread}`; without both, or with the daemon down, `cmd` and the flags as before; and `hooks`, the flags that give a block rex-effort's edit hooks from `hooks/<kind>.json`, `{hooks}` being those hooks as one TOML value, starter `-c hooks={hooks}`; `{hooks}` also carries Codex's `hooks.state` entries that trust exactly these hooks, so Codex runs them with no "Hooks need review" prompt and your own hooks keep the review they had: they go on a launch on `cmd`, and into the `thread/start` config for a thread in the daemon, never on the `resume` line, where a `-c` would take the TUI out of the daemon; tested with Codex CLI 0.175, `""` turns them off) and `opencode` (`--auto`, the first message as `--prompt`; its TUI takes no model or effort flag, so those come from opencode's own config; a profile that sets them anyway is a problem in `rex-effort settings` and Settings, and `burst` warns that they are ignored). Codex and opencode get the profile's skills listed in the first message |
| `finish` | finish mode → the brief's finish paragraph (`{report}`, `{done}` the printed fallback marker). The starter's tell the agent to run `rex-effort done`. Starter: `report`, `pr`, `green` (PR with passing checks), `standing` (no finish line). Add your own and name it in `until` |
| `checks` | finish mode → what the Board verifies before it believes the block finished: `report` (file written), `pr` (it owns a PR), `green` (the PR's checks pass; no checks counts as passing), `proof` (a proof comment whose commit has no changes since). A mode without checks is finished when the block says DONE |
| `check_commands` | your own checks: name → shell command, met when it exits 0 (within 20 seconds; the answer is kept for 30). When it fails, its last line of output is what the agent is told is left. It runs in the block's directory with `REX_EFFORT_BLOCK`, `REX_EFFORT_DIR`, `REX_EFFORT_REPORT` and `REX_EFFORT_PR` (the PR number, or empty). Name one in a finish mode's `checks`, or in an effort's `merge_ready` |
| `nudges` | check name → what the Board tells an idle burst whose check is unmet (`{report}`, `{done}`, `{name}`, `{n}` the PR number). A check without one gets "make the `<check>` check pass" |
| `conventions` | the file (a bare name is in `~/.rex-effort/prompts`) appended to every brief: who the agent is, how to ask, the finish paragraph, the PR rules. Placeholders `{name}`, `{session}`, `{ask}`, `{finish}`, `{pr}` (`texts.pr_conventions`; in a checkout with no GitHub origin the line holding `{pr}` is left out). `burst` adds the shared-checkout rule and other blocks' holds after it |
| `texts` | every sentence rex-effort itself writes to an agent: `nudge` (the wrapper, `{left}` and `{next}`), `next` (for a check without a nudge), `left` (what is left per check: `report`, `pr`, `green`, `proof`, `custom`, `unknown`), `finish_commands` (what `pr`, `checks`, `done`, `ask` and `proof post` say: `pr_body`, the refusals, `pr_opened` / `pr_updated`, `checks_waiting`, `done_left`, `left_summary`, `nothing_left`, `recorded`, `proof_posted`, and for a checkout with no GitHub origin `no_remote` and `pr_no_remote`; Finishing), `finish_no_remote` (the brief's finish line in a checkout with no GitHub origin, `{report}`), `pr_conventions` (the conventions' PR rules, `{name}`), the switch handoffs `switch_agent` (role, name, session, checkout, brief, report, branch, PRs) and `switch_orchestrator` (session, checkout, handoff, skills), the first message's `skills_loaded`, `skills_listed`, `where`, `read`, the brief's `shared` and `held` lines, `runtime` (how an agent gets a port, a service and a hold), the bootstrap lines `bootstrap_copied` (`{source}`, `{files}`), `bootstrap_passed` and `bootstrap_failed` (`{setup}`, `{code}`, `{tail}`), `follows` (a queued burst's brief: `{after}`, `{checkout}`, `{branch}`, `{report}`), `rejected` (what `rex-effort reject` types into the block: `{name}`, `{missing}`), `notice_done` / `notice_ask` (how the Board types a DONE / NEEDS YOU line into the orchestrator: `{name}`, `{what}`), `replace_brief` (the brief of a `burst --replace`: `{old}`, `{brief}`, `{report}`, `{branch}`, `{checkout}`, `{prs}`, `{left}`), `readonly_changed` (why `done` refuses a read-only block: `{name}`, `{profile}`, `{checkout}`, `{paths}`), the checkout commands' `fork_checkpoint_request`, `fork_helper_note`, `fork_brief`, `fork_left_out`, `merged_back`, `merge_back_resolve`, `merge_back_resolve_here`, `merge_back_commit`, `checkpoint_commit` and `abandon_commit` (Checkouts), the Checkout policy's `checkout_policy`, `checkout_policy_rules`, `checkout_main`, `checkout_cap`, `checkout_refused`, `checkout_reasons`, `checkout_layout` and `effort_checkout`, a new effort's `new_orchestrator_kickoff` (`{kickoff}`, `{source}`, `{session}`) and `kickoff_ack` (`{effort}`, `{session}`, `{text}`), the recorder's `record_via_orchestrator` (`{pr}`, `{repo}`, `{n}`, `{recorder}`, `{worktree}`, `{head}`) and `record_retake` (`{since}`, `{head}`), for shared checkouts the guard's `guard_helper_commit`, `guard_outside`, `guard_stash`, `guard_reset`, `guard_moved`, `guard_switch` and `edit_outside` (`{name}`, `{checkout}`, `{owns}`, `{others}`, `{paths}`, `{ref}`, `{was}`, `{now}`, `{path}`, `{owner}`; copied into the guard when it is written), and `collision` and `outside` (to the orchestrator and the blocks concerned) and `notice_guard` (`{name}`, `{text}`) |
| `worktrees` | the folder `--repo` makes worktrees in, default `~/worktrees` |
| `fork_checkpoint_seconds` | how long `fork` (and `burst --fork`) waits for a working writer's checkpoint before it forks from the parent's last commit, default `90` |
| `checkout_policy` | where bursts and a new effort's orchestrator work: `mode` (`automatic`, `ask`, `manual`), `max_checkouts`, `protected`, `pinned`. Starter: automatic, no cap, the main checkout protected, nothing pinned. See [Checkout policy](#checkout-policy) |
| `standing` | `{"session", "dir"}`: the session a burst lands in outside an effort's session, and the folder it starts in. Default `Burst`, `~` |
| `skill_paths` | folders searched for a skill named without a path, after `.agents/skills` (checkout, then `~/.agents/skills`) and `~/.rex-effort/skills`, before the harness's own folders. A folder here does not make a skill usable by a harness that does not read it. Starter: `~/.claude/skills` |
| `bridgeNames` | names besides localhost and `*.ts.net` this host's bridge answers at (`["effort.example.com", "*.pods.example.com"]`), only while it has a bridge password ([Remote hosts](#remote-hosts)). Global only. Starter: none |
| `hosts` | connections to other hosts, name → bridge URL (`{"studio": "https://studio.example.ts.net:8445"}`): their efforts join the app's sidebar ([Remote hosts](#remote-hosts)). Global only. Starter: none |
| `model_favorites` | the Mac app's model favourites, `"kind/model id"` (`["claude/opus"]`): starred in the model picker, shown first there and in the new-effort dialog. Starter: none |
| `profiles` | name → `agent`, `model`, `effort`, `prompt`, `skills`, `plugin`, `tools`, `until`, `place`, `dir` (the folder it runs in when the burst names none; made if missing), `shared`, `proof` (adds the proof check and makes current proof a merge gate), `readonly` (`done` is refused while it has changed its checkout). Starter: `ui`, `backend`, `researcher`, `recorder` (standing, lean, in `~/.rex-effort/proofs`). No starter profile names a skill or requires proof: how you prove a change is yours to add, as `skills` and `proof` on `ui` and `skills` on `recorder` |
| `default` | the profile used without `-p` |

A profile is harness-neutral: change `agent` and `model` and the rest still applies.

- `prompt`: a markdown file that opens the first message (`{request}`, `{done}` and `{blocked}` in it are the
  effort's recorder markers); a bare name is in `~/.rex-effort/prompts`, else the
  starter's file of that name.
- `skills`: folders with a `SKILL.md`, wherever they live. A bare name is looked up, in order, in the checkout's
  `.agents/skills` (the folder and each one above it up to the git top; for a new worktree, the repo it is made
  from), `~/.agents/skills` (where `npx skills` installs), `~/.rex-effort/skills` (skills that only make sense in
  Rex), `skill_paths`, then the harness's own folders; the first folder that has it is the skill, and other folders
  with the same name are reported, never swapped in. `~/…` or `/…` is that folder; `./…` is inside the checkout. A
  name found nowhere stops the burst. An effort's override replaces the list. A skill is its real path: two links to
  one folder are one skill; two different folders with one name in one run stop the burst. Profiles are app-wide, so
  `rex-effort settings` (and Settings in the app) judge them with no checkout: only `~/.agents/skills`,
  `~/.rex-effort/skills`, `skill_paths` and the harness's user folders count, wherever the CLI runs. The same goes
  for standalone `burst --check` with no `--repo`, `--dir` or profile `dir`. A checkout's own `.agents/skills` is looked at
  when a burst starts in it. The Mac burst dialog checks skills and resolves relative paths from the selected
  effort’s orchestrator checkout. With both location fields blank, it uses the profile directory, runs in the
  checkout for a directory profile, or creates a worktree from the checkout’s HEAD. If the orchestrator has no
  usable location, enter an absolute Repo or Directory.

  Finding a skill is not the same as the harness being able to use it. A harness with a `skills` fragment (Claude)
  is handed them: a folder of links made per burst (`<state>/skills/NAME`), loaded as a plugin; they show up as
  `burst:<skill>`. Any other harness must find that same folder by itself, so `burst` and `switch` check where it
  looks: Codex reads `.agents/skills` from the checkout up to the git top, `~/.agents/skills`, `/etc/codex/skills`
  and the deprecated `.codex/skills` and `~/.codex/skills` (`$CODEX_HOME`), listing every folder (a link under any
  name counts); OpenCode reads `.opencode/skills`, `~/.config/opencode/skills`, `.agents/skills`, `~/.agents/skills`,
  `.claude/skills` and `~/.claude/skills` (project folders from the checkout up to `/`), and loads one skill per name,
  the nearest, so a different folder with that name there shadows yours. A skill the harness would not find stops the
  burst with the skill, the harness and the choices (`ln -s` it into `~/.agents/skills`, `--without-skill`, or a
  Claude harness); rex-effort never links, copies or installs it for you, and a path in the first message is not
  taken as proof. A harness with no `kind` cannot be checked, so a skill on it is refused. Those harnesses still get
  the skills' names, descriptions and `SKILL.md` paths in their first message. The normal `claude` harness also loads
  your `~/.claude/skills`; `claude-lean` loads only what is listed, and needs `Skill` in `tools` when `tools` is set.
- `plugin`: a Claude Code plugin folder (a bare name is in `~/.rex-effort/plugins`), for hooks, MCP servers or
  subagents. Only harnesses with a `plugin` fragment use it.

`claude-lean` asks once per directory whether to allow external CLAUDE.md imports; `burst` answers no.

### Finishing

A burst is finished when its checks pass, not when it says so. A block that prints DONE with checks unmet shows
`unfinished: …` (`LEFT` in `blocks`) and stays out of the Inbox. Once the orchestrator accepts it (`rex-effort accept`),
it is finished whatever its checks say: nothing is left, nothing nudges it, and only a question it asks after the
acceptance needs you, until new work (a send, its next DONE) makes the acceptance stale. While serve (or a Board) runs, an unfinished burst that has
sat idle for `nudge_after` seconds (default 60) is told what is left ("fix the failing checks on #12 …"), once per
state and at most `nudge_max` times (default 3); pending checks are waited for. After that it becomes an ask in the
Inbox. The nudge texts are yours (`nudges`), and so are the checks: a finish mode can name a `check_commands`
entry, for example `"check_commands": {"preview": "gh pr checks $REX_EFFORT_PR | grep -q 'preview.*pass'"}` with
`"checks": {"green": ["pr", "green", "preview", "report"]}`. A check name that is neither built in nor in
`check_commands` never passes. A PR from a block's own branch shows on the Board even without a ticket id in its title.

A burst in a checkout with no GitHub origin (no remote, or one that is not GitHub) cannot open a PR, so its `pr`,
`green` and `proof` checks are dropped: on the default `until green` profile it finishes on its commits and its report.
Its brief says so (`texts.finish_no_remote` instead of the mode's `finish` text, and no `{pr}` line of PR rules in
the conventions), `rex-effort pr` refuses with
`texts.finish_commands.pr_no_remote` and pushes nothing, `checks` says `no_remote`, and `done` records the report
without asking GitHub. The Start a burst dialog warns when the profile's finish mode needs a PR and the checkout has no
GitHub origin (`burst --check` gives `pr_without_remote`). A remote added after the engine first looks at a checkout
counts once the engine restarts.

An accepted block (`rex-effort accept`, until a send or a later DONE makes the acceptance stale) has nothing left: it
is not unfinished, is not nudged, and does not become a "still unfinished after N nudges" ask. When the human takes a
burst's local commit as its handoff ("no PR"), the orchestrator accepts it.

A burst finishes through rex-effort, not raw `git` / `gh` (the starter's finish texts, nudges and prompts say so). Each
command runs in the burst's block and reads what the burst recorded: its checkout, branch, base, report and checks.
The messages for incomplete GitHub replies are configurable under `texts.finish_commands` as `pr_lookup_unavailable`,
`pr_base_unavailable`, and `pr_create_unconfirmed`.
Hosted delivery inherits the home directory, executable search path, standard user, locale and temporary-directory variables,
the default configuration directory override, and Effort's home and state paths. Git and GitHub normally use their on-disk
configuration. A CLI invocation with explicit Git, GitHub or SSH environment overrides uses its own process environment.

- `rex-effort pr [--draft] [--force] [--title T] [--body B]` pushes the branch the burst was started on (`git push -u origin`)
  and opens its PR on the base the burst was made from when GitHub has that branch (`HEAD`, a commit, a tag or a
  branch that was never pushed means the repository's default),
  titled with the block's ticket or name and the first line of its task (the ticket or name is put in front of
  `--title` when missing). With a PR already open it pushes
  and, given `--title`, retitles it. It refuses a helper (a block burst `--shared`), a checkout that is on another
  branch than the burst's, a burst whose branch is `main`, `master` or its own base, and a merged PR (before it pushes,
  so a merged PR's deleted branch is not recreated). A closed or merged PR opened before the burst started is an
  earlier burst's on the same branch name, and is not counted by `pr`, `checks` or `done`. After an amend or rebase
  of commits already pushed the push is refused with `texts.finish_commands.push_rejected`; `--force` pushes with
  `--force-with-lease`, which is refused the same way when someone else has moved origin's branch since. A push that fails
  otherwise says the last 500 characters git and its pre-push hook printed. The push has 15 minutes (a pre-push hook may run tests). After a timeout the remote may have accepted the branch. The command reads GitHub again before creating a PR and checks for an existing PR after a lost create response. The other git and gh calls have two minutes. It says how many
  uncommitted paths are not in the PR. The body is `texts.finish_commands.pr_body` (`{task}`, `{name}`, `{base}`).
- `rex-effort checks [--wait] [--json]` shows the PR's checks (`gh pr checks`), the last 25 lines of each failing job's
  log, then each of the burst's finish checks as the engine judges it (`report`, `pr`, `green`, `proof` and its
  `check_commands`), the effort's `merge_ready` gates that are commands, and what is left. Proof counts only in the PR's
  last 10 comments, as the engine reads them. `--wait` waits while the
  PR's check rollup is pending, and for up to a minute while GitHub has registered no checks yet (right after a push).
  It exits 1 while something is left.
- `rex-effort done` with no argument records the burst's report as its DONE, but only once nothing is left: otherwise it
  prints what is (missing report, no PR, failing checks, stale proof, a failing check command), records nothing and
  exits 1. With a `green` check and a PR on which GitHub has registered no checks yet, it first waits up to a minute for
  them, as `checks --wait` does, so a `done` straight after `pr` is not recorded ahead of CI. `done TEXT` records TEXT as before, and a block no burst briefed records `finished`.
- A burst with no branch of its own (started in a detached or jj-only checkout) has its PR found only by ticket, as the
  engine finds it: `checks` and `done` leave its `pr`, `green` and `proof` checks to the engine.
- `rex-effort proof post FILE|URL [--pr N]` posts proof on the PR of this checkout's branch (or #N) in the format the
  proof check reads: `Proof of <head SHA>` as the first line, then the URL or the text file's contents, which must
  hold `proof_marker` (default `user-attachments/assets`, GitHub's upload URLs). It refuses a PR that is not open, a checkout
  whose commit is not the PR's head, whatever its branch or a detached HEAD (push first, or check out the head; a jj-only
  workspace has no Git HEAD to compare and is refused), a binary file (upload it to GitHub and post the URL), and proof without the marker. Effort serializes local posts for the same PR and reuses an identical proof visible in its last 10 comments.

BLOCK is a block label, a block id, or its last 6+ characters.

`-e NAME|PATH` picks an effort; the default is the one whose `session` is the current Rex session.

Which PRs are an effort's: one from a burst's branch (recorded when the burst starts, so it still links to the burst's
chat after sweep or archive), from the orchestrator's branch, or naming a ticket the effort works on (`tickets`, and the
tickets its bursts are named for). Other PRs of yours in the same repos only fold under Work as "Other PRs in these
repos": never a MERGE item, never linked to a chat. A PR can be in more than one effort.

GitHub is asked for every PR of yours in the repos updated within `since_days` (paged, so none are cut), lean: CI and
review only for open PRs, and comments (the proof) only for open PRs the effort owns. A ticket id is read from a PR's
title and branch, and from the body of an open PR only: a closed PR that names its ticket only in its body no longer
links to it and drops off the list.

## Project settings and dedicated leads

Projects use an explicit host and canonical checkout root, so worktrees share ownership and repositories with the
same folder name stay separate. New efforts save their project root; existing live efforts derive it from the
orchestrator's checkout. Unknown ownership stays ungrouped.

Use the sidebar’s Team lead and Dashboard links to switch project pages. The Team Lead header’s adjacent copy icon copies the full Rex block ID (`block:<uuid>`), with no identifier shown in the header.
The project selector above Search shows one project's **Team lead**, **Dashboard**, **Efforts**, then **Bursts**,
without a project folder level. Switching projects opens the chosen lead; direct links, reload and Back keep the
selector in sync.
The chooser opens below the selector and includes Other sessions and Archived. Team lead opens one agent conversation; Efforts and
Bursts fold independently, even when empty. Effort titles open their orchestrators, with each effort's bursts inside
its own fold. Project Bursts contains only direct lead bursts and their descendants. **Mark all read** beside a
Bursts count clears unread completions for that group on this device, including bursts hidden by filters. This
includes completions detected from a printed `DONE:` marker, which stay read as the engine refreshes or records them.
Each **Completed** group starts collapsed and remembers its own disclosure setting across navigation and parent folds.
The lead's Dashboard keeps services and hand-started agents accessible. Tiny muted marks identify destinations: Bot for the lead, an outlined
parallelogram for real efforts, lightning for bursts and a terminal for plain sessions. Group labels have no glyph.
Burst rows also show their registered harness as a small muted mark before status, replacing secondary profile text
when known. The row tooltip and accessible name identify it; the chat's model picker keeps full harness/model detail.

**Add project…** asks for the host (this machine or a connection), then shows that host's folders to choose the
checkout from; the host runs `rex-effort project-lead --repo /absolute/checkout --json`. To open
the current lead from a saved effort, use `rex-effort -e EFFORT project-lead --host local --json`. Both commands
serialize creation and reuse the registered Rex block, including when several callers open the project together.
If Rex no longer has its session (by saved ID or label), Effort reopens the lead in the same effort: same name,
config, state and generation, and its harness resumes the conversation recorded for it (`rex-effort reopen`). A lead
with no recorded conversation gets a replacement, as below. If its block disappeared from a live
session, its harness exited, it was archived, or the effort was closed, Effort creates a replacement with its own
config and state. The old block keeps its original route. **Settings → Archived** lists closed blocks with recorded history.

A first lead uses the default burst profile’s harness. An explicit effort’s configured `agent_cmd` takes precedence.
Either command accepts `--agent codex` or `--agent claude` when creating a replacement or a first lead. A running
lead keeps its harness. A verified Codex lead uses its own persistent daemon thread and rollout for structured chat.
Claude’s built-in harness loads the bundled transcript hook for a new team lead. When a provider requires sign-in,
use **Sign in to Codex** or **Sign in to Claude**, finish in Terminal, then choose **Retry**. Known launch failures with `--json` return a nonzero
exit status and write a JSON object on stderr with `code`, `message` and, when known, `agent` or `session`. A missing built-in executable also identifies its installer in `installAgent`. Project lead creation supports local hosts.

When asked to create a separate effort for a known project, the Team Lead uses the project checkout, host, and
applicable defaults. It asks only about a decision that blocks the start and creates the effort as soon as the goal
and first useful milestone are clear. It uses `rex-effort burst` for worker tasks in its current effort.

The lead labels the original human request separately from scope, milestones, acceptance evidence, and constraints
it adds. It quotes only available human wording, labels paraphrases and inferences, and includes its source host,
effort name, and full Rex block ID. It writes the kickoff to a file and runs
`rex-effort new CHILD --repo CHECKOUT --kickoff KICKOFF_FILE --json` in its own block. The handoff is pending until the
child replies with its goal and first action.

### Kickoff

`new --kickoff FILE|TEXT` (a file's contents, else the text; one word is a file name and must be a file that exists; text
may start with `-`) writes the kickoff to `briefs/team-lead-kickoff.md`
beside the new effort's `state` file, and `state.json` `kickoff` = `{path, source, at}`, before its orchestrator
starts. `source` is `{host, effort, session, block, name}`: the effort whose session `new` runs in and its block
`--from BLOCK` (a name or id), default `$REX_BLOCK`; null when `new` runs outside an effort. The orchestrator's first
message ends with `texts.new_orchestrator_kickoff` (`{kickoff}` the path, `{source}`, `{session}`). Launch and delivery
are one step, so the child cannot start before its kickoff exists. A failed launch removes the state it wrote.
`rex-effort kickoff` prints the kickoff, its source and whether it was acknowledged (`--json`:
`{path, text, source, at, acked}` or null); a kickoff file written by hand is read too, with no source.
`rex-effort kickoff --ack "goal; first action"` sends `texts.kickoff_ack` (`{effort}`, `{session}`, `{text}`) to the
source block through `send` (recorded in both efforts' action logs, with the child as sender) and notes `acked`
`{at, text}` in the child's state. A kickoff without a recorded source block is answered with
`rex-effort -e SOURCE send SOURCE_BLOCK_ID "…"`.

The child reads a supplied absolute kickoff path first, then uses explicit kickoff text if supplied without a path.
With neither, it runs `rex-effort -e "SESSION_LABEL" kickoff` and `config` before asking for an objective. The child
replies to the source and preserves attribution in acknowledgments, worker briefs, and reports. Parent coordination
keeps its source attribution even when delivered with the user role. The child honors newer human steering and
work already under way. If a delegated kickoff is missing or unreadable, the child requests it from the explicit
source if available and waits for the handoff. A manually
created effort without a kickoff or objective waits for the human.

| Effort config | Purpose |
| --- | --- |
| `project` | Saved ownership `{ "host": "local", "root": "/absolute/repo" }`; default `null`. |
| `project_lead` | Engine-written dedicated lead project key; default `null`. Do not use to promote an ordinary effort. |

Project settings are durable user state in `~/.rex-effort/projects/<sha256-project-key>.json`
(or `$REX_EFFORT_HOME/projects/`), outside repositories. Identity is the original host and canonical root;
adding context folders or renaming the project keeps the key. Efforts launched from any member folder use
that project, as does its dedicated lead. Legacy live efforts use their actual orchestrator cwd, including
worktrees; an offline legacy effort without saved ownership remains unknown.

| Project setting | Default and purpose |
| --- | --- |
| `name` | Original root basename; display name shared by member efforts. |
| `folders` | `[{"path":"/original/root"}]`; one or more absolute context folders on the project host. Each supports optional `repo: "owner/repo"` and `prefixes: ["TEAM", "TEAM-123"]`. |
| `burst.profiles` | `{}`; reusable burst profile overrides, with the existing profile fields. Orchestrator and project-lead profiles are unsupported. |
| `burst.default` | Inherits the global/built-in burst default. |
| `burst.checkout_policy` | The project's [Checkout policy](#checkout-policy) (`mode`, `max_checkouts`, `protected`, `pinned`); set on the project, never taken from a member effort; an effort's own value wins. |
| `linear_projects` | `[]`; relevant Linear project mappings, each `{ "id": "project-id", "name": "optional label" }`. No credentials. |
| `bootstrap.copy` | none; globs, relative to the checkout a new worktree is made from, of ignored files to copy into it (`[".env", "apps/*/.env"]`). [Checkout bootstrap](#checkout-bootstrap) |
| `bootstrap.setup` | none; a shell command run in a new worktree after the copy (`pnpm install`); whether it passed is reported. |
| `texts.project_context` (global/effort burst wording) | Formats shared project context with `{context}` in launches, burst briefs and handoffs. |

Read with `rex-effort -e EFFORT project-config --json`. Update atomically with:

```sh
rex-effort -e EFFORT project-config --update '{"name":"My project","burst.profiles.backend.model":"gpt-6.2-astra","linear_projects":"[{\"id\":\"linear-project-id\"}]"}' --json
```

The bridge exposes `projectConfig(effort, host?)` and `projectConfigUpdate(effort, changes, host?)`;
an engine rejects a non-local host before any local effort lookup, while omitted host means local. A connection's
name reaches that host's engine as `local` ([Remote hosts](#remote-hosts)). Changes map dotted
keys to JSON/plain strings, or `null` to reset. Arrays replace as a whole. Existing non-global
`config set/patch/unset burst.profiles…` and `burst.default` also edit the project when ownership is known.
`--global` still edits personal defaults. Profile and setting sources explicitly report `project`.
Effort tickets, lifecycle, outcome checks, harness definitions and wording stay effort-owned.

In the Mac app, Settings → Setup applies across projects on this Mac. Settings → Agents → Global defaults
edits shared harness and profile defaults in `~/.rex-effort/burst.json`; This effort edits effort harness overrides.
For project profile overrides, select the project in the sidebar and open Dashboard → Burst profiles.
Project profiles choose from the available harnesses; project-local harness definitions are unsupported.
Value source indicators show inheritance; resetting a field removes its override and restores inheritance.

Precedence for project profiles/default: built-in, global, compatible legacy member overrides, explicit project
overrides. Legacy files remain untouched. Differing legacy values appear in `conflicts` as dotted keys and
member effort names; profile resolution/launch fails until those keys are explicitly set or reset on the project.
An edited/reset key retires its old legacy values from resolution, so resetting subsequently inherits global/built-in
values rather than reviving hidden effort overrides. Removing the project file restores the original legacy resolution.
Unfamiliar legacy profile fields remain available to the runtime and settings renderer; the project DTO/files accept only supported profile fields.
No migration runs on read; project files are written only on explicit updates.

Mapped Linear project IDs drive paginated project issue queries for the Board/CLI ticket list (cached for five minutes).
Issue team keys and exact ticket prefixes suggest zero or more `context_folders`; unmatched issues remain in the list.
Folder prefixes and mappings are also shared context in agent briefs and handoffs, never ticket ownership filters. Mappings are edited by ID; remote project discovery and synchronization are unsupported. A Team lead on another host opens through its
connection ([Remote hosts](#remote-hosts)). Configure optional Linear access in [Settings → Setup](#setup-on-this-mac). Credentials stay out of the project contract and project files.

## Remote hosts

One app shows efforts from several machines. Every host runs Rex, its own engine and its own bridge
(`rex-effort serve --http`, or the Mac app) behind `tailscale serve`; the app is one more client of each. Nothing of a
host's efforts is stored on the client except its last portfolio.

- **Connections** are the global `hosts` setting (burst.json, name → bridge URL), edited in **Settings →
  Connections** or with `rex-effort config set hosts '{"studio":"https://studio.example.ts.net:8445"}' --global`. A
  name is lowercase letters, digits and `-`, never `local`. An address is `https` to any name, or `http` to a `*.ts.net` name or
  localhost (an SSH tunnel), with no path. A bad entry is listed in Connections and
  skipped.
- **Ids carry the host.** A host's engine only knows its own ids and reports itself as `local`. The app adds
  `@name` to every effort name and block id a host answers (`main@studio`, `block:ab12@studio`), rewrites `host` and
  project keys to the connection's name, and takes the suffix off what it asks (`apps/desktop/src/shared/hostIds.ts`). A
  bridge call goes to the host its first argument, its host argument or any block id in it names, otherwise to this
  machine. Local ids are never changed: with no connections, nothing is rewritten.
- **One portfolio.** `portfolio` answers this machine's rows, then each host's. A host's rows are read when its
  connection opens and kept current by its own `{summary}` patches and change events, which arrive on one
  long-lived `GET /bridge/events` per host and are passed on with the host's name on them. The last portfolio is
  saved under the state dir (`hosts/<name>.json`) and shown with `live: false` while the host is not reachable;
  calls to an unreachable host fail at once with that reason. A lost connection is retried after 1, 2, 5, 10 and
  then every 30 seconds, and a stream silent for 70 seconds (it pings every 25) counts as lost.
- **Versions.** A connection reads `GET /bridge/info`. Another version still connects and is marked in Connections;
  a method the host lacks fails with "update Effort there". A bridge from before `/bridge/info` is used through its
  method list.
- **No chains.** A request from another Effort carries the `x-effort-via` header and is answered for that host
  alone, with that host's own events. Two hosts that list each other never answer in circles, and a browser pointed
  at a host still sees everything that host is connected to.
- **What follows the client.** `file` (an uploaded image, asked for by path alone) is read on this machine, then on
  whichever host has it. `dictate` transcribes on the machine that serves the page and reads only its glossary from
  the effort's host. `poll` with no effort asks every host. `folders(path?, host?)` lists one level of a
  host's folders and `addProject(host, path, agent?)` adds the project whose checkout is at that path there. `newTargets`, `profileModels`, `which` and `setupStatus` take
  an optional host, for a screen about an effort on it.
- **Local only.** The native terminal, **Open in Rex** and setup commands act on the machine
  running the desktop app; for a block on another host the terminal view is the screen capture with navigation
  keys. A new named effort (`/new`) is made on this machine.

**Access.** With no bridge password, access is the tailnet's: whoever can reach a bridge can do on that host
whatever its own browser page can. `rex-effort serve --password show | reset | off` keeps a random password in
`~/.rex-effort/bridge-password` (mode 600); `REX_EFFORT_BRIDGE_PASSWORD` comes before it. It is read again when the
file changes, so no restart is needed. With one set (`apps/desktop/src/main/bridgeAuth.ts`, `http.ts`):

- Every `/bridge` path but `GET /bridge/info` answers 401 unless the request carries `Authorization: Bearer
  PASSWORD` (another Effort) or the session cookie. `info` says `auth: true` and lists no methods until then.
- `POST /bridge/login` with `["PASSWORD"]` sets the cookie (`effort_session`: HttpOnly, SameSite=Strict, Secure
  over https, derived from the password, so a new password signs every browser out). Ten wrong passwords in a row
  refuse sign-in for a minute. `POST /bridge/logout` clears it.
- A page request without the cookie gets a sign-in page in place of the app; assets are served as they are.
- A connection keeps its host's password in `~/.rex-effort/host-passwords.json` (mode 600), never in `burst.json`.
  `hostSet(name, url, password?)` checks it with the host before saving when the host answers. A connection whose
  host asks for a password it has not got, or refuses the saved one, is **locked** ("Password needed" in
  Connections): its rows stay listed as not live and its calls fail with that reason.

**Other names.** A bridge answers at localhost and `*.ts.net`. The global `bridgeNames` setting adds names
(`effort.example.com`, or `*.pods.example.com` for every name under it) for a host behind your own HTTPS proxy,
which must keep the request's Host. They are answered only while a password is set, and a page served at one of
them may call the bridge from that same origin.

## Weekly product and release scorecard

Run `rex-effort scorecard` to summarize this device’s local observations for the last completed UTC week. The command runs with Effort and Rex stopped. Use `--week YYYY-MM-DD` for a seven-day period starting on that date, `--release VERSION` for a specific release, and `--json` for the same aggregates in JSON. Use `--as-of` with a UTC timestamp to fix the observation cutoff. The report excludes records with unknown release metadata when a release is selected and gives the excluded count.

Launch timing comes from confirmed desktop submissions. The report distinguishes visible started blocks from visible queue feedback and labels unconfirmed, pending, and excluded presentations. Its recovery count includes unconfirmed desktop displays and their later confirmations. Ask and queue timings use retained Rex activity and local queue evidence. Pending queue age uses each entry’s last retained observation. The report includes a mean, median and p90 only when it has measured samples.

Burst work timing clips each burst to the selected week and observation cutoff. It pools per-burst working, waiting, observed, and unknown durations across local efforts. Coverage divides observed agent time by total retained agent time, and the report gives the number of bursts still open at the cutoff. The timing history has no release labels, so a filtered report shows this source as missing and reports how many bursts were excluded.

Verified completions and 24-hour PR conversion use local work evidence. Conversion counts matured PR-intended launches, gives the number with unknown outcomes, and reports distinct attributed PRs separately. A known rate always states the size of its denominator. Missing sources and zero known outcomes leave rates unavailable. Renderer incidents count retained desktop observations rather than inferring a rate from crash reports. Browser-only observations need an explicit input. Timing and work-outcome history carries unknown release labels today. A release-specific report excludes those rows and shows the number with unknown release. Older records may also lack start times or a verified outcome.

Command outcomes use settled CLI invocations and separate interactive, automation and unknown callers. The scorecard carries cohort sizes, pending or unknown results, and source coverage. Bounded local records can make a week partial. Sampled trace rows never contribute to product counts or rates. Output contains aggregates and safe command names, with no identifiers, paths, prompt text, messages or tokens.

To reproduce the labeled fixture from a checkout, run

```sh
bin/rex-effort scorecard --week 2026-12-07 --as-of 2026-12-14T00:00:00Z --release 0.3.0 --input tests/fixtures/weekly-scorecard.json --json
```

`--input FILE` or `--input -` reads only a supplied version 1 observation document. Its `observations` array takes durable rows with `evidence: "durable"`, a metric `kind`, a stable opaque `id`, epoch milliseconds `at` and `observedAt`, `origin` and a `release` or null. Metric fields follow the labeled fixture. `at` anchors the weekly cohort, and the latest observation for a subject available at the cutoff supplies its outcome. Use `evidence: "sampled-trace"` to identify any diagnostic rows in a mixed input. The report counts them as excluded.

### Publish a weekly scorecard to PostHog

Enable local usage consent and set `REX_EFFORT_POSTHOG_PROJECT_TOKEN` to the ingestion token for your PostHog project. Choose US Cloud, EU Cloud, or an explicitly configured loopback PostHog instance in the local consent file. Run `rex-effort scorecard --posthog`. Add `--json` to print the local report as JSON after acknowledgement. You can publish an earlier complete Monday-to-Sunday UTC week with `--week YYYY-MM-DD`. `--input` and `--release` remain local report options. [Consent and configuration](effort-telemetry-privacy.md#change-consent-on-this-machine)

An acknowledged publication keeps the ordinary report output. Failed or unacknowledged publication exits 1 with a short error. Run `rex-effort scorecard` for the offline report. You can retry after a timeout even if PostHog received the first request.

Each publish sends one `effort_weekly_scorecard` event with the week, observation cutoff, aggregate counts, sample sizes, duration summaries, and coverage. Effort keeps a 32-byte owner-only `telemetry-publisher.key` in its state directory. The key derives an anonymous `distinct_id` scoped to the destination and week. Retries use the same ID for that week. Rotating the project token, changing the origin, or replacing the key creates a new publisher identity for the week. Effort keeps no publication spool or copy of the sent report. [PostHog Capture API](https://posthog.com/docs/api/capture)

For charts, select the latest snapshot for each `distinct_id` and `week_start` before aggregating. Retries and newer measurements can both appear as raw events. The example counts launch duration samples. Use the same latest-row filter for other scalar metrics. Compute rates from the aggregate numerators and denominators. Device medians, p90s and distinct PR counts cannot be combined into exact cross-device values. [PostHog SQL insights](https://posthog.com/docs/product-analytics/sql)

```sql
SELECT week_start, sum(launch_samples) AS measured_launches
FROM (
    SELECT
        toString(properties.week_start) AS week_start,
        toInt(properties.launch_samples) AS launch_samples,
        row_number() OVER (
            PARTITION BY distinct_id, toString(properties.week_start)
            ORDER BY toInt(properties.observed_through_ms) DESC, timestamp DESC, uuid DESC
        ) AS snapshot_rank
    FROM events
    WHERE event = 'effort_weekly_scorecard' AND toInt(properties.schema_version) = 1
)
WHERE snapshot_rank = 1
GROUP BY week_start
ORDER BY week_start
```

## Inbox and completion reports

The dashboard shows completion reports under **Unread reports**. The notification panel's default **Inbox** shows both read and unread **Active** notifications. Each notification has a separate action footer: the outlined **Mark read** / **Mark unread** button changes read status only; **Archive** / **Restore** independently hides or restores that event in Active. Read status and **View report** stay in the metadata row, separate from these buttons. Compact filters select read status (**All / Unread / Read**), archive status (**Active / Archived / All**) and type (**All types / Completion / Question / Merge**). The Inbox tab count includes all nonarchived notifications, independently of the selected filters. **View report** opens a linked report in its owning block’s File tab; text-only reports offer **Open conversation**. Viewing either marks the completion read without archiving it. Opening Inbox or changing filters marks nothing read. Read and archive preferences persist on that device independently; existing visits never migrate to archives. Completion read state retains the per-block visit semantics used by the sidebar’s unread counts, including unread archived notifications. Questions and merge decisions remain actionable until resolved, even when their notifications are read or archived. Archives identify the exact event (completion time, question signal/activity time or PR head/update time, plus notification content and effort/host); a new event or revision appears active. Older notifications without a reliable generation remain visible with Archive unavailable. A missing block identity disables completion read controls but does not hide the report. Archived notifications are separate from archived Rex blocks/efforts and never delete reports. Retained bursts and unmet finish checks alone do not mean Working or Needs you.

The dashboard nests bursts under whoever started them. The orchestrator receives their DONE and NEEDS YOU notices, and you can open a burst directly to inspect its work or reply.

## Chat and terminal

Effort reads Claude Code and Codex transcripts into a chat view, including tool activity and recorded output. The Session panel shows context usage, tokens, compactions, and native subagents where the harness records them. The Changes panel shows branch changes alongside uncommitted and untracked files.

On this Mac, switch a live conversation between **Chat** and **Terminal** to use the existing local Rex block. The full Rex grid fits beside open panels. Selecting Terminal focuses the fitted block for typing or pasting. Returning to a saved Terminal view keeps focus on your current control until you enter the terminal. Shift+Tab returns to the view controls. Reconnect restores the current screen after a disconnect. Browser and remote views retain screen capture and navigation keys. **Open in Rex** selects the block in a connected Rex app and requires Remote Control. Runnable shell snippets can start in a **new shell block in the agent’s directory**, so you can run a command beside the agent.

Open a linked HTML file in chat to interact with it in the File panel. For an HTML code block, select **Preview HTML**. Self-contained artifacts can run inline JavaScript and offer downloads.

### Finish against checks

A burst saying DONE does not override its configured completion checks. If checks remain unmet, the engine can nudge an idle agent with what is missing and eventually surface a request for help.

In the Mac app, burst PR numbers and their indicators are green when ready to merge, orange while CI is queued or running, red for failed CI or requested changes, and purple once merged. Closed PRs and open PRs with unconfirmed readiness use a neutral color, including drafts without a CI or review signal. The tooltip gives the status in words.

PR merge readiness is configurable. The starter gates require a non-draft PR, passing checks, approval, and current proof. Recorder agents can capture proof for PRs when you configure that workflow. Effort opens the PR’s merge page; you perform the merge.

## Dictation

Use the microphone in the composer or a form that supports dictation. Settings → Voice sets the transcription model
for all efforts on the Mac hosting Effort.

| Global setting in `~/.rex-effort/burst.json` | Purpose |
| --- | --- |
| `dictation_model` | `"whisper"` (default) runs Whisper small.en through transcribe.cpp. `"ollama/<name>:<tag>"` uses a locally installed Ollama model with audio input. |

The default model can be downloaded explicitly through the microphone button and works offline once installed.
For Ollama, run version 0.40 or later on `127.0.0.1:11434`. **Refresh models** checks installed models for audio input.
Effort sends audio to the chosen local model, and reports when that model or its server is unavailable. Use Settings → Voice
to switch back to Whisper. Ollama model downloads are managed separately in Ollama.

## Setup on this Mac

Settings → Setup checks Rex installation and connection, GitHub CLI authentication, and the global default profile's
standard harness and Effort commands. The compact checklist above sidebar Settings opens this page before an effort
exists. Completed rows use the same green circle check as completed bursts and show proof: tool versions, verified
identity checks or a live connection. Incomplete required Rex/GitHub rows are red; optional harness/plugin and Linear
rows are yellow until verified. **Check again** retries status checks; failed or unknown checks stay visible. Custom harness wrappers require
manual verification in Agents. Checks never log in, install plugins, run agents or restart services. GitHub authentication
does not establish permissions for every repository.

Setup rows have a compact terminal action. The sidebar shows only failing or unverified checks; Settings shows all
checks and their proof. Setup guide progress keeps the last successful result unchanged during refresh or a failed request, without refresh
or stale notices. Initial checks show unknown progress until a snapshot arrives. New results update the checks;
required connection invalidation still removes verified connection health immediately. Full Settings keeps its
loading, stale and failed-check indications alongside retained proof. A small Setup guide progress card opens a checklist narrower than the sidebar. Unconfigured
optional integrations stay in Settings. **Dismiss** hides an optional issue reminder on this device and removes it
from the guide workload and warning indicator; it does not verify or configure anything. Required checks cannot be dismissed. Hidden rows
keep their status and proof in Settings → Setup, where **Show reminder** restores them. Dismissal survives rechecks
and reloads and applies to the specific target (for example Claude authentication, not Codex authentication). In the native macOS app the action
opens a private `.command` file in the system terminal, displays the command and waits for Enter before running it.
No effort or working Rex server is needed to open it. Browser/mobile offers **Copy setup command** instead; native
terminal launch is restricted to the trusted desktop main frame. Commands cover installation, sign-in, connecting
Rex, installing/enabling the Effort plugin or linking the Codex skill, and opening Linear's key settings. Actual Linear
keys are entered only in the existing password form, never the terminal. Recheck after finishing a setup action.

Linear is optional. In the native macOS app, enter a **Linear API key** and choose **Save key**. A bounded read-only
identity query must pass before replacement. Keys are stored in macOS Keychain, scoped to the canonical global
Effort home (`REX_EFFORT_HOME`), never in settings JSON. Saved keys take precedence over `LINEAR_API_KEY` for
both CLI and engine; **Remove saved key** reveals any inherited environment fallback and does not revoke the remote
key. The input never displays a stored key and clears on submission. Failed validation preserves the saved key;
an unverified storage operation is reported as indeterminate. Unlock/allow Keychain access and use **Check again**
after a denied check; background refreshes do not repeatedly retry denied access.

Browser/mobile exposes status only; enter keys in the native desktop app. Other platforms keep environment-only
Linear support. The active engine refreshes after save/remove; disconnected or older engines show refresh pending
until reconnection (an older engine needs updating). No key is passed to the engine or placed in child environments.
To reproduce native storage verification with isolated synthetic credentials, run
`node apps/desktop/scripts/check-linear-keychain.ts` from the repository root on macOS; this never changes the default/search-list keychains.

### Local incident history

Open **Settings → Setup → View local incident history** to preview recent renderer errors, startup failures, and desktop renderer exits or hangs. If a view fails to load, the recovery screen offers the same preview. It lists event codes, categorized source locations, app versions, and occurrence counts. Error messages, raw stack traces, and workspace or terminal content stay out of the history.

The desktop app keeps at most 40 incident groups, with counts for the most recent 35 UTC days, in the private `desktop-incidents.json` file in the Effort state directory. A browser keeps a separate history in local storage for its current origin.

## Config (all keys optional)

| key | meaning |
| --- | --- |
| `session` | Rex session label |
| `orchestrator` | label of the effort's one orchestrator block: it stays placed and receives kickoffs and DONE / NEEDS YOU notices. An old `orchestrators` list still loads (its first entry) |
| `kickoff` | message for `k`, default `Work through {ticket} and all its subtickets.` |
| `ask_marker` | the printed line read off a screen as the fallback for `rex-effort ask` (Signals), default `NEEDS YOU:` |
| `ticket` | ticket id regex, default `[A-Z][A-Z0-9]+-\d+` |
| `repos` | extra `owner/name` repos beyond the blocks' own |
| `tickets` | tickets this effort owns besides its bursts' (a burst's own ticket counts already); a PR naming one is the effort's |
| `tickets_dir` | markdown briefs (`# ID — Title`, `Parent: ID`, `Status: X`) for progress, and for `burst ID` |
| `folders` | `[{"name", "match"}]` regex overrides of the default folder |
| `recorder` | proof-recording plugin, see `apps/desktop/src/engine/recorder.ts` |
| `theme` | terminal Board theme |
| `proof_marker` | a PR comment is proof when it contains this and its first line names a commit; default `user-attachments/assets` (a GitHub upload) |
| `roles` | optional `[{"match", "role"}]` by block name (`agent`, `service`, `recorder`, `shell`, `orchestrator`), before the role is guessed from the block's process |
| `role_folders` | the folder for blocks that are not agents, default `{"recorder": "Recorders", "service": "Services", "shell": "Shells"}` |
| `merge_ready` | what makes an open PR merge-ready, default `["ready", "green", "approved", "proof"]` (not a draft, checks pass, review approved, proof current). Drop one, or add a `check_commands` name: it runs in the PR's worktree and is unmet without one |
| `nudge_max`, `nudge_after` | how often and after how long the engine (serve, or a Board) tells an idle, unfinished burst what is left, see Finishing |
| `pr_poll_seconds` | default `45`: serve asks GitHub for the open PRs this often (the full list every 10 minutes); without serve, Boards and the CLI reuse an answer this young (kept in `~/.local/state/rex-effort/.pr-cache`); `0` always asks. When `gh` fails, an older answer is used and `portfolio` lists its age as a problem. Was `pr_cache_seconds`, still read |
| `board_window` | default `false`: `rex-effort new` also opens a Board window. Serve is the engine either way; `open` adds one any time |
| `port_range` | default `[4100, 4999]`: the ports `rex-effort port` and `service start` lease from ([Ports, services and holds](#ports-services-and-holds)) |
| `dictation_vocabulary` | default `[]`: words the Mac app's dictation should write as spelled here (`["kubectl", "DEMO-123"]`), added to the glossary it builds from the effort (see Dictation) |
| `auto_detach` | default `true`: a new block Effort started itself (a burst or recorder, recorded in state) in a window of its own is detached into its folder once by the engine (watched for 10 minutes while its agent starts); `burst` detaches by itself. Agents and servers someone else starts in the session stay where they are |
| `agent_cmd` | agent command for `new` without `--agent`, and for a burst whose profile names no agent, e.g. `"claude --model opus"` (`new --agent` saves it) |
| `burst` | this effort's overrides of `~/.rex-effort/burst.json`, see Burst config |
| `done_marker` | the printed line read off a screen as the fallback for `rex-effort done` (Signals), default `DONE:` |
| `notify_orchestrator` | default `true`: each new signal of an agent (Signals) is typed into the orchestrator once by the engine (serve, or a Board), as `texts.notice_done` / `notice_ask` (default `DONE {name}: {what}` / `ASK {name}: {what}`; `board --json` gives both as `notices`, so the app's chat shows that line as the signal's card). The engine waits while someone has typed, unsent text in that prompt, and the same goes for nudges |
| `typing_marker` | how a harness's prompt line starts (a regular expression, default Claude's `❯` and Codex's `›`); a prompt it doesn't match is treated as empty. The engine never nudges over typed text there, and `send` refuses it (`--queue` waits for it to clear, `--force` sends anyway) |

Linear status appears when `LINEAR_API_KEY` is set: `open` runs every Board under `dev-env --` when
`~/.rex-effort/.env.onepass` exists (one reference pair for all efforts).

## Checkouts

`rex-effort checkouts` lists every working directory of the repositories the effort's blocks work in: the main
checkout, each Git worktree, and any folder or jj workspace a block works in that Git does not list. Nothing is
configured; it is read from `git worktree list` and the blocks. Each row gives:

- the branch and the commit checked out;
- for a worktree `burst --repo` made, what it was made from (`base`, `base_commit`) and the checkout it came from
  (`parent`), as the burst recorded them: the checkout whose HEAD it started from (the repository's main checkout for `--repo`)
  and that checkout's branch, unless `--base` names one;
- the writer (the orchestrator, or the first block not started `--shared`) and the helpers (every other block there).
  With a checkout policy (Shared checkouts) every writer and its area (`areas`); writers that may commit the same file
  are shown as `TWO WRITERS` (`overlap`);
- in a shared checkout, uncommitted files two blocks changed (`collisions`, `N changed twice`) and files a block
  changed outside its area (`outside`), as far as rex-effort saw (below);
- uncommitted paths (`git status`), and the PR of its branch;
- `orphan` for a worktree with no block and no PR, and `MISSING` for a block's checkout that is gone.

`--json` gives `Checkout[]`, also the effort home's `checkouts`; each block carries its `checkout`, `checkout_role`
and, for a writer with an area, `owns`.
A checkout's `queued` names the bursts queued to start there (`burst --after`).

A new effort's own worktree (below) is listed with its base and parent too, made by its orchestrator.
A worktree made outside Effort is marked `not made by Effort` (`by_effort: false`). Agents never run `git worktree`
or switch branches themselves; they use the commands below. They handle Git checkouts and non-colocated Jujutsu workspaces. `--json` on each prints its result, including the `git` or `jj` backend.

- `fork NAME [--from CHECKOUT | --base REF] [--branch B]` makes `<worktrees>/<repo>-NAME` on a new branch and records
  the fork in state (`forks`): its `parent` checkout, `base` (the parent's branch, or REF) and `base_commit`. CHECKOUT
  is a path, a fork's name or a block working there; default the caller's. With `--base`, the parent is the checkout
  where REF is checked out in the same repository, if any; REF an abandoned fork's branch takes that fork's parent and base, so the work
  brought back merges back there. A fork always starts from a commit: a clean parent's last commit, now. A parent
  with uncommitted changes and a working writer: the writer is sent `texts.fork_checkpoint_request` and the fork waits
  up to `fork_checkpoint_seconds` for its `checkpoint`; without one it starts from the last commit and lists the files
  left out, in the output and in a fork burst's brief (`texts.fork_left_out`). An idle or absent writer (or the caller
  being the writer) is refused with the choice: `--from-last-commit`, or a checkpoint first. `--ask-writer` asks and
  waits even when the writer is idle. Each helper in the parent gets `texts.fork_helper_note` once the fork exists.
  A name is free again once its fork merged back and was removed, or was abandoned (the old record stays in state
  for `merged_forks`). A branch name that starts with `-` is refused, here and for `burst --branch`.
- `burst --fork[=FROM] "task"` is `fork` named after the block, then the burst in it: its brief gets
  `texts.fork_brief`, its finish mode is `report` unless `--until` says otherwise (a fork merges back, no PR), and its
  state records `fork`, `base`, `base_commit` and `parent_checkout`. A burst that fails to start removes its untouched fork.
  FROM needs the `=` (`--fork main` forks your checkout with the task `main`), and `--fork=` with nothing after it is
  refused. `--base` does not go with `--fork` (use `fork NAME --base REF`); `--from-last-commit` and `--ask-writer`
  are refused without it.
- `checkpoint "what this state is"` commits everything in the caller's checkout (`texts.checkpoint_commit`) and
  records it in state (`checkpoints`). A helper is refused, and so is a checkout with a merge in progress (`MERGE_HEAD`
  or unmerged paths): committing then would commit the conflict markers. Changes inside a submodule must be committed inside it first. The writer of one area of a
  [shared checkout](#shared-checkouts) commits the changes in its area only and is given the rest as `left`.
- `merge-back NAME` merges the fork's branch into its parent's branch in the parent checkout (`--no-ff`,
  `texts.merge_back_commit`). It never touches a PR. It refuses a fork with uncommitted changes and a parent with
  uncommitted changes to files the fork changed, and a parent now on another branch than the one the fork was made
  from. Conflicts (`git merge-tree`) are listed and nothing changes (exit 1);
  `--resolve fork` merges the parent's branch into the fork and tells its agent (`texts.merge_back_resolve`),
  `--resolve parent` starts the merge in the parent and tells its writer (`texts.merge_back_resolve_here`); either way
  run merge-back again after the commit. Running it again on a fork already merged, with nothing new, only removes
  what was kept and leaves the merge record and the agents alone. Once merged, the fork's worktree and branch are removed when no block works
  there, nothing is uncommitted and every commit is merged; otherwise `sweep` removes them later. Every agent in the
  parent is sent `texts.merged_back` with the paths that changed. The parent's checkout row lists `merged_forks`, for
  the PR of that checkout. Merge-backs into one parent run one at a time. A helper in the parent (or, with `--resolve fork`, in the fork) is refused before anything
  changes: its writer, or the orchestrator, merges it back.
- `catch-up [CHECKOUT] [--allow-conflicts]` merges what the checkout's base gained: the branch a fork was made from; else the
  base its burst recorded (the branch its parent checkout was on when the burst used the default `--base HEAD`;
  `origin/BASE` when there is one, fetched); else its upstream or `origin/HEAD`. It says how
  far the base moved since the checkout was made and how many commits it took in. Uncommitted changes are refused
  (checkpoint first); conflicts are listed and nothing changes unless `--allow-conflicts`. A helper is refused.
- `abandon NAME [--force]` removes a fork's (or a burst's) worktree and keeps its branch: uncommitted work is
  committed to it first (`texts.abandon_commit`). Refused while a block works there, unless `--force`, and while a
  merge is in progress, and always for a pinned checkout ([Checkout policy](#checkout-policy)), which is never
  removed. The commit that saves the work is upkeep, not the caller's own: a shared checkout's guard lets it by.
  Ignored files are not kept: `git worktree remove` deletes them, here and when `merge-back`
  or `sweep` removes a fork or a merged PR's worktree; the output lists them (`ignored`). A worktree with submodules is kept until `abandon NAME --force`; push commits made inside them first.
  `fork NEW --base BRANCH` brings the work back.

### Shared checkouts

Several blocks may work in one checkout. Each has a part there, kept in the effort's state (`checkout_policy`, by
checkout and block). This record of parts is not the [Checkout policy](#checkout-policy) setting, which decides
where a burst may work at all:

- a **writer** commits there, only inside its **area**: paths and globs relative to the checkout (`src/api`,
  `docs/**/*.md`; a path owns everything under it; `*` stays in a folder, `**` crosses folders). No area is the
  whole checkout. Writers in one checkout need areas that do not overlap; two globs under the same folder count as
  overlapping, so split by folder. `burst --owns AREA` (repeatable or comma-separated) gives one; a brace list
  (`*.{ts,tsx}`) or a glob that cannot be read is refused there and by `writer`;
- a **helper** (`--as helper`, `--shared`) edits but does not commit, switch branch, stash or reset; its writer commits.
  A helper with `--owns` keeps its edits to that area.

`burst --in CHECKOUT` with no part given makes the block the writer when the checkout has none, and is refused when
it has one. The orchestrator is the writer of its own checkout, over all of it, until it is given an area or the role
moves: `rex-effort writer CHECKOUT BLOCK [--owns AREA]…` makes BLOCK a writer there (with that area, or all of it)
and turns every writer whose area overlaps into a helper. Tell the blocks whose part changed: their briefs do not.
A part only this record holds (the orchestrator's, once `writer` changed it) stays while its block is somewhere else,
and goes when the block is gone.

**The guard.** Once a checkout has more than one block, a helper or an area, `burst` and `writer` write Git hooks for
it in `<state>/guards/` and point only that worktree at them (`extensions.worktreeConfig` and a per-worktree
`core.hooksPath`), so other worktrees and the repository's own hook settings stay as they are.
`extensions.worktreeConfig` stays on afterwards; turning it on first moves a `core.bare` or `core.worktree` from the
shared config into the main worktree's own (`config.worktree`), as Git's documentation asks, so a bare repository's
worktrees keep working. Git copies the main checkout's per-worktree settings into every new worktree (Git 2.36 and
later), the guard among them: a worktree rex-effort makes is pointed back at once, the guard judges nothing outside
its own checkout, and removing it puts every worktree that still points at it back too. A `push-to-checkout` hook is passed through only when the checkout had one. Every hook first runs
the guard for the block running Git (`$REX_BLOCK`, which Rex sets in each block; a block not in the policy, such as
your own shell, is never checked), then the hook the checkout had before, without `$REX_BLOCK`: what that hook's
own Git commands do (lint-staged's backup stash, say) is not the block's doing. Node starts only for a ref update
that names `HEAD`, a branch or the stash, so a fetch of many remote branches stays quick. What it does:

| What | How |
|---|---|
| a helper's commit or merge | refused by `pre-commit` and `reference-transaction`. The reference hook still runs with `--no-verify` |
| a helper's rebase or pull | supervised Git refuses both before Git can change the checkout or create an autostash. Use `git fetch` to refresh remote refs. A direct Git rebase that stops at its first forbidden ref update can still be undone with `git rebase --abort` |
| a writer's commit, amend or cherry-pick touching paths outside its area | refused the same way, naming the paths |
| a stash, by a helper or in a checkout with more than one block | refused before Git resets the files |
| a helper switching branches, restoring, cleaning or resetting | the supervisor checks Git before it runs, including when the agent uses `git -C CHECKOUT`. The branch, index and files stay intact |
| a branch switch, a writer's reset, merge, fast-forward (`pull`) or rebase, a detached checkout | Git cannot refuse these safely: reported (`post-checkout`, `reference-transaction`). A merge, fast-forward or rebase brings other blocks' and upstream changes, so it is not checked by area; the commits a rebase replays are not checked one by one |
| a Claude Code `Edit`/`Write` or a Codex `apply_patch` outside the block's area | refused before it happens (the Claude plugin's `PreToolUse` hook, or the one rex-effort gives Codex (`agents.codex.hooks`); both run `rex-effort touched --check`, and a patch is refused whole when any file it adds, changes, deletes or moves to is. The edit hooks start only when the block works in a guarded checkout, so other edits pay nothing) |

Each refusal and report is recorded in the action log (`guard`); the engine types each report into the orchestrator
once (`texts.notice_guard`). `rex-effort archive` puts every guarded checkout's hooks back, and the engine forgets
the parts and the guard of a checkout that is gone (merged back, abandoned, swept). Upkeep that is not the calling
block's own change runs without `$REX_BLOCK`, so it is not judged: `sweep`'s pull and its freeing of a pinned
checkout, and the commit `abandon` saves work with. Overlapping Claude and Codex edits are stopped before they write, including while another edit is in progress or its work is still uncommitted. Effort sends the refusal to both blocks and the orchestrator. A Codex thread in the daemon runs its hooks with the `$REX_BLOCK` of whichever block started the daemon, or none: `touched` judges the block whose recorded conversation (`transcripts`) is the hook's session first. A new Codex burst's first turn starts only once its block's conversation is recorded and the block is in the checkout's guard, so even its first edit is judged as its own. Codex reloads a thread that no client holds with the resuming `codex resume`'s own config, which has no hooks, so a Codex block's supervisor holds its thread in the daemon, loaded with the hooks, for as long as the block runs, including after `reopen`. The preflight applies to the supervisor’s Git command, the installed Claude plugin’s edit tools and Codex’s `apply_patch`. It does not cover opencode, direct writes from a shell or a formatter, a block switched to Codex in its running supervisor (its thread is not held), or a thread reloaded after the Codex daemon itself restarted: those still rely on the observations below. An out-of-area refusal reaches the refused agent and the action log; a refusal because another block has work in the file is also typed to the other block and the orchestrator (`texts.notice_guard`).

**What a block changed.** rex-effort sees edits two ways: the `PostToolUse` hook records each Claude Code
`Edit`/`Write` and each Codex patch (`rex-effort touched`, in `<state>/touches.jsonl`), and the engine, each time it looks, puts an
uncommitted file whose modification time moved down to the block Rex says was working there, when exactly one was.
Edits from a shell, a formatter, or two blocks working at once are not attributed. `rex-effort changed [BLOCK]` lists
for a block: files it was seen to change and still uncommitted, uncommitted files in its area, every uncommitted file
when it works there alone, and files committed since its base (a worktree `burst --repo` made) in its area.

**Collisions.** An uncommitted file two blocks were seen to change is a collision on the checkout (`collisions`); a
change a block with an area made outside it is in `outside`. The engine types each once into the orchestrator and the
blocks concerned (`texts.collision`, `texts.outside`). A touch older than the file's last commit no longer counts.

### Checkout map

The same checkouts drawn as a tree, one line per checkout (`apps/desktop/src/shared/checkoutMap.ts`, one model for all three
views):

- **The effort dashboard** (Checkouts) shows every checkout of every live effort of the project on that host, with
  **This effort** to show one effort's checkouts (and the checkouts above them). A fork made from another checkout (a burst started from what that checkout has checked out, not from a named `--base`) hangs under
  it on a solid line; any other checkout hangs under its repository's main checkout on a dashed line (off its base).
  Each checkout's tip gives its branch, uncommitted paths, PR and checks; agents sit there as dots, in the status every
  view shows: a filled dot working (it pulses unless the system reduces motion), an amber triangle needing you or
  unfinished, a hollow ring idle, a tick done (accepted and exited too), and a
  dashed outline for a helper; each also says its state in words. `missing`, `two writers` and `orphan` are marked
  (the orchestrators of several efforts in one main checkout count as one writer, and so do the writers of separate
  areas of a [shared checkout](#shared-checkouts): each shows as a writer, and only overlapping areas are `two writers`). A
  checkout whose PR is merged or closed and where nobody works fades and folds under its parent until opened; it stays
  open while a checkout shown under it is still in use (under **This effort**, another effort's fork is not shown and
  holds nothing open).
  A dot opens that agent's chat. A checkout's name opens its menu: its writer's chat and changes, its path, and the
  checkout commands the effort's CLI has (`fork`, `catch-up`, `merge-back`, `abandon`, when commands.json lists them;
  none otherwise). The app runs these through the bridge as `rex-effort -e EFFORT COMMAND …`, with arguments from the
  effort's own checkouts, so the app and the CLI do one operation and refuse the same things: `fork NAME
  --from=PATH`, `catch-up PATH`, `merge-back FORK` (a fork with a parent only; a burst's own worktree goes up as a PR)
  and `abandon FORK` or `abandon BURST` (never the main checkout or the effort's own, `own` in its row). `catch-up`,
  `merge-back` and `abandon` run in the effort whose burst made the checkout, even from another effort's dashboard.
- **`rex-effort board`** ends with a CHECKOUTS section: the map as an indented tree.
- **The terminal Board**'s page 3 (Checkouts) lists the checkouts with an agent row under each; Enter on an agent jumps to
  it, Enter on `… N finished` opens or folds them.
- Every block shows its checkout's folder name, branch and part (writer, or helper outlined) on the dashboard's Blocks
  rows, in its chat's header, and in its sidebar row's tooltip.

#### Native Jujutsu workspaces

The same commands use Jujutsu for non-colocated workspaces. Colocated checkouts keep using Git. Install jj 0.48 or newer for conflict previews.

- `checkouts` lists the registered workspaces and their recorded changes without updating their files.
- `fork NAME --from CHECKOUT` snapshots the source and creates a workspace on that snapshot, then runs the project’s [checkout bootstrap](#checkout-bootstrap). `--base REV` picks a revision in the current Jujutsu repository.
- `checkpoint "what"` records the writer’s changes with a description and starts a new working-copy change. In a shared workspace, a writer with an area leaves other paths in the working copy and the checkpoint reports them.
- `catch-up` refreshes a stale workspace and rebases a fork’s own changes onto its recorded parent. Jujutsu can retain two versions of an edited change when a workspace was stale. In that case, reconcile the divergent changes before continuing.
- `merge-back NAME` previews a squash into the parent. If it would conflict, the parent files stay as they were. Choose `--resolve fork` to rebase the fork onto the parent or `--resolve parent` to leave the squash conflicts in the parent, then resolve them with `jj resolve`.
- `abandon NAME` snapshots the work, bookmarks that change and forgets the workspace registration. Effort parks the directory next to its old location and prints where the files were saved. Use the bookmark with `fork NEW --base BOOKMARK` to bring the change back. The restored fork follows the original parent and includes the recovered changes in catch-up and merge-back.

Sweep lists orphan checkouts with their revision and known uncommitted changes. Leave a checkout where it is to keep it, or use its checkout map action or `rex-effort abandon ABSOLUTE_PATH`. An unused, unpinned native fork that has merged back is forgotten after Effort saves a recovery bookmark. The archive includes ignored files. If the move fails, the output names the original location. If Jujutsu cannot snapshot a stale workspace, Effort keeps it for review.

## Checkout policy

Where bursts work, set in burst.json `checkout_policy` (global, per project with `project-config --update
'{"burst.checkout_policy.mode":"ask"}'`, or per effort with `config set burst.checkout_policy.mode ask`; an effort's
own value wins over its project's), and in Settings → Agents → Checkout policy:

| key | meaning |
| --- | --- |
| `mode` | `automatic` (default): a burst that changes code (profile `place` `worktree`) gets a new worktree and branch from the latest remote default branch: `git fetch origin` first, then `origin/HEAD` while the branch it names is still on the remote (else `origin/main`, `origin/master`; `HEAD` with no origin or none of these, as after the remote's default branch was renamed). Read-only profiles (`place` `dir`, `shared`) join a checkout as helpers. `ask`: a burst that names no checkout (`--repo`, `--dir`, or a profile `dir`) is refused with its proposed layout, for the orchestrator to show the human; `--approved` runs it (the app's burst dialog passes it: the human started it). `manual`: a burst that names no checkout is refused; a new worktree's default base is `HEAD`, as before |
| `max_checkouts` | default `0` (no cap): at most this many worktrees made by this effort's bursts in use by live blocks; a burst that would make another is refused |
| `protected` | default `["main"]`: checkouts no burst may write in (`--dir` without `--shared`). `main` is each repository's main checkout; other entries are paths. A submodule inside a protected checkout is protected with it. Plain text is a comma-separated list (`main, ~/repo-b`); `[]` (the field left empty in Settings) protects nothing; anything else is a problem `settings` reports |
| `pinned` | default `[]`: checkout paths a writing burst that names no checkout reuses before a new worktree is made, on a new branch from the base (`checkout_layout.pinned`). A path may name a folder inside the checkout; plain text is a comma-separated list. A pinned checkout is reused only when no block in any Rex session works there, it has no uncommitted changes, and its HEAD is already in the base (no unmerged commits, such as an open PR's); one burst at a time, across efforts, may claim one. A burst that fails to start puts an untouched pinned checkout back on its old branch. Sweep never removes a checkout its own effort's policy pins: once its branch's PR merged, it detaches it at the remote default branch and deletes that branch, so the next burst can reuse it. Another effort on the same repository whose policy does not list the pin sweeps it as any merged worktree, so pin globally what every effort must keep. The cap does not count it |

A refused burst fails with `texts.checkout_refused` (the mode and the reason from `texts.checkout_reasons`: `protected`,
`manual`, `ask`, `cap`, each saying what is allowed). A burst's state record carries `base` (the ref), `base_commit`,
`parent_checkout`, and `approved` or `pinned` when they applied. `burst --check` prints `layout`: `policy`, `checkout`
(a new worktree's path before it exists), `new`, `role` (`writer` or `helper`), `branch`, `base`, `base_commit`, `others`
(blocks already there), `pinned`, `approved` and `refused` (the reason, or `null`). The check reads live Rex
snapshots, existing effort state and local Git refs. On a fresh setup it uses the starter defaults before a settings
file exists. A burst the policy refuses whatever the layout (`ask` without `--approved`, or at the cap with nothing
pinned) also skips fetching.

**With the other burst flags.** A burst names its checkout one way: `--in`, `--dir` or `--repo`, else `--fork`, else
`--replace` (the replaced block's checkout) or `--after` (the checkout of the block it waits for); two of them are
refused before anything is made. Each is the explicit choice `manual` and `ask` want, and so is `--as`. The policy
judges the part the block will have: `--as helper` (or the helper a `--replace` replaces) is no writer and may join a
protected checkout; `--as writer` writes even with a shared profile, so a protected checkout refuses it; a replacement
keeps the part its predecessor had. With `--replace BLOCK --move-to CHECKOUT`, Effort checks the destination before retiring the old block. The successor gets the old brief and report path, and Effort notifies the blocks in both checkouts. The original checkout remains available. Use `--as`, `--owns` and `--holds` to choose the destination role, area and holds. `burst --fork` makes a checkout, so it counts against `max_checkouts` and is
refused at the cap before the fork is made. Then the [area](#shared-checkouts) is checked (`--owns` is read before a
worktree is made), then `--holds` (again after a worktree's setup).

**A new effort in its own checkout.** Under the automatic policy (or with `--base REF` under any), `rex-effort new NAME
--repo CHECKOUT` makes a worktree `<worktrees>/<repo>-<name>` on a new branch named after the effort, from the latest
remote default branch or `--base`, and starts the orchestrator there (in the same folder of it when CHECKOUT is a
folder inside the repository); CHECKOUT is left as it is. `--in-place` starts it
in CHECKOUT itself, as before; so does a folder that is not a Git checkout, a jj workspace, a repository with no commit,
and a Team Lead. The effort config records it as `own_checkout` (`path`, `branch`, `base`, `base_commit`,
`parent_checkout`, `main`), and the effort belongs to the same project as CHECKOUT (a worktree resolves to its main
repository). The orchestrator's first message adds `texts.checkout_policy` (the rule from `texts.checkout_policy_rules`,
`checkout_main`, `checkout_cap`) and `texts.effort_checkout`.

## Accept, reject and queued bursts

The dashboard Burst dialog previews a proposed checkout using the same plan check as the CLI. Its Checkout picker starts at Automatic. Choose Run → After… to use the preceding burst’s checkout, then approve and queue the proposal. The checkout map lists queued work beneath its target checkout. Completion reports offer **Accept work** and **Reject work**.

The orchestrator judges a block's work; rex-effort only records the judgement. `rex-effort accept BLOCK [note]` records
`accepted` in the effort's state (`verdicts`) and action log and marks the DONE it judged as seen, so it leaves the
inbox, and ends what is left for it: an accepted block is not unfinished and is not nudged (Finishing). `rex-effort reject BLOCK "what is missing"` records `rejected`, types `texts.rejected` into the block, answers its
DONE and resets its nudge count. `blocks` shows `ACC` / `REJ` until the block says DONE again; the handoff lists each
verdict; `board --json` gives each block's `verdict` (`Verdict`); a DONE after a verdict carries it in its inbox row.

`burst --after BLOCK` queues a burst in state (`queue`) instead of starting it. Its name is fixed then, so another burst
can queue after it. Once BLOCK is accepted the engine (serve, or a Board while no serve runs, as with nudges) starts
it in BLOCK's checkout, on its branch, with `texts.follows` in its brief; BLOCK hands the checkout over (`handed_to`)
and is a helper there from then on. Acceptance belongs to one work round. Sending work through the CLI, app or Board
starts a fresh round before delivery. Review the new round even if the send outcome is uncertain. A new DONE also
opens a round for review. Repeating the same DONE within a round leaves its verdict alone. Verdicts saved before work
rounds were recorded need fresh acceptance before automatic release. The app and CLI decide the same round through the
host when it is available. Concurrent conflicting decisions leave one verdict. If the host refuses a stale decision,
read the current report and check the block’s checkout before trying again.
Repeat the same rejection when Effort confirms it never began delivery. When Rex cannot confirm delivery, inspect the block before sending further instructions.

The engine checks the accepted round again when a worker claims the queue entry and before it starts the successor.
A working predecessor keeps the successor queued. Typing directly in Rex does not advance the Effort round, so
under those conditions the engine can only check whether the block is currently working.
The host resumes an interrupted automatic start when it can verify Rex dispatch had yet to begin. When Rex may
have received the request, use **Check request** in the dashboard and inspect the Board and Rex before retrying.
An interrupted manual start records a failure in the queue. Retry a confirmed failure with `queue start NAME`.

Bursts waiting for the same block start in order. Each subsequent burst waits for acceptance of the one that started
before it. A failed or stalled start holds its place. `queue start NAME` can retry a known failure or deliberately override
acceptance for an idle predecessor. If a launch may have reached Rex, every automatic or manual start waiting on the
same predecessor stays blocked, even if you reorder the queue. Check the Board and Rex before cancelling the uncertain
entry. Older starting entries without a recorded claim also stay blocked after their timer expires because Effort
cannot tell whether Rex received the request. Cancelling an uncertain entry requires fresh acceptance before the
engine releases another successor.
`queue defer BLOCK --after OTHER --preserve-work` also accepts a running burst with edits or commits. Effort saves its brief and report, leaves its checkout and branch in place, and queues its successor in OTHER’s checkout after OTHER finishes. The queued brief includes the original checkout path so the successor can recover work deliberately.

`queue defer BLOCK --after OTHER` re-points what waited for BLOCK to the burst it queues, refuses an OTHER that waits
for BLOCK, and keeps BLOCK's worktree and branch when another block works there or they hold ignored files other than the ones its
[checkout bootstrap](#checkout-bootstrap) copied in (any ignored file when the bootstrap ran a setup command); a pinned
checkout is freed for the next burst, never removed. A `burst --fork` whose worktree is removed is no fork any more: its
record goes, its name is free again, and the queued burst starts in OTHER's checkout. The queued burst keeps its profile, harness, model, effort level, extra and excluded skills, finish mode and holds. `accept` starts due bursts itself when
nothing acts for the effort. `--after` does not go with
`--repo`, `--dir`, `--in`, `--fork`, `--replace`, `--as helper`, `--branch`, `--base` or `--shared`; the queued burst
keeps `--owns`, `--holds`, `--approved` and a brief read from stdin until it starts. `queue --json` gives `QueuedBurst[]`, also the effort home's
`queue`. When Rex has not confirmed the original block’s close, the deferred entry waits for its archive record. If the original checkout gains files or another user during retirement, the checkout stays in place.

## Agent conventions

- Run `rex-effort ask "<question>"` when you need the human, and `rex-effort done <report path or one line>` when
  finished (Signals). Each reaches the Inbox and, once, the orchestrator. A printed `NEEDS YOU:` / `DONE:` line still
  works as a fallback.
- Writers split a shared checkout by area: a helper (burst `--as helper` or `--shared`) never commits, switches
  branch, stashes or resets there; it leaves changes uncommitted and puts `rex-effort changed` in its report. A writer
  commits only in its area (Shared checkouts).
- Recorder plugin: `RECORD #<pr> <worktree> <tickets>` → `RECORDED #<pr> <url>` or `RECORDER BLOCKED …`;
  the proof comment's first line carries the recorded commit SHA.

## Where things live

This repo is the source of truth; everything else links to it.

| in the repo | linked from |
| --- | --- |
| `bin/rex-effort` | your shell’s PATH |
| `rex/effort.lua` (actions, hotkeys) | `~/.config/rex/init.lua` (`dofile`); it runs the `bin/rex-effort` beside it, or `REX_EFFORT_BIN` |
| `starter/burst.json` | the built-in defaults (harnesses, profiles, finish modes, checks, nudges, wording): read every run underneath your `~/.rex-effort/burst.json`, never copied into it |
| `starter/prompts/*.md` | used as they are; put a file of the same name in `~/.rex-effort/prompts` to replace one |
| `skills/rex-effort` | the skills directory for your harness |

Not in git: your settings in `~/.rex-effort` (`burst.json`, `efforts/*.json`, `prompts/`, `skills/`, and the Linear
reference pair `.env.*`; `REX_EFFORT_HOME` moves it), runtime state
(`~/.local/state/rex-effort/`), proof files (the `recorder` profile's `dir`), and Rex's own sessions.

## Layout

The engine lives in `apps/desktop/src/engine/`, with Rex-hosted Lua in `rex_effort/`.
Run `pnpm --dir apps/desktop typecheck` and `pnpm --dir apps/desktop test`. The release-script tests run separately
with `uv run python -m unittest discover tests`.
