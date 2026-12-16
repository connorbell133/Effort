# Worker navigation fixture

[worker-navigation.json](worker-navigation.json) is a versioned action-and-observation trace. The inputs and expected outcomes use Effort concepts that can be decoded in Rust or TypeScript.

- `hosts` is the configured host inventory. `unavailable` means the connection exists but cannot answer. A target whose host is absent from the inventory names an unknown connection.
- `sessions` contains the initial observations in sidebar order. A session is keyed by `(host, id)`, and a worker by `(host, session, id)`. Names are display labels. Atlas and Worker B deliberately reuse their IDs on both hosts. The TypeScript adapter adds its own bridge qualification when translating the trace.
- Apply `steps` in order and check each `expect` after the action or observation is visible. `open-worker-by-keyboard` focuses and activates the named worker row. `insert-worker` is a new ordered board observation. `append-output` adds one assistant message to the selected worker's transcript. `edit-draft` changes only the visible composer.
- `selection` identifies the active session or worker. A target with `worker: null` identifies the session itself. `selection: null` leaves the named `unresolvedTarget` without a live selection. `status` is the selected worker's status or the link error; a selected session alone has no worker status.
- Optional expectations apply only where present. `focus: "selected-worker"` means the sidebar row for that worker retains keyboard focus. `workerOrder` is the ordered list of worker IDs for the selected session. `output` is the ordered assistant transcript and `draft` is the visible unsent text. `effortActions` covers effort-only upkeep such as Sweep, Retire and Archive effort. A plain Rex session can offer Make this an effort.
- `outboundCommands` is the number of mutating command dispatches during that step, including attempts whose reply is an error. Portfolio, board and transcript reads and subscription activity are outside that count. Replaying this trace sends no message, starts no Rex session, lead or burst, and changes no effort.

The host and plain-session cases come from the Rune regression plan's wrong-host and wrong-object row and the current renderer's [host-link regression](../../../../apps/desktop/scripts/host-links.test.mjs). Keyboard focus, insertion, streaming output and the namesake switch exercise the plan's first implementation slice.

## Current desktop renderer baseline

Run from the repo root with Node 24, pnpm and a working Chromium executable:

```sh
pnpm --dir packages/ui install --frozen-lockfile
pnpm --dir apps/desktop install --frozen-lockfile
pnpm --dir apps/desktop build
CHROMIUM_PATH=/path/to/chromium node --test packages/ui/scripts/rune-navigation.test.mjs
```

The adapter builds the view through the desktop renderer's regular entry point with a fake preload bridge. It observes real keyboard activation, sidebar focus and selection, displayed transcript, plain-session controls and unresolved links. It rejects and records bridge calls outside the fixture reads. On Effort revision `048023a7141e6343733f60897d38c07ebc203eec`, the replay in Linux headless Chromium ran **10 steps with zero mutating bridge calls** and asserted these two differences from the portable expectations:

- Returning to the local ordinary worker after a host switch shows an empty composer. Studio's composer is also empty. The renderer supplies a persistent draft key only for guarded project leads. [ChatView](../../../../packages/ui/src/components/ChatView.tsx)
- A block link to the configured offline host shows “No effort named” after the board reports `host_unreachable` and the host's portfolio rows disappear. The fixture expects a distinct unavailable-host result. The separate unknown host link shows “No connection named” as expected. Both links leave the conversation empty and dispatch zero mutations. [ChatView](../../../../packages/ui/src/components/ChatView.tsx)

Native macOS focus and scroll, host-qualified scroll restoration, live Rex and relay behavior, out-of-order responses, and terminal attachment are unverified by this replay.
