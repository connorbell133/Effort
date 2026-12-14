# Effort HTTP gateway

The Node 24 executable serves the web renderer and authenticated named HTTP and SSE routes for an existing Effort Core socket. The process listens on loopback. It connects to an already running engine and closes only its own connections on shutdown.

Build and pack the SDK and gateway. Install both tarballs together while the SDK is distributed alongside this package. The gateway does not require Electron or a desktop checkout.

```sh
pnpm --dir packages/client-ts install --frozen-lockfile
npm pack ./packages/client-ts --pack-destination /path/to/artifacts
npm pack ./packages/gateway --pack-destination /path/to/artifacts
npm install --prefix /path/to/gateway /path/to/artifacts/effort-client-ts-*.tgz /path/to/artifacts/effort-gateway-*.tgz
```

Supply the engine socket and a web build from any directory. Without an asset path the gateway serves the bridge routes and event stream. It uses the same password file and `REX_EFFORT_BRIDGE_PASSWORD` precedence as the desktop bridge.

```sh
/path/to/gateway/node_modules/.bin/rex-effort-gateway --password show
/path/to/gateway/node_modules/.bin/rex-effort-gateway --socket /path/to/serve.sock --web-root /path/to/web/dist --port 5199
```

Set `REX_EFFORT_GATEWAY_ENTRY` to the installed `bin/rex-effort-gateway.mjs` to route `rex-effort serve --http` and `rex-effort serve --password` from either the desktop CLI or the standalone distribution's compatibility CLI to the artifact. Configure its paths through `REX_EFFORT_ENGINE_SOCKET` and `REX_EFFORT_WEB_ROOT`. Without this setting the installed desktop continues to provide its existing bridge.

On macOS, use `rex-effort serve --http --install` with the gateway selected, or `rex-effort-gateway --install` with the same socket, port and web arguments. The existing `com.rex-effort.bridge` job retains those paths, Effort home and state directory. It uses `dev-env` when the Effort home contains `.env.onepass`. Configure persistent authentication through the existing password file or credential runner. `--uninstall` removes the bridge job and keeps the engine running.

Peer discovery reports the Effort host release baked into the build. A standalone pack uses `effortHostRelease` from the gateway package manifest. When packaging for a specific Effort release, set `EFFORT_GATEWAY_HOST_RELEASE` to that release version when running `npm pack`. The gateway reports its own npm version as `artifactVersion`.

The independent gateway advertises the engine-backed operations it implements. Desktop-native operations such as dictation, local attachment access, and desktop setup retain the desktop bridge. Unknown routes return HTTP 404 and do not dispatch an engine operation.

To verify with genuinely separate installation directories, build `engine/node` and `apps/web`, install the SDK build dependencies, then run `CHROMIUM_PATH=/path/to/chromium node --test packages/gateway/test/installed.test.mjs`. The fixture exercises the real engine binary, scripted Rex replies, and the built browser renderer.
