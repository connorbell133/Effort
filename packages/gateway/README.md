# Effort HTTP gateway

The Node 24 executable serves the web renderer and authenticated named HTTP and SSE routes for an existing Effort Core socket. The process listens on loopback. It connects to an already running engine and closes only its own connections on shutdown.

Build and pack the SDK and gateway. Install both tarballs together while the SDK is distributed alongside this package. The gateway does not require Electron or a desktop checkout.

```sh
pnpm --dir packages/client-ts install --frozen-lockfile
npm pack ./packages/client-ts --pack-destination /path/to/artifacts
npm pack ./packages/gateway --pack-destination /path/to/artifacts
npm install --prefix /path/to/gateway /path/to/artifacts/effort-client-ts-*.tgz /path/to/artifacts/effort-gateway-*.tgz
```

Desktop clients import the routing and HTTP primitives from `@effort/gateway` and `@effort/gateway/node`. These entries are available in the gateway tarball.

Supply the engine socket and a web build from any directory. Without an asset path the gateway serves the bridge routes and event stream. It uses the same password file and `REX_EFFORT_BRIDGE_PASSWORD` precedence as the desktop bridge.

```sh
/path/to/gateway/node_modules/.bin/rex-effort-gateway --password show
/path/to/gateway/node_modules/.bin/rex-effort-gateway --socket /path/to/serve.sock --web-root /path/to/web/dist --port 5199
```

Set `REX_EFFORT_GATEWAY_ENTRY` to the installed `bin/rex-effort-gateway.mjs` to route `rex-effort serve --http` and `rex-effort serve --password` from either the desktop CLI or the standalone distribution's compatibility CLI to the artifact. Configure its paths through `REX_EFFORT_ENGINE_SOCKET` and `REX_EFFORT_WEB_ROOT`. The desktop CLI selects the gateway packaged beside it.

The standalone gateway attaches to an existing owner by default. Pass `--engine-executable /absolute/engine` or use a command on PATH to enable startup through the SDK launcher. `REX_EFFORT_ENGINE_EXECUTABLE` also enables startup when no socket was explicitly selected. The executable receives `serve --connect` and the chosen socket path in `REX_EFFORT_ENGINE_SOCKET`. The gateway keeps its relay while serving HTTP and leaves the owner running on exit. The compatibility option `--engine /absolute/node-entry` runs a Node script and uses the default socket in the gateway's state directory.

On macOS, use `rex-effort serve --http --install` with the gateway selected, or `rex-effort-gateway --install` with the same socket, port, web and engine selection. The existing `com.rex-effort.bridge` job retains those arguments, Effort home and state directory. It uses `dev-env` when the Effort home contains `.env.onepass`. Configure persistent authentication through the existing password file or credential runner. `--uninstall` removes the bridge job and keeps the engine running.

Peer discovery reports the Effort host release baked into the build. A standalone pack uses `effortHostRelease` from the gateway package manifest. When packaging for a specific Effort release, set `EFFORT_GATEWAY_HOST_RELEASE` to that release version when running `npm pack`. The gateway reports its own npm version as `artifactVersion`.

The independent gateway advertises named browser operations for Board and effort views, typed bursts and receipt lookup, message sending, scoped history, settings, notes, confirmed cleanup, and local project provisioning. Availability also depends on the connected engine and the target host. Gateway peers refuse an operation missing from the peer's published methods. For a burst without an acknowledgement, use the returned original request ID to inspect its receipt on the same host before deciding whether to try again.

The desktop bridge provides native controls, terminal approvals and keys, review actions, host administration, attachments, and dictation. Unknown gateway routes return HTTP 404. The gateway reads its configured host connections, routing credentials, and browser sign-in password. Engine-owned data goes through SDK operations.

## Provisioning recovery

The gateway keeps setup requests under `gateway-setup` in its configured Effort state directory, scoped to the engine socket. It records the request ID and hashes of the selection and prepared inputs before asking the owner to create an effort, register a Rex session, or open a project lead.

When setup has an uncertain outcome, submitting the same selection checks the owner’s original receipt. A missing or pending receipt keeps the request unresolved. Browser API clients that supply a request ID keep that ID on the wire. After a lost reply, the gateway needs an owner receipt confirming those prepared inputs before it can resume a browser-supplied ID. Check the Board if the gateway cannot confirm recovery.

## Verify an isolated build

To reproduce the isolated web build and gateway verification after installing and building the engine, run:

```sh
staged_web="$(mktemp -d)"
node apps/web/scripts/build-isolated.mjs "$staged_web"
EFFORT_TEST_WEB_STAGE_ROOT="$staged_web" CHROMIUM_PATH=/path/to/chromium \
  node --test packages/gateway/test/installed.test.mjs
```

The fixture installs gateway and SDK tarballs apart from the engine, then serves the staged assets to Chromium. It exercises browser sign-in, the built Board, a burst and its event updates, remote recovery, and engine lookup after gateway exit. Rex replies are scripted.
