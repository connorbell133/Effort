# Effort command ownership

This inventory covers every entry in [`commands.json`](../engine/node/src/engine/commands.json). A family ticket in the host path column identifies the Milestone 5 migration. The engine negotiates each operation individually. An old host can take a compatible local path before dispatch.

## Host operation and local entry points

| Command | Owner | Host path or local exception | Verification |
| --- | --- | --- | --- |
| `abandon` | Forks | EFT-135, with the existing local checkout context for explicit workflows | `forks.test.ts`, EFT-135 |
| `accept` | Verdicts | EFT-131 checks round and ownership at execution | `verdicts.test.ts`, EFT-131 |
| `archive` | Upkeep | EFT-134 archives Rex and state identities through the host | `reopen.test.ts`, EFT-134 |
| `archived` | Upkeep and Board | Typed desktop and browser read. The standalone CLI can format locally | `service.test.ts`, `reopen.test.ts` |
| `ask` | Signals | EFT-130 validates the CLI caller and records one logical signal | `blockControl.test.ts`, EFT-130 |
| `blocks` | Board | Standalone CLI listing with existing field projection. Desktop uses the typed Board projection | `model.test.ts`, `service.test.ts` |
| `board` | Board | Typed snapshot. CLI text Board can run local automation when no host owns the effort | `service.test.ts`, `hostQueue.test.ts` |
| `burst` | Launch | Typed preflight and create. Rich or explicit standalone invocations retain local caller and placement | `burstClient.test.ts`, `burst-launch.test.mjs` |
| `capture` | Block controls | Direct terminal capture follows the user's local output options | Local terminal I/O exception |
| `catch-up` | Forks | EFT-135, with standalone local context for explicit workflows | `forks.test.ts`, EFT-135 |
| `changed` | Checkout ownership | EFT-132 with guard-scoped paths | `sharedCheckouts.test.ts`, EFT-132 |
| `checkouts` | Checkout ownership | EFT-132, alongside Board checkout projection | `checkouts.test.ts`, EFT-132 |
| `checkpoint` | Forks | EFT-135 shares lineage and checkpoint logic. Local checkout presentation stays available | `forks.test.ts`, EFT-135 |
| `checks` | Delivery | EFT-133. `--wait` keeps its terminal progress and interrupt behavior | `finish.test.ts`, EFT-133 |
| `close` | Upkeep | EFT-134 binds confirmation to a preview and reports each resource | `reopen.test.ts`, EFT-134 |
| `config` | Configuration | Local read and repair of global and effort files. The app's entry points retain their existing scope | `cli.test.ts`, `projectConfig.test.ts` |
| `detach` | Rex placement | Local terminal/window placement | Local Rex presentation exception |
| `doctor` | Diagnosis | Local diagnosis even with the Effort daemon stopped | `commandInventory.test.ts` |
| `done` | Signals and finish | EFT-130 preserves default finish checks and CLI exit behavior | `finish.test.ts`, EFT-130 |
| `fork` | Forks | EFT-135 shares lineage operations and retains explicit interactive placement | `forks.test.ts`, EFT-135 |
| `handoff` | Board | Existing typed host read and shared handoff logic. CLI owns text formatting | `service.test.ts`, EFT-135 |
| `hold` | Checkout ownership | EFT-132. `--wait` retains direct terminal progress and cancellation | `ownership.test.ts`, EFT-132 |
| `holds` | Checkout ownership | EFT-132, plus Board read projection | `ownership.test.ts`, EFT-132 |
| `inbox` | Board | CLI presentation of the local projection. The app reads the host Board | `model.test.ts` |
| `init` | Configuration | Local setup can create the first effort even with no host | Local bootstrap exception |
| `key` | Rex terminal | Existing terminal controls follow the active block and interactive client | Local Rex presentation exception |
| `kickoff` | Kickoff | Local read and acknowledgement in the exact caller's Rex block | `kickoff.test.ts` |
| `live` | App read CLI | Explicit read-only app CLI for IPC/HTTP, with its own output and remote selection | `readEngine.test.ts` |
| `merge-back` | Forks | EFT-135 keeps exact parent/successor and conflict handling | `forks.test.ts`, EFT-135 |
| `new` | Launch and setup | Local bootstrap creates an effort and its first Rex session. Existing app handler retains validation | `kickoff.test.ts`, `launch.test.ts` |
| `note` | Effort metadata | Existing local locked note read/write and app adapter | Local locked metadata exception |
| `open` | Board and setup | Local bootstrap/terminal placement can recover a stopped service | Local bootstrap exception |
| `place` | Rex placement | Existing local block/window selection and shell presentation | Local Rex presentation exception |
| `port` | Checkout ownership | Local allocation for service and agent processes using the same state lock | `checkoutRuntime.test.ts` |
| `portfolio` | Board | Typed app read. Standalone CLI can produce its text or JSON directly | `service.test.ts` |
| `pr` | Delivery | EFT-133. Explicit CLI credentials and Git environment overrides stay local | `finish.test.ts`, EFT-133 |
| `profiles` | Configuration | Local discovery reads machine-specific harness presets without requiring a host | `burst.test.ts` |
| `project-config` | Configuration | Local project/settings administration and existing scoped app adapter | `projectConfig.test.ts` |
| `project-lead` | Launch and setup | Local project provisioning and existing app adapter with project-scoped durable receipts | `launch.test.ts`, `project.test.ts` |
| `prompt` | Configuration | Local prompt inspection and editing, including file and stdin behavior | Local configuration exception |
| `proof` | Delivery | EFT-133. The CLI retains file, path and credential context when it uses a local override | `finish.test.ts`, EFT-133 |
| `queue` | Queue | EFT-131 for explicit decisions. The host already schedules automatic claims | `queue.test.ts`, `hostQueue.test.ts`, EFT-131 |
| `record` | Recorder | EFT-133, with existing local-only credentials and project context preserved | `recorder.test.ts`, EFT-133 |
| `record-blocked` | Recorder | EFT-133 uses exact recorder and PR identities | `recorder.test.ts`, EFT-133 |
| `recorded` | Recorder | EFT-133 uses exact recorder and PR identities | `recorder.test.ts`, EFT-133 |
| `recorder-add` | Launch and setup | Local provisioning retains the user's harness and window controls | Local bootstrap exception |
| `reject` | Verdicts | EFT-131 checks round and ownership at execution | `verdicts.test.ts`, EFT-131 |
| `release` | Checkout ownership | EFT-132 releases the validated writer claim | `ownership.test.ts`, EFT-132 |
| `reopen` | Upkeep | Existing local session/harness restoration and scoped app adapter | `reopen.test.ts` |
| `retire` | Upkeep | EFT-134 separates preview from batch apply and revalidates cleanup | `reopen.test.ts`, EFT-134 |
| `send` | Delivery and block controls | EFT-130 preserves recipient binding and reports an unknown delivery without replay | `blockControl.test.ts`, EFT-130 |
| `scorecard` | Product and release analytics | Local output from durable observations, even with the host stopped | `scorecard.test.ts`, EFT-142 |
| `serve` | Host lifecycle | Local daemon, relay, HTTP bridge, and launchd administration | `commandInventory.test.ts`, `service.test.ts` |
| `service` | Local services | Starts or retires checkout-scoped local shell services | `checkoutRuntime.test.ts` |
| `settings` | Configuration | Local inspection and recovery of effective settings | `cli.test.ts`, `projectConfig.test.ts` |
| `supervise` | Harness lifecycle | Local per-block supervisor owns its process group and socket | `supervisor.test.ts` |
| `sweep` | Upkeep | EFT-134 validates a cleanup plan against live Git/Rex and reports partial completion | `forks.test.ts`, EFT-134 |
| `switch` | Harness lifecycle | EFT-135, including explicit local terminal and recovery context | `switch.test.ts`, EFT-135 |
| `tickets` | Board and Linear | Local inspection with existing account and effort targeting | `tickets.test.ts` |
| `touched` | Checkout guard | EFT-132 private host operation and direct stdin hook compatibility. No HTTP entry point | `sharedCheckouts.test.ts`, EFT-132 |
| `transcript` | Transcript hook | Local SessionStart hook consumes stdin and stays silent | `transcriptHistory.test.ts` |
| `tui` | Terminal Board | Local PTY client maintains interactive input, clipboard and recovery | `service.test.ts` |
| `wait` | Block controls | EFT-130 preserves cancellation and exit 124 | `blockControl.test.ts`, EFT-130 |
| `writer` | Checkout ownership | EFT-132 resolves the writer's files inside its machine-observed checkout | `sharedCheckouts.test.ts`, EFT-132 |

