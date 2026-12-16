# Effort for Rune

This standalone development shell lives in one Cargo package. Rune launches its native window or replays headless input using the same application state and view.

## Run on Apple Silicon

Use an Apple Silicon Mac with Xcode Command Line Tools (`xcode-select --install` if needed) and [rustup](https://rustup.rs/). From a fresh Effort checkout, run:

```sh
cd rune
cargo run --locked
```

A window titled **Effort** opens with the sidebar and conversation, filled from the shared navigation fixture (`tests/fixtures/rune/navigation/worker-navigation.json`). Press Tab to reach the sidebar, Up and Down to move between sessions and workers on every host, and Return to open one. Drafts and transcript scroll positions stay with each worker on its own host. This build has no engine: Send, Sweep, Archive effort and Make this an effort are shown with their targets but are unavailable, so nothing is ever sent.

Run Cargo commands from `rune/` so rustup reads the pinned toolchain. The first build downloads the Rust toolchain, Rune, and other locked dependencies. Cargo resolves Rune's workspace companion crates from the same Git revision as the direct dependency.

## Check the shell

From `rune/`, run the same checks as the Apple Silicon CI job:

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
bash scripts/headless-smoke.sh
```

The smoke script uses Bash and Python 3. It runs the executable with Rune's CPU headless renderer in the `observed` scene (the fixture's board observations applied: a worker inserted above Local B and more output). It drives the keyboard through Rune's scripting CLI: Tab and Down to Local B, Return, a typed draft, then each Worker B by its host-qualified ID. It then checks the accessibility tree: Studio's composer is empty, and Local B's draft and transcript come back. `cargo test` replays every step of the fixture through the real window state, view and key routing, and checks transcript scroll restoration per host.

## Inspect the shell as an agent

Run `cargo run --locked -- --tree /tmp/effort-rune-tree.json` to export the headless tree. Every row, region and control in the `accessibility` tree has a stable key made of its purpose and the engine's IDs, `purpose:host:session[:worker]`. Each ID is percent-encoded (`%`, `:` and `/`), so namesakes on different hosts and IDs that contain separators never share a key:

| Key | Role | What it is |
| --- | --- | --- |
| `session:HOST:SESSION` | `list-box-option` | Sidebar row that opens a session |
| `worker:HOST:SESSION:WORKER` | `list-box-option` | Sidebar row that opens a worker's conversation |
| `transcript:HOST:SESSION:WORKER` | `log` | The worker's transcript, one `message:…:N` label per line |
| `composer:HOST:SESSION:WORKER` | `multiline-text-input` | The draft for that worker on that host |
| `send:…`, `sweep:HOST:SESSION`, `archive-effort:…`, `make-effort:…` | `button` | Actions, disabled in this build (only `focus`) |
| `conversation-status` | `status` | The worker's state, or a link error such as `host-not-found` |

Names stay short (**Worker B**). Descriptions say what a control does and to which worker, session and host, for example “Open the conversation with Worker B (worker b) in Atlas on host studio. Status: working.” Rows report `selected` and `focused`, so an agent can focus a row by key, press Return, and confirm where the window went.
