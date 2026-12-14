# Effort UI

Both apps mount the same React tree through `startRenderer(source, version)`.
The source is either a typed preload bridge or a promise for an HTTP bridge.
The bridge owns method calls, change events and Board patches. Browser
discovery without a connected host uses the labeled sample fixture.

Install with `pnpm --dir packages/ui install --frozen-lockfile`, then install
and build the desired app. The browser produces `apps/web/dist` and Electron
produces `apps/desktop/out/renderer`. The latter also serves a browser through
the desktop HTTP server. The public icon, manifest, worklet and preview HTML
must remain accessible in both builds. The UI receives its release version
from the host so incidents and burst timings use the correct build.

Run `pnpm --dir packages/ui typecheck` and `pnpm --dir packages/ui test`.
The browser-facing DTOs and pure helpers under `src/shared` are local to this
package. Tests that need a native terminal live in the desktop app. Keep
Node built-ins, engine sources, host services and credential handling out of
the renderer.