## Compatibility boundaries

The private socket serves the owner of the Effort home on that machine. Electron IPC and the authenticated HTTP bridge expose their own explicit handlers. The HTTP bridge keeps its current host routing and public method filter. It never forwards an arbitrary operation name, local caller context, credential override, or stdin payload to the daemon.

The CLI retains argv parsing, stdin, text formatting, and exit codes. Distinct config paths remain local. The new client opens an existing socket and never starts the daemon as a side effect of a workflow. `serve --connect` remains the explicit startup path and reuses the daemon it starts. Bridge fallback subprocesses run directly and cannot recurse through the host client. A rejected negotiation can use the old path. An unanswered write after dispatch is reported as unknown and is never replayed as a local command.

Hosted workflow workers use an allowlist for their environment. It preserves normal tool discovery, on-disk configuration, and the Effort state location. Standalone CLI commands keep the caller's environment. Set `REX_EFFORT_DIRECT_ENGINE=1` for a local invocation that needs custom environment variables in its checkout scripts.

Hosted sweep uses the machine's on-disk Git and GitHub configuration. Run sweep from the CLI if fetch or GitHub access depends on explicit environment settings such as `SSH_AUTH_SOCK` or `GH_TOKEN`. The CLI keeps those settings in the invoking process.

Hosted forks have a separate bounded worker pool so a writer can checkpoint while forks wait on that checkpoint.

The migration keeps local lifecycle and repair commands useful with the daemon stopped. Several app handlers still run setup, settings, project provisioning, and local terminal operations directly. Their entries above identify the owning engine code or the local presentation exception.

Run `node apps/desktop/scripts/burst-launch.test.mjs --mixed-version` to check the legacy launch path through the app's HTTP bridge. The old TypeScript peer advertises Board reads only. The bridge produces one immediate block and one queued entry, preserves the standalone CLI result text, and sends zero typed mutations to that peer. Add `--trace` on Linux with `strace` installed to verify one intermediary CLI invocation per legacy request.
