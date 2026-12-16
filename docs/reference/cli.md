# Commands

Every `rex-effort` command, the JSON it prints for the app, and how `burst` picks who, where and what. [Reference index](README.md)

## Contents

- For the human
  - [Installed CLI setup](#installed-cli-setup)
  - [Command routing](#command-routing)
  - [Signals and offline diagnosis](#signals-and-offline-diagnosis)
  - [Notes and project configuration](#notes-and-project-configuration)
  - [Project inspection](#project-inspection)
  - [Placement checks and agent helpers](#placement-checks-and-agent-helpers)
  - [Terminal reads and keys](#terminal-reads-and-keys)
  - [Manual queue starts](#manual-queue-starts)
  - [Snapshot commands](#snapshot-commands)
- For agents and bursts

## For the human

    rex-effort new NAME --repo PATH [--agent HARNESS] [--model M] [--effort-level L]   # session + config + Orchestrator
                               # (+ Board with board_window); the orchestrator runs that burst.json harness (default
                               # claude) with its flags, as a burst would; a raw command also works as --agent
                               # --kickoff FILE|TEXT [--from BLOCK]: the kickoff and its source in the new effort's state
                               # before its orchestrator starts (Kickoff, in bursts.md)
    rex-effort kickoff [--json]          # this effort's kickoff, where it came from, whether it was acknowledged
    rex-effort kickoff --ack "goal; first action"   # the reply, sent to the block the kickoff came from
    rex-effort record PR [--recorder NAME]          # ask a recorder for proof of a PR (Recorders, in board.md)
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
    rex-effort board           # plain text, coloured only on a terminal without NO_COLOR; each block's status as the app shows it; also inbox (JSON), portfolio, retire [--yes], config
    rex-effort doctor          # what is broken: settings, nothing acting (no serve, no Board), no orchestrator or its harness exited, stale state,
                               # efforts whose session is gone, any effort's damaged state file
    rex-effort doctor --repair # set this effort's damaged state.json aside (state.json.damaged-TIME) and restore the
                               # last good copy (state.json.prev), or start empty when there is none
    rex-effort sweep [--yes]   # clear finished work: retire done blocks, remove merged worktrees + branches (and merged-back forks), update the main checkouts this effort works in (not another effort's, not one with uncommitted changes)
    rex-effort accept BLOCK [NOTE]            # the orchestrator's verdict, recorded: its DONE leaves the inbox, queued bursts start
    rex-effort reject BLOCK "what is missing" # recorded, and texts.rejected is typed into the block
    rex-effort burst "task" --after BLOCK     # queue it: it starts in BLOCK's checkout, on its branch, once BLOCK is accepted
    rex-effort queue [--json]                 # the queued bursts, in order; queue move NAME N | cancel NAME | start NAME
    rex-effort queue defer BLOCK --after OTHER  # a burst that has not started (no commits, no changes): close it, queue it again
    rex-effort sweep --skip NAME --yes   # ...but leave that block, worktree or main checkout path, burst, or "holds of gone blocks" alone (repeatable; the app's Sweep checklist)
    rex-effort retire BLOCK    # close exactly that block now (agent, burst, service, shell; never the orchestrator)
    rex-effort archived        # the closed blocks, newest first: transcript, saved screen, report, PRs
    rex-effort archive [--yes] # archive the effort (alias: close): final handoff, archive every block, kill its Rex session;
                               # the app files it under Archived. It keeps, and lists, the effort's worktrees, their local
                               # and pushed branches and its config file; the name stays taken until those are removed.
                               # Its preview lists each burst's own uncommitted files, not what its checkout already
                               # held when it started (a shared main checkout's other files), and it applies unless
                               # what the preview said changed; build output and ignored files never stop it

JSON for the Mac app (`apps/desktop/`; the shapes are `engine/node/src/shared/effort.ts`, every one with `host`: `"local"` as an engine prints it, a connection's name once the app has read it from another host, see [Remote hosts](config.md#remote-hosts)):

    rex-effort portfolio --json      # EffortSummary[]: every config in ~/.rex-effort/efforts, live or not, with doctor's problems
                                     # and needs_you (asks and merge-ready PRs); `inbox` also includes completion reports
                                     # (null when not collected), which the app's notifications read,
                                     # then every live Rex session without one (effort: false; -e LABEL init makes it an effort)
    rex-effort -e NAME board --json  # EffortHome: blocks, inbox (ask / done / merge), PRs, tickets; never acts (no nudges, no notices);
                                     # the local engine also accepts a plain session's label and infers block roles
    rex-effort doctor --json         # {"problems": [...]}, exit 0
    rex-effort -e NAME settings --json   # SettingRow[]: what `settings` prints, one row per key; outside Rex with no -e,
                                         # the global settings alone (as `config set --global` then works there too)
    rex-effort -e NAME profiles --json   # Profile[]: each profile resolved, with `source` naming the fields the effort or burst.json set
    rex-effort -e NAME prompt FILE --json  # PromptFile: a profile's prompt file, its text, and whether it is yours or built in
    rex-effort -e NAME sweep --json [--yes]    # the lines sweep prints, as a list (dry without --yes); retire and close --json the same
    rex-effort -e NAME retire BLOCK --json     # closes the block, archives it: ["retired NAME → screen path"]
    rex-effort -e NAME archived --json         # ArchivedBlock[], newest first
    rex-effort -e NAME handoff --json          # Handoff: written fresh while live; once its session is gone, the last one (final)
    rex-effort -e NAME note [TEXT] --json      # Note[], newest first, after adding TEXT (4000 characters at most)
    rex-effort new NAME --repo DIR [--agent H --model M --effort-level L] --json   # NewEffort {name, session, path}; refuses a name that is not a plain
                               # label (a letter or digit, then letters, digits, spaces, _ . -; 64 at most), an existing effort or session, or a missing directory.
                               # Names that differ only in case, spaces or punctuation (qa-s3-a, QA-S3-A, "qa-s3 a") are one effort:
                               # they share a config file on a Mac disk, a state folder and a branch, so the second is refused before Rex is asked

### Installed CLI setup

The independently installed `rex-effort` uses the local engine socket. Start the owner with
`rex-effort-engine serve --daemon` in another terminal. For HTTP and password commands, set
`REX_EFFORT_GATEWAY_ENTRY` to the installed gateway entry.

To register a live Rex session, run `rex-effort -e LABEL init` or use its exact ID, for example
`rex-effort -e session:abc init`. The engine writes the starter configuration and the CLI prints
its path. Existing configurations are never overwritten. If the connection drops, the client can
look up the original receipt. It never sends a second registration automatically. If the outcome
remains uncertain, keep the request ID and check the original configuration before trying again.

A running owner can register a unique Rex label or an exact session ID. With the owner stopped, the
private engine executable registers the session directly. A bare `init` inside a Rex block uses that block's session.

Configuration inspection can use a running owner while the Rex link is down.

| What to inspect | Command |
| --- | --- |
| Global settings | `rex-effort settings --global --json` |
| Problems with settings matching a key | `rex-effort -e NAME settings FILTER --problems` |
| Resolved profiles | `rex-effort -e NAME profiles --json` |
| A prompt by file name | `rex-effort -e NAME prompt ui.md` or add `--json` for metadata |

Use the same CLI for local setup and repair while the daemon is stopped. `config`, `scorecard`, text profile
listings, prompt edits, `new`, `open` and `recorder-add` use explicit helpers in `rex-effort-engine`.
A registered `tui` starts or reconnects to the owner. Use `REX_EFFORT_DIRECT_ENGINE=1` or an explicit
configuration path for a standalone Board. Keep the private executable on PATH beside an independent CLI install.

### Command routing

The installed CLI selects a route from the command and its mode before sending the operation. It uses the local owner at `serve.sock` in `REX_EFFORT_STATE` (by default `~/.local/state/rex-effort`). The following groups describe the default routes.

| Route | Commands and modes |
| --- | --- |
| Use a running owner | `portfolio`, `board`, `inbox`, `blocks`, `tickets`, `archived`, `handoff`, `checkouts`, `capture`, `settings`, JSON `profiles`, prompt reads, project inspection, named `note` and `project-config`, managed `init`, queue move and cancel, and a compatible `touched` hook. |
| Start the owner when needed | `tui` for a registered effort, `burst`, `send`, `ask`, `done`, `wait`, `key`, `kickoff`, `accept`, `reject`, queue listing, start and deferral, `hold`, `release`, `holds`, `writer`, `changed`, `fork`, `checkpoint`, `merge-back`, `catch-up`, `abandon`, `switch`, `service`, `port`, `place`, `detach`, `archive`, `close`, `reopen`, `retire`, `sweep`, `pr`, `checks`, `proof`, `record`, `recorded`, and `record-blocked`. |
| Run locally | `doctor`, `config`, `new`, `open`, `recorder-add`, `scorecard`, `serve` lifecycle controls, `supervise`, `transcript`, and the read-only `live` observer. |

`init` can register a session through a running owner or bootstrap the local configuration with the daemon stopped. Explicit config files, standalone `tui`, caller-local tool environments, file-backed proof, prompt changes, and `note --clear` use their local interfaces. Configuration reads and snapshots that support offline use can use the installed helper without starting a daemon.

Set `REX_EFFORT_ENGINE_EXECUTABLE` to an absolute executable path or a command on PATH to select the startup relay for commands that can start an owner. The CLI attaches to an existing listener directly. The separately installed executable implements `serve --connect` and exposes the socket selected by the CLI. [Engine launcher](engine.md#engine-launcher)

Capability discovery can precede a compatible local route. A running owner must confirm the caller for a managed write. If caller selection fails, the command stops. Once an operation may have taken effect, retain the selected target and reconcile its original outcome. An incompatible protocol or a late wire rejection gives no permission to run the same operation in a helper.

### Signals and offline diagnosis

For a configured effort, `send`, `ask`, `done` and `wait` use the local owner. The independent installation can
start it through `rex-effort-engine` on PATH. Explicit config paths and direct mode use the local engine helper.
Only the original Rex caller can supply the
block identity for `ask` or `done`. The owner resolves successor blocks using the current state.

- A timed-out `wait` or queued `send` exits 124. Ctrl-C exits 130, including while waiting for the Rex link.
- If the connection drops during a send, inspect the recipient before repeating it. The client sends no automatic retry.
- `doctor` uses the installed private executable even with the engine stopped. Use `-e NAME` or an explicit
  config path. Plain text exits 1 when diagnosis finds problems. `doctor --json` prints the problems array in a JSON object.
- A damaged `state.json` (one that does not parse, or whose known keys or their entries have the wrong type, such as
  `queue` holding an object instead of a list, or a `queue` item that is not an object) is that effort's problem only: its portfolio row, its Board and
  `doctor` from any effort name the file and `doctor --repair`. Chats, transcript lookups and other efforts keep working,
  and Sweep keeps every checkout it cannot clear while the file is unreadable. `doctor --repair --json` adds `repaired`
  (what it did, or null when the file was readable).

### Notes and project configuration

Select a configured effort with `-e NAME`. The independently installed CLI uses the local engine for
`note`, `note TEXT`, `project-config` and `project-config --update JSON` when the owner is running.
Named project reads and edits work while the Rex event stream is down. Without an explicit name, the
owner needs a live session to resolve the caller. If an edit loses its reply, read the current notes or
project configuration before repeating it. The CLI does not retry the edit.

The private engine helper handles `note --clear N`, explicit config files and direct mode. Named notes
and project configuration also work with the daemon stopped.

### Project inspection

From a shell outside Rex, use `rex-effort -e NAME project-lead` with `--inspect`, `--provider` or
`--git-state` to query a running local engine. These commands print compact JSON and can read the
saved project without a live Rex session. They never start the engine or initialize Git.

An absolute `--repo` path also supports `--inspect` and `--provider`. Use `--json` to get structured
folder errors. Local engine helpers cover opening a lead, confirmed Git initialization, explicit
config files, caller-specific Git or SSH environments and inspection with the daemon stopped.

### Placement checks and agent helpers

The installed CLI uses the local owner for `burst --check` and `burst`. Relative placement paths are
resolved from the invoking directory. The owner can also resolve `--in BLOCK` in the selected effort.
A check prints JSON and skips brief input. A launch with `--brief FILE` submits the caller's file contents,
and `--brief -` submits stdin. The launch preserves skill order and the Rex caller's block identity.
If the owner loses the launch reply, use its request ID to check the outcome before starting another burst.

On macOS and Linux the installed `supervise` hands the terminal process to `rex-effort-engine`.
The installed `transcript` hook uses the private executable with the invoking block and session, stdin and exit status.
It accepts explicit `-e` selectors, as does `touched`.

With a compatible running owner, `touched --check` submits the exact edit paths and invoking block or session to `checkout.touched`. Permission denials are emitted as hook JSON. A missing capability or an explicit `use-local` reply can delegate the unhandled edit to the installed guard. An ambiguous guard reply produces a denial for `--check` without replaying the edit request. With the daemon stopped or an explicit `-e` selector, the local guard retains the existing stdin contract.

### Terminal reads and keys

For a configured effort, `capture BLOCK [-n N]` reads from a running owner without starting one.
The installed client supports 1 through 10,000 lines. The owner limits a screen to 65,536 characters.
When the response fills that buffer, the CLI cannot tell whether any text was lost. Request fewer lines
or use `REX_EFFORT_DIRECT_ENGINE=1` for a complete local capture.

`key BLOCK KEY…` can start an installed owner. The owner resolves the name, ID or suffix and checks that the
same block is live before pressing keys. Requests carry a single ID. If the reply is lost, check that block's
dialog before repeating the command. More than 32 keys, key names longer than 128 characters, explicit
configuration paths and direct mode use the local terminal helper.

### Manual queue starts

For a configured effort, `rex-effort -e NAME queue start BURST` reads the live Board and asks the owner to
start that exact queue entry after verifying its identity and predecessor. A manual start overrides the
normal acceptance wait. If another client has changed the selection, inspect the current queue before
trying again. If the connection drops during launch, check the Board and Rex first. The CLI never resends
the start automatically.

A manual start can launch the local engine. To reorder or cancel entries, connect to a running owner with a live
Board. Use `rex-effort -e NAME queue move BURST POSITION` with positions starting at 1, or
`rex-effort -e NAME queue cancel BURST`. Both operations bind the observed entry and predecessor.
If the selection changed or the reply was lost, refresh the Board before acting again.
Queue listing and deferral also use the owner. Explicit config paths and direct mode use the local engine helper.
Leave automatic queue claims to the engine.

### Snapshot commands

The CLI prefers an existing local owner for these reads. With the owner stopped, its private executable
collects the snapshot. These commands never start a daemon themselves.

- `rex-effort portfolio` shows program status counts across live sessions. Add `--json` for the full portfolio,
  including closed efforts. It needs no current effort.
- `rex-effort -e NAME board --json` and `rex-effort -e NAME inbox` read a live, configured effort. The Board JSON
  omits the engine revision. The inbox keeps the Rex hotkey format with `id`, `title`, and `subtitle`.
- `rex-effort -e NAME board`, `blocks`, and `tickets [PARENT]` read the engine's Board observation. The owner
  handles scheduled work. The `--dry-run` flag is accepted for text Board compatibility. Add `--json` to
  `tickets` for its rows.
- `rex-effort -e NAME archived` verifies the Rex session inventory before listing its archived blocks. Add
  `--json` for the archive rows.
- `rex-effort -e NAME checkouts` lists the live checkouts, writer areas, collisions and queued work.
  Add `--json` for the rows supplied by the owner.
- `rex-effort -e NAME handoff` prints a live handoff. Use `handoff --json` to retrieve the final handoff
  after the session closes. A live handoff also refreshes `handoff.md`.

Inside a Rex session you can omit `-e NAME`. Explicit config paths and `REX_EFFORT_DIRECT_ENGINE=1`
keep the snapshot local and let a plain text Board act under its standalone lease. The ordinary
Board command simply reads a snapshot when the daemon is absent. An unsupported protocol version stops a connected workflow before dispatch.
When the running engine does not advertise an operation and no local `rex-effort-engine` can stand in, the command
names the operation and says the running engine does not support it. The install message appears only when no
engine is running and none is on `PATH`.
If the owner stops answering after a mutation, verify the result before repeating it.

## For agents and bursts

For agents (the orchestrator):

    rex-effort burst "the task" [-p PROFILE] [--repo PATH | --dir PATH]         # who x where x what; block BURST-n
    rex-effort burst --name DEMO-123 -p backend --repo PATH --brief FILE          # named after its ticket
                               # --name: 64 characters at most, no slash, at least one ASCII letter or digit; the branch
                               # is the name in lower case with accents dropped ("Ünï 🚀" → uni), other runs one -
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
    rex-effort note "text"     # dated note in the handoff (4000 characters at most); note --clear N removes one

`burst` makes an agent block from three independent choices:

- **Who, a profile** (`-p`, default the config's `default`): a harness (`agent`), `model`, `effort`, a `prompt`,
  `skills`, `tools`, and a finish mode (`until`). `--agent`, `--model`, `--effort-level`, `--until` and `--shared`
  override it for one run; `--skill` (repeatable) adds a skill to the profile's and `--without-skill NAME` (repeatable)
  leaves one out, for this run only: neither edits the profile. `--agent` takes a harness name or a raw command.
  `--check` starts nothing and prints, as JSON, the harness, model and skills the burst would run with, judged for
  that harness, plus the other skills it could add, and its `layout` under the [Checkout policy](checkouts.md#checkout-policy) (the Mac app's burst dialog shows this).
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

### Kickoffs and review commands

For a configured effort, the CLI uses the local owner for `kickoff`, `accept`, `reject` and `queue` commands.
`kickoff --json` prints the saved kickoff or `null`. An acknowledgement sends to the recorded source block.
Acceptance can select a retired block by its recorded identity. If a selected block retires or its work changes
while a verdict is in flight, select it again before judging it. Queue defer checks the selected block and
predecessor before closing the block. If a change loses its reply, inspect the Board or the source block before
retrying.
