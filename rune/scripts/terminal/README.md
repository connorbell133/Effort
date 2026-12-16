# Local Rex terminal prototype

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

Use the same stage for both clients and run them one at a time. `stage.sh` starts a private Effort owner with a new config and state directory and creates a detached, deterministic Rex fixture worker. The two comparison drivers read the same exact worker. The baseline uses the desktop renderer built with `pnpm --dir apps/desktop build`. Point `RUNE_TERMINAL_ELECTRON` at a matching Electron executable if the dependency install skipped its binary download. The live copy check uses the macOS pasteboard.

```sh
stage=$(bash rune/scripts/terminal/stage.sh '/Applications/Effort.app/Contents/Resources/engine/node/bin/rex-effort-engine')
source "$stage/env.sh"
node rune/scripts/terminal/compare.mjs rune "$stage/evidence" | tee "$stage/rune.jsonl"
node rune/scripts/terminal/compare.mjs electron "$stage/evidence" | tee "$stage/electron.jsonl"
```

The commands exercise restored versus explicit focus, a full-screen worker, wide and combined Unicode, keyboard echo, bracketed paste, Ctrl-C, drag/copy, focused resize, scrollback and the Chat switch. They retain screenshots, geometry, timings and owner requests. For the recorded run set `RUNE_TERMINAL_RECORD=1` on both comparison commands and use a separate evidence directory. This keeps recording CPU outside the idle samples. For headed manual replay source the same stage and run `rune/target/debug/examples/rex-terminal`. Set `RUNE_TERMINAL_RESTORE=1` to open a saved Terminal view without automatic input focus. Run `bash "$stage/cleanup.sh"` to stop the stage's owner and close its Rex session after both clients have exited.

## Attachment follow-up

EFT-358 needs a per-open identity separate from the block. Reconfirm the current target on reconnect or refresh and restore a fresh snapshot before accepting input. Keep the transport's grid ownership and revision/through fences and discard input for retired views. Late success, failure, close and resize must stay scoped to their original open. Preserve ordered snapshot/output/grid processing and fail explicitly on overflow. An unconfirmed paste must never be replayed. Test session, host and A → B → A transitions under delayed replies. Compare the captured full-screen harness at the same grid, terminal viewport, scale and input state before evaluating parity or broadening the port.
