// `rex-effort serve --http`: the bridge over HTTP with no desktop app. A host that only runs agents needs nothing
// else: browsers and other Efforts reach it through `tailscale serve` (README: Remote hosts).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { appPath } from "./appPath.ts";
import { bridgePort, startBridge } from "./bridgeServer.ts";

/** The built renderer: a checkout's `pnpm build`, or the packaged app's beside its Resources. */
const rendererRoot = () =>
  [join(appPath(), "out/renderer"), join(appPath(), "../app/out/renderer")].find((dir) => existsSync(join(dir, "index.html")));

export async function httpCommand() {
  process.env.REX_EFFORT_BY ??= "app"; // who the action log says ran what a client of this bridge does
  const port = bridgePort();
  const root = rendererRoot();
  const bridge = startBridge();
  const server = bridge.listen(port, root);
  const stop = () => {
    bridge.stop();
    server.close();
    process.exit(0);
  };
  server.once("error", (e: NodeJS.ErrnoException) => {
    console.error(
      e.code === "EADDRINUSE"
        ? `Port ${port} is taken: the Effort desktop app already serves this bridge while it runs. Quit it, or set REX_EFFORT_HTTP_PORT.`
        : `bridge over HTTP: ${e.message}`,
    );
    bridge.stop();
    process.exit(1);
  });
  server.once("listening", () => {
    console.error(`Effort bridge on http://127.0.0.1:${port}; expose it with: tailscale serve --bg --https=8445 http://127.0.0.1:${port}`);
    if (!root) console.error("No built interface to serve to browsers (other Efforts need none): run `pnpm --dir mac-app build`.");
  });
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await new Promise(() => {}); // until killed
}
