# Burst launch baseline

EFT-114 captures the launch path before moving execution behind the Effort service. Use the same fixture and timing endpoints for the Effort Core comparison. [EFT-114](https://linear.app/connorbell/issue/EFT-114/capture-current-behavior-and-benchmark-the-launch-path) · [Effort Core plan](https://linear.app/connorbell/document/effort-core-architecture-and-implementation-plan-143cd4b85501)

See the [Milestone 7 release comparison](engine-release-comparison.md) for the repeated baseline, regression measurements and rollback drill.

## Current path from code inspection

| Stage | Current behavior |
| --- | --- |
| React | The Dashboard and Agents settings share `BurstDialog`. Opening it or changing its target, profile, name, or added skills can run `burstCheck`. The dialog disables submit while the check is pending, the task is blank, the layout is refused, or the required skills are unavailable. Submit trims the task, sends the request, and keeps the form busy. On success it shows **Burst started** or **Burst submitted** and closes. On rejection it shows **Could not start the burst** and retains the form. [DashboardActions.tsx](../mac-app/src/renderer/src/components/dashboard/DashboardActions.tsx) |
| IPC and HTTP | Electron's preload invokes `rexEffort:burst`. Desktop IPC and the headless HTTP bridge share the host router and handlers. The browser discovers callable methods, POSTs a JSON argument array, and listens for Server-Sent Events. The router can forward a qualified request to its host. The fixture uses a local host over HTTP. [preload](../mac-app/src/preload/index.ts) · [bridge.ts](../mac-app/src/main/bridge.ts) · [httpBridge.ts](../mac-app/src/renderer/src/lib/httpBridge.ts) · [bridgeServer.ts](../mac-app/src/main/bridgeServer.ts) · [hosts.ts](../mac-app/src/main/hosts.ts) |
| Arguments and execution | The handler converts the request into `-e EFFORT burst` plus options. Immediate launch adds `--from-orchestrator`. A dependency adds `--after=ID` and excludes explicit checkout and base flags. The app adds `--approved` for the human's approval under the Ask checkout policy. Task text is one argument after `--`. Preflight changes the invocation to `--check`. The bridge resolves login PATH once per process, then runs a fresh CLI entry point via `execFile` for each check and each launch. Success returns the final trimmed stdout line. Failure becomes a string that includes CLI stderr, with HTTP 500 for a handler rejection. [args.ts](../mac-app/src/main/args.ts) · [cli.ts](../mac-app/src/main/cli.ts) · [handlers.ts](../mac-app/src/main/handlers.ts) · [http.ts](../mac-app/src/main/http.ts) |
| CLI initialization | The entry point imports the TypeScript CLI, parses flags, loads effort configuration, scopes the caller through Rex and dispatches `launchCommand`. Launch resolves the profile and merges the applicable burst settings. `--check` plans checkout placement and skill availability and emits JSON. The mutation repeats validation with current state. [bin/rex-effort](../bin/rex-effort) · [engine/cli.ts](../mac-app/src/engine/cli.ts) · [launch.ts](../mac-app/src/engine/launch.ts) · [burst.ts](../mac-app/src/engine/burst.ts) |
| Checkout and queue | The immediate path takes the burst lock, reads Rex blocks and state, and enforces checkout policy. Git resolves the base and creates a worktree or prepares the selected directory or pinned checkout. The worktree branch releases the burst lock for bootstrap and rechecks conflicts before continuing. The dependency path writes a queue entry and action and does an eligibility pass. A waiting entry can start later through a separate process after acceptance. [launch.ts](../mac-app/src/engine/launch.ts) · [checkoutPolicy.ts](../mac-app/src/engine/checkoutPolicy.ts) · [queue.ts](../mac-app/src/engine/queue.ts) |
| Rex and harness | Launch writes the brief, builds harness argv and asks Rex to create the block using a private supervisor argv file. The Codex daemon path can start a thread and a turn before creating the terminal. Settlement checks the Rex process and supervisor, reads the screen, and can answer configured dialogs. Three quiet one-second passes allow the happy path to proceed. It then labels and detaches the block. A startup failure attempts to close the created block and remove an untouched worktree and branch. [launch.ts](../mac-app/src/engine/launch.ts) · [codex.ts](../mac-app/src/engine/codex.ts) · [switch.ts](../mac-app/src/engine/switch.ts) · [supervisor.ts](../mac-app/src/engine/supervisor.ts) |
| Persistence and UI sync | The CLI updates `state.json` with a filesystem lock and atomic rename, then appends the launch record to rotating `actions.jsonl`. Separately, `serve --connect` relays to the persistent service, which maintains a Rex link and refreshes its board from Rex events and state/action timestamps. The bridge forwards patches and also coalesces a success invalidation for refetches. The renderer applies board patches or refetches if needed. The toast follows the launch reply, while the block or queue row follows the board. [core.ts](../mac-app/src/engine/core.ts) · [serve.ts](../mac-app/src/engine/serve.ts) · [rexConnection.ts](../mac-app/src/main/rexConnection.ts) · [api.ts](../mac-app/src/renderer/src/lib/api.ts) |

## Reproduce

Run from the repository root with Node 24, Git, Perl, and pnpm.

```sh
pnpm --dir mac-app install --frozen-lockfile
pnpm --dir mac-app typecheck
pnpm --dir mac-app test
uv run --with lupa python -m unittest discover tests

# Standalone CLI output, exit status, and side effects
node mac-app/scripts/burst-launch.test.mjs --cli-only

# Capture the CLI process tree on Linux with strace installed
node mac-app/scripts/burst-launch.test.mjs --cli-only --trace

# Build and run the browser checks plus the benchmark
pnpm --dir mac-app build
CHROMIUM_PATH="$(command -v chromium)" node mac-app/scripts/burst-launch.test.mjs --samples=10 > /tmp/burst-baseline.json

# Separately trace the actual browser bridge, including preflight and mutation CLI counts
CHROMIUM_PATH="$(command -v chromium)" node mac-app/scripts/burst-launch.test.mjs --trace
```

Set `CHROMIUM_PATH` to an installed Chromium or Chrome binary. Omit `--samples` for one checked browser cycle. The browser run performs the CLI assertions once as well. The fixture runs on demand as a standalone script. Each browser cycle uses a fresh temporary home, local Git repository and real worktrees, effort config and state, serve daemon, HTTP bridge, and browser context. One Chromium process is reused. The service uses a fake Rex executable and its fake FIFO peer. A fake supervisor answers status over the same Unix socket protocol that the CLI uses. There are no Git remotes or real harness turns. The fixture shuts down its processes and removes its temporary files.

Cold means the first immediate submission in that environment after the dashboard and preflight are ready. Warm means the next immediate submission in the same page, bridge, service and checkout fixture. Both start a new Node CLI, both create a fresh worktree, and the warm run also has one more live fixture block. Neither term implies OS cache eviction. Queue, denial and failure follow those two submissions in each cycle.

The browser uses its own clock from the form's submit event to the first animation frame in which the corresponding toast or board row has visible DOM. This excludes form entry, preflight, initial board load and Playwright polling after the mark. Row timing records DOM presence even if the row is below the viewport. The HTTP column uses Chromium's request start to response end. The denied form is already blocked by preflight. Its timing is a separate direct HTTP submission from the runner using the same request the UI refused. The trace run is separate from timing. It counts each distinct PID that successfully executes an image in the launch CLI tree, including the CLI itself. Git helpers count with Git. The resident service, its independent work, browser, and Rex-spawned supervisor or harness processes are outside that tree. The browser trace separately counts CLI entry-point invocations by the bridge.

## Measured

### Outcomes and processes

One traced standalone CLI run per outcome with the bridge's arguments. Output columns identify which stream contained the result. Process totals include the CLI process.

| Case | Exit | Stdout | Stderr | CLI / Rex / Git / Perl | Total |
| --- | ---: | --- | --- | --- | ---: |
| Immediate worktree launch | 0 | `repo/Cold block:<id>` | Empty | 1 / 15 / 9 / 4 | 29 |
| Waiting for an unaccepted predecessor | 0 | `queued Queued after Predecessor: it starts in its checkout once rex-effort accept Predecessor` | Empty | 1 / 5 / 1 / 3 | 10 |
| Protected main checkout | 1 | Empty | `Checkout policy automatic refuses this burst: <checkout> is protected…` | 1 / 5 / 3 / 1 | 10 |
| Supervisor reports that the harness exited | 1 | Empty | `Failed exited right after starting; run it by hand to see why:` followed by the command | 1 / 9 / 13 / 2 | 25 |

The immediate path created and labeled one block per submission, saved the brief and exact base commit, and logged the burst. The queued case persisted one waiting entry and logged it without creating a block or worktree. The denied form showed the protected-checkout explanation and submitted no mutation. A deliberate HTTP submission of the same request returned 500, and the launch created no brief, block or worktree. The simulated harness failure returned 500 and left its error and task in the dialog. The CLI closed the block and removed the unmodified worktree and branch. Its brief remained on disk and no burst action was logged.

On the EFT-114 revision, the traced browser batch launched five mutation CLI processes for five HTTP mutations across two immediate launches, one queued launch, one forced denial and one failure. The same batch ran 12 preflight CLI processes across the form interactions and 4 other CLI entry-point invocations. The number of preflight requests depends on the edits and reloads during a run. EFT-118 updates the same fixture to assert zero preflight CLI processes on a supported host. EFT-121 also asserts zero intermediary launch CLI processes on a supporting host.

### Timing

December 12, 2026. Debian 13 x86-64 Cloud VM, Linux 6.18.64, AMD EPYC 9V45, five visible logical CPUs with a four-CPU quota and 16 GiB memory limit. Node 24.22.3, Git 2.56.1, Chromium 156.0.8078.79, and the production-mode browser build of Effort 0.1.3 from main at `5e8ca9d773a2da7e780ddc2e8a4b510644b6cd28`.

Ten untraced browser cycles, one observation per outcome in each cycle. All table values are median / p90 in milliseconds, with p90 computed by nearest rank. Timings include the real Git and bridge paths but use simulated Rex and supervisor replies.

| Case | HTTP response | Toast | Block or queue row |
| --- | ---: | ---: | ---: |
| Immediate, first submission | 3,576 / 3,602 | 3,608 / 3,647 | 394 / 432 |
| Immediate, next submission | 3,571 / 3,600 | 3,614 / 3,638 | 398 / 420 |
| Queued | 279 / 303 | 307 / 328 | 754 / 789 |
| Denied, forced HTTP request | 289 / 297 | — | — |
| Failed after block creation | 1,417 / 1,430 | 1,454 / 1,493 | — |

The block row preceded the success toast in 20 of 20 immediate samples, by a median of 3,211 ms. The queue row followed its toast in 9 of 10 queued samples, by a median of 417 ms.

The production build and TypeScript typecheck passed. The TypeScript suite reported 758 passed and seven skipped. The Python suite passed all 23 tests. The standalone CLI trace and browser checks also passed.

## Observations and follow-up measurements

- The board and toast report different points in the launch. Keep both timestamps in the before-and-after comparison. A Rex block can appear in the board during settlement, including one the launch later closes.
- A preflight refusal prevents normal submit. A forced launch request still goes through checkout policy and is rejected. Preserve both checks when moving the boundary.
- Repeat on a Mac with native Electron IPC, a real Rex session and an actual harness. Record checkout fetch and bootstrap time, native Rex and harness process counts, and the interval from terminal creation to harness readiness. The existing runtime smoke test uses a private real Rex server and a stub harness. Use a separate run with a signed-in harness to measure provider startup. [check-runtime.mjs](../mac-app/scripts/check-runtime.mjs)

## Hypothesis to test

Removing the intermediary CLI may have a smaller effect on immediate toast latency than on queue submission latency. The immediate fixture waits through three one-second settlement passes, and the queue fixture returns after persistence and an eligibility check. Time the settlement and dispatch stages separately in the follow-up comparison.

## Recovery verification

Run `node --test mac-app/src/engine/burstReceipts.test.ts` for boundary tests using real Git and scripted Rex and Codex peers. The tests kill the launch process immediately before and after Git creates a worktree, and restart the engine after Codex returns its thread ID but before Rex creates the window. The recorded checkout gives an operator a destination to inspect. Lookup returns an uncertain result until it can tie a completed launch to the exact request ID. The tests also confirm that missing Rex create and close replies preserve the checkout and prepared thread.

Run `node mac-app/scripts/burst-launch.test.mjs --recovery` from the repository root. The fixture uses a private service socket, a temporary Git checkout, a scripted Rex peer and a stub harness. It disconnects the initiating client, kills and restarts the engine after Rex creates the exact recorded block, drops a Rex create reply, and tries an unavailable remote host. It also injects checkout and harness failures.

The Linux fixture observed one successful launch after the initiating client exited. The engine restart and the lost Rex reply returned `uncertain`. After restart, an exact Rex block observation was available without claiming harness readiness. Both injected failures returned `failed`, and retries of the two ambiguous requests created zero duplicate blocks. The remote host returned HTTP 500 while local receipt lookup remained available. These results exercise the browser bridge and service protocol with scripted peers.

After a production build, run `CHROMIUM_PATH=/path/to/chromium node mac-app/scripts/burst-launch.test.mjs --client-recovery` to check renderer recovery. The fixture drops the browser's launch reply and uses **Check request** on the reloaded effort dashboard while the Board request fails. It also checks that an uncertain request survives closing the dialog, can be looked up when the effort shows **Session gone**, and is only cleared on the device after explicit dismissal.

## File storage upgrade and rollback drill

Use the candidate checkout as the working directory and install dependencies in both checkouts. The pinned previous revision includes Milestone 3 and understands the work round and receipt formats used in the fixture.

```sh
previous_checkout=$(mktemp -d)
git worktree add --detach "$previous_checkout" afa5078f2ac229ee97df89135166f71fedad9d6a
pnpm --dir "$previous_checkout/mac-app" install --frozen-lockfile
pnpm --dir mac-app install --frozen-lockfile
node mac-app/scripts/burst-launch.test.mjs --file-recovery-from="$previous_checkout"
git worktree remove "$previous_checkout"
```

The previous engine starts a burst and queues two successors in a disposable effort with an archived predecessor, a saved transcript, a stale verdict, and both generations of the audit log. The fixture removes the later journal metadata from one v1 receipt to exercise the older format. It brings down the previous engine and kills the first candidate writer after it writes a complete replacement `state.json` and before it renames that replacement into place. A fixture-only preload identifies that boundary. The original file and the other durable files still match their pre-interruption bytes.

The candidate engine reopens the same data, resumes the reorder, and creates an active burst and a queued successor. The fixture reinstates the previous executable with the latest files still in place. It compares those bytes and checks the identities of queued requests, verdicts, work rounds, recorded receipts, Git worktrees and Rex blocks. Replaying the new launch's request ID still produces one block. The previous executable can reorder the new queue entry and append an audit event while keeping the bursts and receipts.

The Linux run with Node 24 and Git 2.56.1 compared 12 files byte for byte across rollback. It preserved three queued entries, five receipts and seven audit records. A reorder after rollback added the eighth audit record. The fixture observed zero duplicate blocks.

The drill uses real Git and scripted Rex peers. The fault injection models a killed process at the state file's rename boundary. A power failure or interruption between separate file updates needs separate evidence. [Signed macOS upgrade rehearsal](macos-release.md#rehearse-a-signed-upgrade-before-public-release).
## Verify visibility incidents

After building the app, run `CHROMIUM_PATH=/path/to/chromium node mac-app/scripts/burst-launch.test.mjs --confirmation`.
The fixture drops a real host Board update, verifies one incident, and lets the automatic Board read confirm the exact launch.
It also holds a successful queue reply past the incident threshold and hides a success notification to exercise the separate feedback outcome.
The test cancels a queued request before its row appears and checks that the resulting unknown outcome raises zero incidents.

The detector covers dashboard submissions while the document is visible and focused. It waits for a positive typed host
receipt, then allows five seconds for an exact Board row and tracks the success toast separately. A row must be committed
in the dashboard and available by scrolling. For a missing queue row, a bounded receipt lookup can establish that the
burst already became a block or that the host no longer confirms its queue entry. A stale-view incident triggers one scoped Board refresh, and matching
display within the following 30 seconds records recovery under the same synthetic correlation. Navigation,
backgrounding and suspended timer samples end the observation. An absent typed receipt leaves the UI outcome unknown.
Desktop timing records are local to the desktop state directory. Browser timing records stay with the browser origin.
