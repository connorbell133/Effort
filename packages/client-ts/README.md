# @effort/client-ts

A client for an existing Effort v1 engine. The root ESM entry uses web APIs
and has no dependencies. The Node subpath connects to a Unix socket supplied
by the caller. Neither entry starts a daemon or reads local configuration.

```ts
import { createClient } from "@effort/client-ts";
import { socketTransport } from "@effort/client-ts/node";

const client = createClient({
  connect: socketTransport(path),
  onState(up) {
    if (up) void client.requestEngine("board", { effort: "Fixture" }).then(render, showError);
  },
});
client.start();
// Call client.stop() when finished.
```

For a browser, supply a transport to an authorized bridge. The factory receives
`{ line, closed }` and returns `{ write, close }`. Deliver one decoded JSON
line per callback after the factory returns. Writes include a trailing newline.
Report a lost connection with `closed()`. The client reconnects and negotiates
again. A reconnect never replays pending calls.

`ready(op)` checks link availability. Discovery on first request checks the
peer's advertised capabilities. An identified host can answer
`operation.lookup` while Rex is down. The third request argument is an
optional AbortSignal. The fourth accepts `timeoutMs` for the operation and
a W3C `traceparent` forwarded only to an advertising peer. Discovery uses the
client timeout (default 30 seconds). A burst uses 125 seconds unless overridden
per request. Cancellation before dispatch leaves shared discovery intact.
After dispatch the client awaits a reply or reports failure.

Check `canUseLegacyPath(error)` before choosing a compatibility path.
An `EngineError` with `afterDispatch` must never trigger another launch.
Use the original effort and requestId with `operation.lookup` to investigate.

All v1 names are available. Board and lookup have typed DTOs and local
parameter checks against the portable examples. Board row contents remain
opaque. Other operations without a typed contract use object parameters and
unknown results. The peer validates operation semantics. The client checks
response envelopes and trusts the peer's result payloads.

## Development

From this directory use Node 24 and pnpm 10. Run `pnpm install --frozen-lockfile`
and `pnpm test`. Tests read protocol fixtures from the checkout and install
the packed SDK offline into a blank project. Run `pnpm pack` to produce a
standalone tarball. Install that file with `npm install ./effort-client-ts-0.1.0.tgz`.

## Scoped configuration

Use `configuration(client)` on a trusted local connection. The returned
`set`, `patch`, `unset`, `updateProject`, `readPrompt`, `writePrompt` and
`appendNote` methods take the corresponding v1 parameters and an optional
abort signal. For example, call `edits.set({ scope: { kind: "effort", effort: "Demo" }, key: "theme", value: "light" })`.
Keep the same request ID with the exact note text if explicitly recovering
a lost append reply against the same effort. No automatic retry occurs.

Board clients can use `createBoardCache()` to keep observations scoped by host and effort. Pass the source host from authenticated routing to `snapshot` and `patch`. A `refresh` disposition asks the caller to fetch only that scope. The previous board stays available while the refresh runs. A streamed replacement follows revision ordering. A reconnected snapshot can establish a new daemon epoch.

Use `client.subscribe({ onPatch, onEvent, onConnectionState })` to observe updates and release the subscription when its consumer closes. `connectionState()` distinguishes a recognized engine with Rex down from a lost engine connection. Request readiness and explicit receipt lookup work independently of view updates.
