# Effort for Rune

This standalone development shell lives in one Cargo package. Rune launches its native window or replays headless input using the same application state and view.

## Run on Apple Silicon

Use an Apple Silicon Mac with Xcode Command Line Tools (`xcode-select --install` if needed) and [rustup](https://rustup.rs/). From a fresh Effort checkout, run:

```sh
cd rune
cargo run --locked
```

A window titled **Effort** opens. Press Tab to focus **Build details**, then Return to open it.

Run Cargo commands from `rune/` so rustup reads the pinned toolchain. The first build downloads the Rust toolchain, Rune, and other locked dependencies. Cargo resolves Rune's workspace companion crates from the same Git revision as the direct dependency.

## Check the shell

From `rune/`, run the same checks as the Apple Silicon CI job:

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
bash scripts/headless-smoke.sh
```

The smoke script uses Bash and Python 3. It runs the executable with Rune's CPU headless renderer, drives Tab and Enter through Rune's scripting CLI, and inspects the element tree for keyboard focus and the opened details. The navigation fixture lives under `tests/fixtures/rune/navigation/` for the subsequent sidebar and conversation checks.
