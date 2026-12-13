# Effort Core on Node

Effort Core owns the service, execution state, recovery, harnesses, and Rex and Git integration. Client packages use the engine's versioned socket boundary. The checkout's `bin/rex-effort` still provides the existing command syntax and the optional browser bridge. The artifact's entry point runs engine commands and the daemon.

Run from the repository root using Node 24 and pnpm 10.26.2.

~~~sh
pnpm --dir engine/node install --frozen-lockfile
pnpm --dir engine/node typecheck
pnpm --dir engine/node test
pnpm --dir engine/node build
pnpm --dir engine/node smoke
engine/node/dist/bin/rex-effort serve --daemon
~~~

The artifact under `engine/node/dist/` contains runtime code, locked production dependencies, defaults, Lua, and the resources used by launch and checkout helpers. The smoke test copies that artifact out of the checkout before starting it. Desktop packaging uses the same build and includes it at `Resources/engine/node`. [Wire contract](../protocol/README.md)
