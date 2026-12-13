# Effort Core on Node

Effort Core owns the service, execution state, recovery, harnesses, and Rex and Git integration. Client packages use the engine's versioned socket boundary. The checkout's `bin/rex-effort` still provides the existing command syntax and the optional browser bridge. The artifact provides a separate engine executable for the daemon, relay, and private helpers.

Run from the repository root using Node 24 and pnpm 10.26.2.

~~~sh
pnpm --dir engine/node install --frozen-lockfile
pnpm --dir engine/node typecheck
pnpm --dir engine/node test
pnpm --dir engine/node build
pnpm --dir engine/node smoke
engine/node/dist/bin/rex-effort-engine serve --daemon
~~~

## Running the artifact

For a separate engine installation, run `pnpm --dir engine/node build --engine-only`. The engine-only build needs the engine sources and the declared Rex, skill and hook resources. It ships the same daemon, relay and private helpers. The standard build also ships the compatibility CLI and its shell for existing distributions.

Move the full `engine/node/dist/` directory to its installation location. `engine-artifact.json` lists its executables, required Node version, and runtime resources. The executable requires Node 24 or newer, Git, Perl and a Rex installation for live sessions. It resolves its files relative to the artifact, including its production dependencies, starter defaults and prompts, Lua, and harness and checkout resources. It does not need app packages, a renderer build, or a repository checkout at runtime.

Run `bin/rex-effort-engine serve --daemon` to own the service or `bin/rex-effort-engine serve --connect` to relay over stdin and stdout. The relay detects the existing service at the normal Effort state path and starts the private daemon entry point when needed. Use `serve --connect-only` to attach without starting a service. The Node lifecycle adapter also offers an offline mode that skips discovery and a local start mode for callers that explicitly opt in. A remote target never starts a local process. `REX_EFFORT_HOME` and `REX_EFFORT_STATE` keep their existing meanings. The desktop ships this artifact at `Resources/engine/node`.

The private `transcript` and `touched` helpers consume the harness's existing stdin payloads. `supervise` and `guard` also support the existing private arguments. Legacy installed launchers, the artifact's `bin/rex-effort`, and direct helper paths remain usable. The public CLI still supplies its existing commands and optional HTTP bridge.

The smoke test copies either artifact away from the checkout, checks and removes the compatibility executable when present, negotiates with the running daemon, and uses a scripted Rex peer and real Git to launch and settle work. [Wire contract](../protocol/README.md)
