# Engine and runtime

The service (`serve`), its link to Rex, the action log, signals, and what the host records locally. [Reference index](README.md)

## Contents

- Runtime
- Engine launcher
  - A lease held with no socket
- `rex-effort serve`: the engine, and one long-lived link to Rex
  - Terminal Board lifecycle
  - Engine client protocol
  - Caller-aware bursts
  - Checkout and pull request diffs
  - Run windows
  - SDK request recovery
  - SDK inbound validation
  - Who a refusal is worded for
- Local work timing
- Link requests
- Closed blocks and archive
- Action log
- Sent ledger: who typed a chat message
- Signals: DONE and NEEDS YOU
- Inbox and completion reports

## Runtime

The CLI, Mac app bridge, background service, hooks and terminal Board share the TypeScript engine in
`engine/node/src/engine/`. The CLI runs from a source checkout with Node 24 and Rex on PATH. The Mac app
uses Electron's own Node runtime. The terminal Board presents its inbox, status and settings as a keyboard-
and mouse-navigable list. POSIX job control and advisory locking use the system Perl on macOS.
Python and uv are needed only to run the release-script tests.
After building the Mac app, `node apps/desktop/scripts/check-runtime.mjs` checks the app and CLI against a private Rex server.

The app connects through the [engine launcher](#engine-launcher). The first connection starts a detached service and
later connections reuse it, including after the app quits. Existing effort configs, state, action logs,
transcripts and locks keep their paths and formats. If the previous service owns the socket, restart it
using the new CLI. For a launchd installation run `rex-effort serve --install` from the new checkout.

A standalone installation runs `bin/rex-effort-engine serve --daemon` from the engine artifact. The artifact's
manifest identifies its runtime resources, Node version and the commit it was built from (`sourceRevision`, ending in
`-dirty` when a tracked file had uncommitted changes or an untracked one was copied in; absent when it was not built
from the top of a Git checkout). A private relay and harness helpers use the same
executable. The existing public CLI and launchd paths continue to work. [Engine installation](../../engine/node/README.md)

Use `pnpm --dir engine/node build --engine-only` for the engine and its private helpers. It builds from the engine sources and declared Rex, hook and skill resources. The public CLI ships as a separate artifact.

Run `rex-effort -e EFFORT doctor` or `rex-effort -e EFFORT doctor --json` with the daemon stopped.
Diagnosis uses the installed engine executable and reads local state and Rex. It
does not take the service lease. Text mode exits 1 when it reports problems. JSON mode returns the same
findings with exit 0. Settings, profiles, configuration repair, scorecards and stdin hooks continue to
work without an Effort owner. The installed engine smoke test checks these paths and concurrent config
edits with a private state directory.

A launchd install validates the replacement engine before unloading the current service. Uninstall
remains available if that executable is missing. Unit tests cover bootstrap and uninstall with an
isolated home and a fake launchd runner.

The separately assembled CLI delegates local `serve` controls to `rex-effort-engine` on PATH and keeps the relay on standard input and output. Set `REX_EFFORT_GATEWAY_ENTRY` to the installed gateway executable for HTTP and password commands. The desktop installation provides its built-in bridge and HTTP login service.

The independent CLI artifact currently verifies checkout, service controls and relay streaming. Use the compatibility package for commands still being migrated to the public SDK.

For a read-only diagnostic against Rex, use `rex-effort live sessions`, `live blocks SESSION_ID`,
`live capture BLOCK_ID` or `live watch`. Use full Rex IDs. These commands share a separate observer that
has no effort engine lock. `live ping` reports its PID. A custom `REX_EFFORT_READ_SOCKET` connects to an
observer you started with `rex-effort live serve`.

## Engine launcher

Desktop and the gateway use `@effort/client-ts/node/launcher` to start or attach to an engine.
An engine executable accepts `serve --connect` and relays UTF-8 JSON lines between standard input,
standard output and its local owner. It attaches to a running owner or starts one. The engine
arbitrates startup using its ownership lease so concurrent clients share one owner. Its
`serve --connect-only` form requires a running owner. Either form reports diagnostics on standard error.

The SDK's `startEngineRelay` returns a child with piped input and output, and inherits standard error unless
`stderr: "pipe"` is passed. Desktop exchanges
operations through that relay. When configured to start an engine, the gateway keeps a startup
relay and negotiates with the owner over the specified Unix socket. Clients can also use the SDK's
disposable `ensureEngineReady` probe to wait for the greeting with `engine: "typescript"` and
`link: "up"` or `"down"`. The engine tag identifies the wire dialect. Closing a relay or socket
detaches its client and leaves the owner running. Stop the owner through its service manager, or send
`SIGTERM` to an on-demand Node owner.

Desktop selects an engine in this order.

1. `REX_EFFORT_ENGINE_EXECUTABLE` names an absolute executable or a command on PATH. Desktop runs it directly.
2. `REX_EFFORT_ENGINE_ENTRY` names an absolute Node script for existing installations.
3. The checkout or desktop bundle supplies `bin/rex-effort-engine` at its resource root.
4. With no configured or bundled entry, the launcher finds `rex-effort-engine` on PATH.

For a Node entry, the SDK invokes the host runtime. When the runtime is Electron, it sets
`ELECTRON_RUN_AS_NODE=1` for that child. The direct executable inherits the caller's environment.
Desktop's existing helpers use their corresponding private commands through the same invocation. They stand in for
an operation only when the connected owner is a Node engine that lacks it, such as an older installed owner. When the
owner is unavailable, or is another engine implementation, desktop reports the error and runs no helper. The
`desktop-workflow` helper also probes the live owner and refuses unless that owner is a Node engine missing the
operation. Setup discovery (`setup.skills`), Doctor (`effort.diagnosis`), the Agents editor's full settings scope
(`settings.editor.set`, `.patch` and `.unset`) and saved host connections (`hosts.routes.set`) are local-only owner
operations. Their private helpers run only for an older Node owner that lacks them.
The provisioned local connection owner adds revision-checked edits and durable
receipt lookup. It keeps the committed route and credential in one private
snapshot. Legacy connection readers and writers are disabled in that mode.
See [the private connection contract](../../engine/protocol/README.md#private-connection-owner).


Desktop reads transcript slices, saved session details and tool images from the owner. Transcript
changes invalidate the scoped block. After reconnect, Desktop reads visible transcripts again and
renews their observations. Desktop keeps native permission prompts and presentation, while the
owner stores incidents, applies telemetry consent and finishes spans on the connection that began
them. When upgrading a running v0.1.3 owner, the supplied desktop executable can provide the
transcript or diagnostics helper if that local link lacks the capability. A configured substitute
executable must provide its own advertised operations. See [the protocol](../../engine/protocol/README.md#desktop-transcripts-and-diagnostics).

A standalone gateway attaches via `--socket PATH` or `REX_EFFORT_ENGINE_SOCKET`, defaulting to
`serve.sock` in the Effort state directory. To start an engine as well, pass
`--engine-executable /absolute/engine`. With the default socket selection, setting
`REX_EFFORT_ENGINE_EXECUTABLE` also enables startup. If the socket is explicitly configured, the
gateway attaches unless a launch option is passed. The gateway passes the selected socket path to
a launched engine through `REX_EFFORT_ENGINE_SOCKET`. Match that path to the owner's socket.
The supplied Node engine uses `serve.sock` in the directory configured by
`REX_EFFORT_STATE`. The legacy `--engine /absolute/node-entry` still runs a Node script and
requires that local socket. Bridge login jobs retain the startup option they were installed with.
In a checkout or desktop bundle, `rex-effort serve --http` supplies the bundled Node entry by
default when no socket or executable override is set.

[SDK launcher API](../../packages/client-ts/README.md#starting-and-attaching-to-an-engine-from-node)

### A lease held with no socket

An owner writes its pid and phase (`starting`, `listening`, `stopping`) into `serve.lock` while it holds it. A starter
(`serve --connect`, `serve --daemon`, a foreground `serve`) that finds the lease held and nothing answering on
`serve.sock` for 3 s treats the holder as stuck, as an older owner can be after `SIGTERM`. A holder that recorded
`starting` or `stopping` in the last 15 s is still waited for. The starter finds the holder with `lsof` (the recorded
pid when `lsof` is missing), and stops it only when its command line is an engine owner (`rex-effort-engine serve` or
`rex-effort serve`, never a `--connect` relay): `SIGTERM`, then `SIGKILL` after 2 s. It logs the pid it stopped on
standard error and then starts an owner as usual. When the holder is another process, cannot be found or does not
stop, the starter exits with code 75 and a line beginning `The Effort engine cannot start:` that names the lock, the
socket and the holder. The desktop shows that line in place of its reads until an owner connects.
A relay also exits with 75 when an owner accepts its connection and does not answer within 7 s: it hangs, whatever
its version, and must be restarted. Code 78 is kept for an older service, which does answer, and for a damaged engine
installation. An owner that closes the connection before it answers has ended: the relay exits with 1 and its client
connects again.

## `rex-effort serve`: the engine, and one long-lived link to Rex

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
  their board takes the process path, and Rex answers the link one call at a time. A plain session's `board` within the effort's
  `interval` of its last collect answers from that observation at once and starts one shared collect, whose changes
  reach clients as Board patches. The first read, and any read after a longer gap, waits for the collect.
- **The engine.** What only the Board used to do, now from the model and on events: type each new signal (DONE /
  NEEDS YOU, see Signals) into the orchestrator once, nudge unfinished bursts, request proof recordings (recorder `auto`), and detach new
  agent / service / recorder blocks. Exactly one process acts per effort: whoever holds `<state>/engine.lock`
  (`holdEngine` in `acting.ts`). The service owns automation for a registered effort opened in the terminal Board.
  Standalone Boards can acquire the lease while the service is absent and yield it when the service starts.
  `board --json` reports the current owner (`engine`: `serve`, `board` or null), and `doctor` reports efforts with no owner.
- **The one GitHub poller.** The open PRs every `pr_poll_seconds` (default 45), the full lean list every 10 minutes or
  at once when the set of open PRs changed, and at once after a burst says DONE, on new burst branches, and when asked
  (`poll`: the app asks on window focus, so a PR merged on GitHub shows as you come back). `board --json` carries the PR data's age (`prs_at`). Linear states and
  check-command results are kept in the same process, with their own age (5 minutes, 30 seconds).
- **One serve per Mac.** The first serve listens on `~/.local/state/rex-effort/serve.sock` (`serve.lock` decides who);
  a `rex-effort serve` started while one listens only relays its stdin / stdout to it, so every app instance shares
  one model, one engine and one poller. `rex-effort serve --daemon` serves the socket with no stdin until it is
  killed, and `rex-effort serve --install` writes a launchd agent (`~/Library/LaunchAgents/com.rex-effort.serve.plist`,
  `KeepAlive`, log in `serve.log`, under `dev-env --` when `~/.rex-effort/.env.onepass` exists) that keeps one running
  from login, so efforts are nudged and notified with the app closed; `--uninstall` removes it. A `serve --daemon` started
  while another owner answers waits as a standby: it tries `serve.lock` again after 100 ms, doubling to once a second,
  and takes over when the owner goes away. The Mac app starts the daemon on demand with `--connect` and leaves it running after quit.
- **The Mac app keeps no cache of its own.** Its main process asks serve's model for the portfolio and each board
  and passes serve's `{"patch": …}` lines straight to every window (IPC `rexEffort:patch`, and the
  HTTP bridge's event stream as `{"patch": P}`). One renderer store applies them to the portfolio and the boards on
  screen (`patchHome` / `patchSummaries` in `engine/node/src/shared/effort.ts`); a patch for a block the store does not
  have, a resync (`{}`) or serve coming back loads the value again. The dashboard shows the PR data's age (PRs
  checked) and the engine (Running = serve, Board, or Stopped). A plain Rex session that is not an effort shows
  **Watching** instead of Stopped: the running engine shows it but acts for no plain session. Whether a session is an effort is one
  answer, `isEffort` in `core.ts` (it has an effort config): the portfolio reports it as `effort`, and sweep, retire,
  archive and the other effort-only operations refuse a plain session through `requireEffort` ("is not a configured
  effort") before they read Rex or write state; closing one named block (`retire BLOCK`, a block row's Retire or Stop)
  still works in any session. An effort whose session
  is gone gets an empty board from the model; the app gives it one state, **Session gone**, in the sidebar (a grey dot whose tooltip says why, not
  "has problems"), on the project dashboard and on its page. The page shows why, its chats (read only, from the
  archive: its orchestrator's recorded conversation and its bursts'), its last handoff, **Archive effort** and a way
  back to the project. An archived effort's page and sidebar row list the same chats. `snap.lua` answers a session
  that is gone with no blocks (`gone`), not a Lua error. While serve is down the app reads nothing from Rex itself (no
  `rex capture`, `rex session list` or `rex events`): it shows that the engine is required and reloads when serve returns.
  When no owner can start because a stuck process holds `serve.lock` (see A lease held with no socket), it shows the
  engine's reason, naming the process, instead.

### Terminal Board lifecycle

For a registered effort with a JSON config in the local Effort `efforts/` directory, `rex-effort tui` connects to the engine
or starts a background daemon on demand. The daemon owns model refresh and automatic actions, including nudges
and notifications. The installed CLI renders its Board, PR details, recorder history, and screen preview from
the same connection. When the engine or its Rex link drops, the terminal keeps the last observed Board visible and
shows the disconnection. Quitting the Board closes that connection and leaves the daemon running.

Plain Rex sessions, config files outside the local effort registry, and `REX_EFFORT_DIRECT_ENGINE=1 rex-effort tui`
use the standalone Board path. A standalone Board follows the automation lease described above. To stop automation
owned by an on-demand daemon, send it `SIGTERM`. For a launchd-managed service, `rex-effort serve --uninstall` removes
the launch agent. [Service installation](#rex-effort-serve-the-engine-and-one-long-lived-link-to-rex)

### Engine client protocol

The bridge uses a typed client on the private, owner-only `serve.sock` connection. It discovers the protocol
version and supported operation names through the existing `ping` and caches them while the Rex link is up. An earlier
TypeScript service that returns the original ping result receives the original request format for its existing
operations. The result's `pid` and `build` name the running process: `build.release` is the desktop release it was
packaged for and `build.revision` its commit, read once as it starts. An engine run from source has an empty `build`,
and one released before this field has none. An older client can still send that format to a current service. Direct HTTP and Electron callers
continue to use the named bridge methods and their existing caller and host checks.

**[Private edits and note recovery](#private-edits-and-note-recovery)** are available only when the engine advertises them.

Version 1 requests carry `version`, a positive integer `id`, `op` and a `params` object. The service validates
the envelope and parameters before dispatch. The Rex adapters exposed in version 1 cover session listing,
process inspection and screen reads. Replies echo the `id` and include `result` or a machine-readable
`code` with an `error` message. Pushed link status, Rex events and model patches carry `version` alongside
their existing fields.

Cancellation during capability discovery reports `cancelled_before_dispatch`. A timeout or disconnect after
the client writes the request reports `timeout_after_dispatch` or `disconnected_after_dispatch`, respectively.
The operation may already have run. Reconnecting negotiates compatibility again and leaves recovery to the caller.
Use the original error for [SDK request recovery](#sdk-request-recovery).

The engine runs commands in bounded groups of workers: workflow commands, settings, delivery, waits, hooks,
provisioning, burst checks, pull request diffs, and burst launches with queue starts. A command that finds its group
full waits its turn, oldest first, and a freed slot goes to the oldest waiting command. It may spend at most half of
its deadline waiting, so it always starts with at least half left. The engine refuses it with `busy` when that wait
ends, or at once when 16 commands per slot are already waiting. A `busy` command never started, so the SDK reports it
as not dispatched and it is safe to send again. Burst launches report the same refusal in a `failed` receipt. The
`checkout.touched` hook does not wait: a full group answers `use-local` at once. Clients older than `busy` reject it
as a contract error.

Desktop and browser preflight use the `burst.check` query when the selected host advertises it. The host runs
the read-only check in a worker, leaving the service free to answer other requests. Hosts without support use
the existing CLI preflight. An error from a supported host is shown by the client.

The versioned `burst.create` command records intent in this host's state directory under `burst-receipts/`.
The request ID identifies one submission and its input fingerprint. A repeat can return the recorded result or
an uncertain outcome. Recovery checks the saved queue and block records for the exact request ID. An uncertain
receipt keeps its identity across an engine restart.

### Caller-aware bursts

On a trusted local owner connection, `burst.caller.resolve` takes the caller's absolute `cwd`, optional Rex
block and session IDs, an optional effort, and an intent of `check` or `create`. The result identifies the effort,
scope mode and caller. With no applicable selection, check uses global defaults and create selects the configured
standing session. Pass the returned selection and typed options to `burst.caller.check` to preview the profile,
skills and checkout. Pass the same selection to `burst.caller.create` with the task and a durable request ID.

The owner rechecks the scope and the exact live caller block before fresh work. Checkout approval and actor
come from trusted host context. A brief carries its text and source (`file` or `stdin`). The local client supplies
the text so the owner can preserve it through queued launches. Progress frames belong to the submitted request.
Use the final receipt to confirm the outcome.

A lost reply can be recovered by the SDK or by `operation.lookup` with the original effort and request ID.
`burst.caller.create` uses the same receipt journal as `burst.cli.create`. The version 1 `burst.cli.*`
operations keep their published shapes and behavior. Existing receipts can be recovered after the
calling Rex block closes. [Caller burst wire contract](../../engine/protocol/workflow-burst-caller-v1.schema.json)

### Checkout and pull request diffs

`block.diff` is a version 1 read advertised by engines that compute diffs. Select the effort or exact live
Rex session and a `block:…` ID. For a connected host, qualify both identities with the same connection name,
for example `main@studio` and `block:ab12@studio`. The desktop bridge routes that pair to the connection
and passes the owning engine its local IDs in `{ effort, block, recorded? }`. A direct SDK client selects the
owner by connecting to its endpoint and sends local IDs. The owner resolves the checkout and any archived PR
from its own live inventory and effort records.

The host reads live Git changes, or the last recorded Jujutsu change when the project enables Jujutsu and the
caller passes `recorded: true`. A configured effort's archived block can use its recorded PR when the
checkout is gone, even while the Rex link is down. Diffs include binary summaries, truncation markers and
an explanation when a result is unavailable. Archived PR reads use the recorded repository on the owning
engine’s configured GitHub host. Set the owner’s `GH_HOST` for GitHub Enterprise. The SDK can retry a lost
reply as a read on the same host.
The desktop bridge applies its existing browser and peer authentication. The standalone browser gateway
limits its API to its own route allowlist. [Diff wire contract](../../engine/protocol/diff-v1.schema.json)

### Run windows

The desktop **Run** action uses the owning engine's version 1 `window.run` operation to open a Rex window
without taking focus. The request names an exact live source block, its effort or Rex session, a command and
a request ID. The owner resolves the source's current working directory. Pass `requireCwd: true` when
the last Board observation included a working directory. The new block appears on the owner's Board.

For a connected host, qualify both the effort and block with the same connection name. The originating
desktop retains the request ID if the peer reply is lost. An owning engine returns the recorded result
for that ID or reports that the effect is uncertain. Check the original Board before making a fresh Run
request. The desktop bridge keeps its existing authentication for Run. The standalone browser gateway's
route allowlist excludes Run. [Run wire contract](../../engine/protocol/run-window-v1.schema.json)

### SDK request recovery

The public TypeScript SDK reports a lost reply as an `EngineRecoveryError`, an `EngineError` with the original
code and `afterDispatch` set. Catch it and call `error.recover(options)` for one recovery attempt.
`client.start()` keeps the transport reconnecting. Configure `createClient({ connect })` so every connection for
that client goes to the same owning host, including after an owner restart. Use a separate client for each host.

`recover()` uses the original operation and a snapshot of its inputs. Keep any durable `params.requestId` unique
to that submission and preserve its exact inputs across client restarts. The transport generates its own reply
correlation IDs. V1 lookup responses omit the input fingerprint, so the caller must keep the durable ID tied to
its original inputs. Use `error.requestId` and `error.originalParams` to identify the request when inspecting it.

| Manifest recovery class | What `recover()` does |
| --- | --- |
| `read` | Reads on the same host with the original selectors and cursor. A recovered result is a fresh observation. |
| `idempotent-write` | Sends identical inputs only if `confirmRepeat` returns `true` after checking the original target, scope and intervening work. |
| `receipted-write` | Checks the original ID with `operation.lookup`, `provisioning.lookup` or `recorder.lookup` where supported. Terminal and service mutations, port leases and note appends use a same-ID repeat when `confirmRepeat` returns `true`. A repeat can perform the write if the original intent never reached the journal. |
| `external-effect-uncertain` | Returns `inspect-target`. Inspect the original recipient, checkout or other resource and the available evidence before any new action. |
| `long-running` | Returns `inspect-status` and the latest progress if available. Pass `onProgress` with the original request and inspect its status or resources after a disconnect. Work can continue after the connection closes. |

For `board` and `board.details`, pass `{ board: { host, effort, revision, retiredEpochs } }` with the
original selection and current observation. Supply the last observed revision and retired daemon epochs when
available. Recovery returns `refresh-board` for a different scope, older revision or retired epoch.
A snapshot from a new daemon epoch can establish a new observation. Apply it through the usual Board
reconciliation because the view can advance while recovery is in flight.

For an eligible repeat, `recover({ confirmRepeat: ({ operation, params }) => verifyScope(operation, params) })`
calls the application's scope check before dispatch. Return `true` only if the original target and inputs still apply
and the repeat preserves intervening changes. A missing or declined confirmation returns `confirm-scope`.

`recovered` supplies a result and, when available, its receipt. Check the result for the operation's own outcome,
such as a recorded failure. `pending` and `missing` call for another receipt check or inspection. An
`uncertain` outcome gives an action and any available evidence. Retain the original identity while investigating.
The recovery `timeoutMs` defaults to 10 seconds and includes waiting for the host, negotiating capabilities,
confirming a repeat and waiting for the reply. If the budget expires before dispatch, the SDK sends no operation
request. If a dispatched repeat loses its reply, its outcome remains uncertain and work may continue.
Use `signal` to stop waiting before dispatch.
See the scope and status checks for individual operations in the [v1 recovery contract](../../engine/protocol/README.md).

### SDK inbound validation

The SDK validates negotiated v1 replies and incoming events against the published wire schemas.
A malformed read result rejects with `EngineContractError`. A malformed reply after a write
dispatch leaves the outcome uncertain and uses the original request's recovery class. The
recovery error carries the contract error as its cause.

An optional `createClient({ onDiagnostic })` callback reports malformed incoming JSON, link frames,
Rex events, Board patches and progress. The SDK drops those frames before they reach application
state or subscribers. Diagnostics provide the frame category and a safe message.
[SDK API](../../packages/client-ts/README.md)

### Who a refusal is worded for

The engine's rules are the same for every client, but a refusal tells its reader what to do next, and the app's user
has no flags. The app's clients (the desktop relay and the gateway behind `serve --http`) create their SDK client with
`audience: "app"`. The client sends `audience: "app"` in a versioned request only when the engine's ping lists `app` in
`protocol.audiences`, so an older engine never sees the field. The engine holds the audience for that request's work,
passes it into the worker that runs it, stores it with a burst queued with `--after` for when it starts, and the
desktop's private workflow command always runs as the app. A refusal with app wording comes from `worded()`
(`engine/node/src/engine/audience.ts`) or from the starter's `*_app` texts. Everything else, including the CLI and
the legacy unversioned `burst.check` and `burst.create` that the app-compatible CLI also uses, keeps CLI wording.

### Terminal and service operations

Trusted clients on the owner-only local relay use `terminal.attach` for native setup and refresh. Pass
`{ host: "local", effort, block }` with the selected effort or plain Rex session name and exact block ID. On
refresh, also pass the Rex `session` ID returned at setup. The owner verifies the current session and block, the
local Rex host and API revision. The Unix socket must belong to the same user as the Effort engine. The attachment returns the checked selectors,
`rexHost`, `socketPath` and `apiRevision`. It is a fresh read. Terminal bytes, input and resize use the native Rex
connection from the trusted desktop view. Browser and remote bridge methods do not expose `terminal.attach`.

Authorized local clients can ask the engine for a block's live capture, saved scrollback, or conversation history. Use the exact Rex block ID and configured effort. Capture is bounded to 64 Ki characters. Archived capture and conversation history can work while Rex is down. History cursors are scoped to a reader instance so a restarted reader returns a fresh page. Client code renders the terminal or history view.

Key presses, placement, reopen, service startup and lease requests carry a durable request ID. Repeating an ID with identical input reads its outcome. If the host was interrupted before recording an outcome, the receipt remains uncertain. Inspect the same effort and resource before intervening. The private protocol does not grant browser callers access to new methods.

#### Local command traces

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

Remote diagnostic logs and native operation traces share one local opt-in. Usage events have a separate opt-in. [Telemetry and privacy](../effort-telemetry-privacy.md)

#### Local command outcomes

The CLI keeps unsampled outcomes for settled commands in `command-outcomes/` under the local Effort state directory.
Each row holds the registered command name, start and settlement times, release, coarse origin and outcome, and a random
local ID. These counts omit help, read-only burst preflight, dry runs, hooks, long-running services, and commands that end
before the CLI can record a result.
`REX_EFFORT_BY=automation` identifies an automated caller. App calls and terminal invocations are interactive. Invocations
without a reliable origin stay unknown. The files have owner-only permissions, rotate by UTC day, and retain six weeks.
If a file reaches its size limit or part of its history is unreadable, the reader reports incomplete coverage.

## Local work timing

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

## Link requests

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
| `{"id", "op": "board", "effort"}` | `board --json` (EffortHome) from the model; a plain session's is collected (its last observation, if under `interval` old, while the next is collected) |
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
the link stops itself. State writes stay under `state.json.lock` from every process (CLI, Board, serve). Each write is flushed to a temporary
file and renamed over `state.json`, and the replaced file is kept as `state.json.prev`, so a crash leaves the old or new
state, never part of one. A write
that changes nothing is not made, so serve's file watch wakes only for real changes.

## Closed blocks and archive

Whenever rex-effort closes a block (`retire`, `sweep`, `close`), and when `sweep` forgets a burst whose block is gone,
it keeps the block in the effort's state (`archived`, by block id): name, role, profile, task, cwd, transcript path,
the scrollback it saved under `archive/`, report and PRs, the burst that started it (`parent`, absent for the
orchestrator's), and when. Transcripts are never deleted, so a closed block's chat stays readable, and its breadcrumb
still names the block that started it. `close` also marks the effort closed: doctor then takes its missing session as meant, and the
config stays, so the app lists the effort as closed with its archive.

## Action log

Every action an acting command takes is appended, as one line of JSON, to the effort's action log
(`<state>/actions.jsonl`); nothing is printed for it, so filtering, redirecting or wrapping a command never loses one.
The Mac app's chat cards come from this log (`board --json`'s `actions`, which serve pushes as they are appended). A
preview (no `--yes`) and a read are no action and are not recorded; `--json` runs are. Every line has `action`, `effort`
(the effort's name; for `new`, the new one), `at` (ISO, UTC) and `by`: the block that ran it (`$REX_BLOCK`), `app` (the
Mac app sets `REX_EFFORT_BY=app`), `board` (the Board's retire), or null (a plain shell, or a block of another session).
A line is under 2 KB: long text and lists are cut, and `"cut": true` says so. The shapes are `EffortAction` in
`engine/node/src/shared/effort.ts`.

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

## Sent ledger: who typed a chat message

A harness records everything typed into its block as the person's turn, so a transcript alone cannot tell the person's
message from a kickoff, a nudge or another block's `rex-effort send`. Every message the engine types into a block that
the person did not write is first appended to the effort's sent ledger (`<state>/sent.jsonl`): `at`, `block` (null for a
launch's first message, written before Rex gives the block its id), `from` and the SHA-256 of the text with whitespace
runs collapsed (`digest`, and `head` for the first 160 characters of a longer text). The text itself is not kept.
`from` is `{"kind":"effort","purpose":…}` (`kickoff`: a launch's or burst's first message, or a ticket kickoff;
`handoff`: a harness switch's first message; `nudge`; `notice`: signal, checkout and recording notices; `review`: a
rejection) or `{"kind":"block","effort","block","name"}` (`rex-effort send` from another block; `REX_EFFORT_BY=engine`
counts as Effort). Messages the person sends (the app's composer, the Board's reply) are not recorded.

The transcript read (`transcript.slice`) sets `sender` on user turns from the ledger lines for that block or one it ran in
before (any block, for a null `block`). Each line names one turn: the first one, in order, with a matching digest that
was recorded at or after the line (5 s of slack) and that no earlier line named. So repeated nudges with the same text
name their turns in order, and the person typing the same words as an earlier send is still the person. The chat shows such a
turn as a labelled row ("Kickoff from Effort", "Message from Team Lead"), a kickoff or handoff folded to its first line,
never as the person's bubble. The ledger is written before the text is typed, so the delta that brings the turn already
names its sender. At 1 MB `sent.jsonl` becomes `sent.1.jsonl`; both are read. A turn whose ledger line has rotated out of
both, or whose harness recorded a text that matches neither digest, shows as the person's.

## Signals: DONE and NEEDS YOU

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

## Inbox and completion reports

The dashboard shows completion reports under **Unread reports**. The notification panel's default **Inbox** shows both read and unread **Active** notifications. Each notification has a separate action footer: the outlined **Mark read** / **Mark unread** button changes read status only; **Archive** / **Restore** independently hides or restores that event in Active. Read status and **View report** stay in the metadata row, separate from these buttons. Compact filters select read status (**All / Unread / Read**), archive status (**Active / Archived / All**) and type (**All types / Completion / Question / Merge**). The Inbox tab count includes all nonarchived notifications, independently of the selected filters. **View report** opens a linked report in its owning block’s File tab; text-only reports offer **Open conversation**. Viewing either marks the completion read without archiving it. Opening Inbox or changing filters marks nothing read. Read and archive preferences persist on that device independently; existing visits never migrate to archives. Completion read state retains the per-block visit semantics used by the sidebar’s unread counts, including unread archived notifications. Questions and merge decisions remain actionable until resolved, even when their notifications are read or archived. Archives identify the exact event (completion time, question signal/activity time or PR head/update time, plus notification content and effort/host); a new event or revision appears active. Older notifications without a reliable generation remain visible with Archive unavailable. A missing block identity disables completion read controls but does not hide the report. Archived notifications are separate from archived Rex blocks/efforts and never delete reports. Retained bursts and unmet finish checks alone do not mean Working or Needs you.

The dashboard nests bursts under whoever started them. The orchestrator receives their DONE and NEEDS YOU notices, and you can open a burst directly to inspect its work or reply.

### Private edits and note recovery

On the private socket, the SDK's `configuration(client)` selects global or effort scope for
`settings.set`, `settings.patch` and `settings.unset`. Removing an override reveals the inherited value.
Send project-owned changes through `project.config.update`. A null change removes an override.
`prompt.read` and `prompt.write` resolve named Markdown files in the user's global prompts directory.
A null write restores a built-in prompt. These operations add no HTTP methods or credential access.

For `notes.append`, keep the host, effort, request ID and exact text before dispatch.
If the reply is lost, inspect the original notes and confirm a same-ID repeat through
[`recover({ confirmRepeat })`](#sdk-request-recovery) to read the current list.
The effort state stores request and text hashes atomically with the note. Clearing a note keeps
its receipt, so recovery cannot restore it. Changing text under an existing ID fails. If the
original state or ID is unavailable, inspect the notes before deciding whether to append again.
The standalone CLI keeps its existing behavior and cannot recover a private request by ID.
A note is at most 4000 characters (`NOTE_MAX`, shared/effort.ts). The engine's note command refuses a longer or blank
one from every client as `invalid_request`, so the CLI fails and the HTTP bridge answers 400.

### CLI checkout and terminal routing

The CLI resolves its effort and Rex block with the local engine. Its caller context includes an explicit checkout directory and actor when required. A waiting hold retries only an explicit busy response. A lost acknowledgement stops the request. The CLI builds its service JSON command field from the input it supplied. The engine projects the service result without shell text.

### Build the CLI artifact

Run `node apps/cli/scripts/build.mjs --commands /absolute/commands.json --sdk /absolute/client-sdk --output /absolute/cli-artifact` with the release's command inventory and built SDK package. The artifact contains the CLI scripts, command inventory, public SDK, and a `cli-artifact.json` manifest. Its help is rendered by the CLI shell. The installed service test targets an existing owner over the public SDK. CLI commands still in the dispatcher migration retain their compatibility paths in development and bundled installations.

## CLI cleanup and reopen

The CLI previews upkeep against the selected effort and sends the exact resource IDs and fingerprints when applying a change. An explicit `retire BLOCK` still retires that block without `--yes`. `archive` and `close` show the same plan when run without confirmation. If the engine connection is lost during apply, preview the effort again before trying another change.

Archive holds to what its preview showed. The host keeps each archive preview's observation for an hour in the effort's state folder (`previews/`), named by its fingerprint. On apply it reads that record back. A block or burst in the preview that has gone since, for example a burst the orchestrator retired, does not stop the archive. A new block, a new burst, a change to a burst's own uncommitted files, the checkout guards or a running queue launch does. A block's status, a burst's verdict and what Archive leaves on disk are not part of it. Without the record, apply needs the exact observation again. Apply waits up to 30 seconds for another cleanup of the same effort, such as an orchestrator's `retire`, to finish. If it still runs, apply reports every confirmed resource as stale with that reason instead of failing the request.

`reopen` resolves a saved agent name or block on the host. The engine follows that agent's recorded successor and returns an uncertainty receipt if it loses confirmation of the Rex replacement. Explicit offline administration still uses the invoking configuration and environment.

### Supply engine and CLI packages to the desktop

Set `EFFORT_DESKTOP_ENGINE_ARTIFACT` to the absolute path of a built engine directory before running `pnpm --dir apps/desktop package:mac`. This stages the artifact at `engine/node/dist` and packages it at `Contents/Resources/engine/node`. Packaging checks the declared resources and executable and preserves relative links and the manifest. With no supplied engine, the packaging command builds the engine from the checkout.

Set `EFFORT_DESKTOP_CLI_ARTIFACT` to a built CLI directory to include its public dispatcher at `Contents/Resources/cli/bin/rex-effort` and `rex-effort-read` in the same directory. The bundled CLI can start the adjacent engine. A separate CLI installation finds `rex-effort-engine` on `PATH` and can connect to the running owner. The desktop retains `Contents/Resources/bin/rex-effort` for workflows that still use the compatibility dispatcher and keeps the previous-layout engine worker aliases. [macOS release](../macos-release.md)

To use a separate engine installation with desktop, set `REX_EFFORT_ENGINE_EXECUTABLE` to its executable path. See [Engine launcher](#engine-launcher) for Node entry compatibility and socket requirements.

For an isolated assembly, prepare extracted `@effort/ui`, `@effort/client-ts`, and `@effort/gateway` packages and built engine and CLI directories. The assembler builds the shell in an empty directory and packages it with the supplied engine and CLI:

```sh
node apps/desktop/scripts/build-isolated.mjs /absolute/desktop-build \
  --ui /absolute/ui --sdk /absolute/sdk --gateway /absolute/gateway \
  --engine /absolute/engine --cli /absolute/cli
```

The bundle runs its stable CLI entries with the installed CLI package and serves HTTP through the packaged gateway. Existing bundles can still resolve the previous engine worker paths during upgrades.
