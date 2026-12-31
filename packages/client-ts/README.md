# @effort/client-ts

A client for an Effort v1 engine. The root ESM entry uses web APIs
and has no dependencies. The `@effort/client-ts/node` entry provides direct
Unix socket attachment. Use `@effort/client-ts/node/launcher` for executable
startup.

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
An `unsupported_operation` refusal carries the refused `operation` and the
owner's `ownerImplementation`, so a client can name both in its message.
An `EngineError` with `afterDispatch` must never trigger another launch.
Use the original effort and requestId with `operation.lookup` to investigate.

The SDK validates every negotiated v1 operation result, reply envelope and
incoming event against the published wire schemas. The browser entry and
the Node socket entry use the same validation. Unversioned owners retain
the documented legacy capability set and wire shapes.

A malformed read result rejects with an `EngineContractError` that names
the operation. A malformed reply to a dispatched write leaves its outcome
uncertain. An `EngineRecoveryError` preserves the original parameters and
contains the contract error as its cause. Use its recovery guidance to
inspect the original request.

Pass `onDiagnostic` to `createClient()` to observe dropped malformed input.
The callback receives a frame category and a safe message. Invalid events,
Board patches and progress never reach their subscribers.

## Starting and attaching to an engine from Node

Call `ensureEngineReady({ executable: "/opt/effort/another engine" })` from
`@effort/client-ts/node/launcher` before connecting a client that may start
a local owner. Pass the owner's socket path separately to `socketTransport(path)`
from `@effort/client-ts/node`.
Use `socketTransport(path)` on its own to connect without launching a
process. The caller supplies the socket path and any installation-specific
environment needed to put the executable and client on the same socket.

The launcher uses the first applicable choice.

1. An explicit `executable` is an absolute path or a command name on PATH.
   The launcher invokes it directly, passing every argument separately.
2. A caller with a bundled Node engine can pass `bundledNode: { entry }`.
   This runs the absolute entry path using `process.execPath` or the supplied
   `runtime`. An Electron host using its own runtime gets
   `ELECTRON_RUN_AS_NODE=1`. A caller can set `electron` explicitly for a
   different runtime.
3. With neither option, the launcher invokes `rex-effort-engine` on PATH.

Pass `env` to supply the child environment, or omit it to inherit the
caller's environment. The launcher leaves installation layout and overrides
to the caller. It selects one invocation and propagates its failure.
`engineInvocation(args, options)` exposes the same selection as
`{ file, args, env }` for callers that manage process execution themselves.

An executable implements `serve --connect` as a UTF-8 JSON-lines relay over
stdin and stdout. It attaches to the local owner or starts one through the
owner lease, with concurrent starters converging on the same owner.
`mode: "connect-only"` uses `serve --connect-only` and requires an existing
owner. The owner must outlive the relay. Diagnostics go to stderr.

`ensureEngineReady` waits up to `timeoutMs` (default 10 seconds) for the
existing link greeting, with `engine: "typescript"` and `link: "up"` or
`"down"`. The engine tag identifies the wire dialect. Either link state
indicates an attached owner, and SDK request negotiation still checks
operation availability. The probe rejects on spawn failure, early relay
exit, timeout or abort via `signal`. It closes its own relay before
returning in every case. An owner started during the probe can stay running.

Use `startEngineRelay(options)` for a long-lived stdio connection. It
returns the child with piped stdin and stdout and inherited stderr; pass
`stderr: "pipe"` to read the relay's diagnostics yourself. A relay that
exits with code 75 found a stuck engine: a process holds the engine lease,
never listens and could not be stopped, or an engine of any version accepts
connections and does not answer. Its last stderr line says which. Code 78
is an older service, or a damaged engine installation. An engine that
closes before it answers is an ordinary failure, code 1.
Handle the child's error and close events, wait for the greeting and
end stdin when detaching. To interrupt a stalled relay, terminate only
that child. Closing the relay or a direct socket client leaves the owner
running. Owner shutdown is handled by the engine or its service manager.
TypeScript consumers of the launcher use `@types/node`.

## Development

From this directory use Node 24 and pnpm 10. Run `pnpm install --frozen-lockfile`
and `pnpm test`. Tests read protocol fixtures from the checkout and install
the packed SDK offline into a blank project. Run `pnpm pack` to produce a
standalone tarball. Install that file with `npm install ./effort-client-ts-0.1.0.tgz`.

Board clients can use `createBoardCache()` to keep observations scoped by host and effort. Pass the source host from authenticated routing to `snapshot` and `patch`. A `refresh` disposition asks the caller to fetch only that scope. The previous board stays available while the refresh runs. A streamed replacement follows revision ordering. A reconnected snapshot can establish a new daemon epoch.

Use `client.subscribe({ onPatch, onEvent, onConnectionState })` to observe updates and release the subscription when its consumer closes. `connectionState()` distinguishes a recognized engine with Rex down from a lost engine connection. Request readiness and explicit receipt lookup work independently of view updates.

## Scoped configuration

Use `configuration(client)` on a trusted local connection. The returned
`set`, `patch`, `unset`, `updateProject`, `readPrompt`, `writePrompt` and
`appendNote` methods take the corresponding v1 parameters and an optional
abort signal. For example, call `edits.set({ scope: { kind: "effort", effort: "Demo" }, key: "theme", value: "light" })`.
Keep the same request ID with the exact note text if explicitly recovering
a lost append reply against the same effort. No automatic retry occurs.
