# Local Rex terminal prototype

The Worker view ships this terminal (EFT-377, `rune/README.md` **Live terminal**). The example includes the window's
`src/terminal/core.rs`, the attachment and grid, through `#[path]`, so the evidence below runs the code the app ships.
The helper reaches the owner named by `RUNE_TERMINAL_OWNER` (a JSON argv, the window's own relay). Without it, it
reaches only the stage's disposable owner. An empty session lets the owner resolve and pin the effort's Rex session.

The `rex-terminal` Cargo example uses Rune to paint a terminal grid and route input. Its Node helper uses the shipping client SDK to verify the exact local effort, Rex session and block. It then uses the shipping Rex WebSocket transport and `@gespenst/core` Ghostty WASM to restore snapshots, parse output, encode input and manage scrollback and selection. It sends bounded input and latest renderable viewport updates over child-process pipes. The example has its own entry point, so the experiment can be run independently of the Board and the background inspector.

## Rendering decision

| Approach | Fit for this experiment |
| --- | --- |
| Rune draws Ghostty cells with headless Gespenst | Keeps the Electron emulator, Rex snapshot format and input encoder as controls in the experiment. Rune owns terminal geometry, focus, accessibility and rendering. The development helper adds a Node process, JSON serialization and whole-viewport updates. Its rows use Menlo advances and position non-ASCII graphemes from Ghostty's cell coordinates. |
| Native libghostty-vt and a Rune surface | Promising way to remove the development sidecar. It requires a pinned Ghostty C ABI that can restore this Rex snapshot, a Rust binding, macOS packaging and a tested glyph/input/clipboard integration. Compare the exact snapshot and output against the WASM baseline before changing the backend. |
| Reuse Gespenst's web renderer in an embedded view | Reuses the browser renderer and can retain its input and accessibility implementation. An embedded browser would add focus traversal, IME, clipboard, host-view composition and dual-tree testing work. A generic VT emulator or a captured text surface has no reader for the Rex snapshot format. |

The prototype paints default and explicit colors, bold text, selection and a simple cursor. The focused slice covers straight text and a few navigation keys. Native IME composition, complete key and mouse protocol coverage, styled cursor and text attributes, and large-grid or sustained-output optimization need separate evidence. The comparison commands sample aggregate process-tree RSS and `ps` CPU, along with time from automation input to observed echo or scroll. RSS may count shared pages more than once and the echo time includes automation and observation overhead.

## Build and check

Run from the repo root with Node 24 and the Rust toolchain pinned in `rune/rust-toolchain.toml`.

```sh
pnpm --dir packages/client-ts install --frozen-lockfile
pnpm --dir packages/ui install --frozen-lockfile
pnpm --dir apps/desktop install --frozen-lockfile
pnpm --dir packages/client-ts build
node --test rune/scripts/terminal/bridge.test.mjs
(cd rune && cargo build --locked --example rex-terminal)
```

Run the normal Rune format, lint, tests and headless smoke in `rune/`. The test for the example can also be run with `cargo test --locked --example rex-terminal`. The bridge tests cover the exact Ghostty runtime through serialization, wide-cell positioning, Ctrl-C encoding, bracketed paste, selection and scrollback. A host other than `local` is rejected before starting a relay. The shipped remote desktop surface continues to use capture and capability-gated navigation, and the browser uses the capture surface.

## Compare on an isolated Mac slot

Use the same stage for both clients and run them one at a time. `stage.sh` starts a private Effort owner with a new config and state directory and creates a detached, deterministic Rex fixture worker. The two comparison drivers read the same exact worker. Build the owner with `pnpm --dir engine/node build` and the baseline renderer with `pnpm --dir apps/desktop build`. Point `RUNE_TERMINAL_ELECTRON` at a matching Electron executable if the dependency install skipped its binary download. The live copy check uses the macOS pasteboard.

```sh
stage=$(bash rune/scripts/terminal/stage.sh "$PWD/engine/node/dist/bin/rex-effort-engine")
source "$stage/env.sh"
node rune/scripts/terminal/compare.mjs rune "$stage/evidence" | tee "$stage/rune.jsonl"
node rune/scripts/terminal/compare.mjs electron "$stage/evidence" | tee "$stage/electron.jsonl"
```

The commands exercise restored versus explicit focus, a full-screen worker, wide and combined Unicode, keyboard echo, bracketed paste, Ctrl-C, drag/copy, focused resize, scrollback and the Chat switch. They retain screenshots, geometry, timings and owner requests. For the recorded run set `RUNE_TERMINAL_RECORD=1` on both comparison commands and use a separate evidence directory. This keeps recording CPU outside the idle samples. For headed manual replay source the same stage and run `rune/target/debug/examples/rex-terminal`. Set `RUNE_TERMINAL_RESTORE=1` to open a saved Terminal view without automatic input focus. Run `bash "$stage/cleanup.sh"` to stop the stage's owner and close its Rex session after both clients have exited.

## Attachment lifecycle

Every Terminal open starts a new helper with a unique token and the exact local host, effort, Rex session and block.
The owner must verify all four fields before the helper starts the direct Rex stream. Rune accepts the frame only
after the helper verifies the binding and restores the new snapshot and any ordered packets covered by the initial
size response. Commands, frame and clipboard events carry the token. Chat retires the helper and its pipes.
Restored Terminal keeps focus where it was. Native disconnect and overflow discard the view and queued input.
Activate the selected **Terminal** tab to authorize a fresh attachment to the same target. A paste with an uncertain
acknowledgement is discarded locally and is never replayed. A write already dispatched can have reached its original Rex worker.

The adapter retains the shipping transport’s 16 MiB and 4,096-packet output bounds, grid ownership, packet fence and
single-use resize revision. Rune's command pipe holds up to 32 commands. The helper holds up to 32 queued inputs or
1 MiB of queued input, plus one in-flight write. The helper coalesces viewport updates under pipe backpressure.
Its bounded diagnostic records use the attachment and recipient IDs, input kind, acknowledgement counts, packet
fence, grid ownership, resize revisions and input queue high-water mark. They contain no terminal bytes, clipboard
data, connection tickets or socket paths. Accessibility keys continue to use stable host and Rex resource IDs.

`node --test rune/scripts/terminal/bridge.test.mjs` exercises held authorization and resize replies, interrupted
paste, explicit resync, fresh snapshot gating and signed Rex grid packets. The Cargo example tests check late events
in Rune and exercise the Terminal controls through the same semantic tree used for the native rehearsal.


## Two-worker native proof

Set `RUNE_TERMINAL_STAGE_TWO_WORKERS=1` for `stage.sh` to create a second fixture worker in the same disposable
Rex session. The sourced environment passes both exact targets to the same Rune window. You can also supply
`RUNE_TERMINAL_ALT_EFFORT`, `RUNE_TERMINAL_ALT_SESSION` and `RUNE_TERMINAL_ALT_BLOCK` for an existing second
local target, with an optional `RUNE_TERMINAL_ALT_NAME`. The **Proof workers** tablist appears only for two
distinct local workers. Its tabs use `terminal-worker:<host>:<session>:<block>`. Clicking one visibly selects it,
retires the prior helper and restores a fresh snapshot when Terminal mode is selected. Focus stays on the
selected worker tab. Activate that worker's **Terminal** tab to focus input.

After obtaining the shared Mac slot, source the two-worker stage and run the switching driver in the same window.

```sh
stage=$(RUNE_TERMINAL_STAGE_TWO_WORKERS=1 bash rune/scripts/terminal/stage.sh "$PWD/engine/node/dist/bin/rex-effort-engine")
source "$stage/env.sh"
RUNE_TERMINAL_RECORD=1 node rune/scripts/terminal/compare.mjs switch "$stage/switch" \
  > "$stage/switch.jsonl" 2> "$stage/switch-diagnostics.jsonl"
bash "$stage/cleanup.sh"
```

The driver captures the selected worker, focused terminal and viewport in each A → B → A accessibility tree.
It checks echo counts against both exact Rex blocks, verifies the inactive worker’s grid and saves bounded
attachment diagnostics, screenshots and the recording. The single-worker stage and matched replay still use
the 546 × 498 pt viewport. The switch driver uses that viewport with room for the worker tabs and does
not access the system pasteboard.

## Go/no-go replay (EFT-359)

`decision.mjs` runs one identical sequence in either client against a fresh two-worker stage. Use a new stage for
each client run so both start from the same workload state.

```sh
stage=$(RUNE_TERMINAL_STAGE_TWO_WORKERS=1 bash rune/scripts/terminal/stage.sh "$PWD/engine/node/dist/bin/rex-effort-engine")
source "$stage/env.sh"
node rune/scripts/terminal/decision.mjs rune "$stage/rune" > "$stage/rune/driver.jsonl" 2> "$stage/rune/sidecar.jsonl"
node rune/scripts/terminal/decision.mjs remote "$stage/rune" >> "$stage/rune/driver.jsonl"
bash "$stage/cleanup.sh"
# Stage again, then run `decision.mjs electron` with the same arguments.
```

The sequence is: Chat → Terminal on worker A, idle sampling, 40 echo round trips, three 2,000-line output bursts,
late output on the same worker, a focused resize, a first visit to worker B, late output across a switch, nine
back-to-back worker switches followed by input and a resize, a paste in flight at a switch, an owner stop and
restart followed by a fresh attachment, 20 more switch cycles, Shift+Tab and Chat. `remote` launches Rune for a
peer host and checks that it shows capture and navigation with no input or owner attachment.

Each worker logs the input it receives to `$stage/ledger-<name>.jsonl`. The driver checks those ledgers, Rex's own
capture and `size` call, and the owner's `terminal.attach` journal. The driver doesn't read Electron's tree or
Rune's frames to decide which worker received input. Latency is measured from automation input until the echo
appears in the client's own accessibility tree or DOM. The locked Rune inspector needs neutral F13 events to flush
its tree, so Rune's measurements include that polling. The sidecar emits one `output-queue` record for each drained
transport backlog peak. Electron's matching transport queue sits in its main process and is not observable without
changing the app, so its burst drain time is the only output comparison. Set `RUNE_TERMINAL_RECORD=1` for the
recorded run and keep CPU readings from runs without recording. Set `RUNE_TERMINAL_FRONTMOST` to a helper that
prints the macOS frontmost PID to record foreground focus separately from inspector focus.
