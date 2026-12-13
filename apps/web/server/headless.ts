// `rex-effort serve --http`: the bridge over HTTP with no desktop app. A host that only runs agents needs nothing
// else: browsers and other Efforts reach it through `tailscale serve` (README: Remote hosts).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { flushTelemetry } from "../../../engine/node/src/node/telemetry.ts";
import { appPath } from "../../desktop/src/main/appPath.ts";
import { createPassword, passwordFile, readPassword, removePassword } from "../../desktop/src/main/bridgeAuth.ts";
import { bridgePort, startBridge } from "../../desktop/src/main/bridgeServer.ts";

/** The built renderer: a checkout's `pnpm build`, or the packaged app's beside its Resources. */
const rendererRoot = () =>
  [join(appPath(), "out/renderer"), fileURLToPath(new URL("../dist/", import.meta.url)), join(appPath(), "../../app/out/renderer")].find((dir) => existsSync(join(dir, "index.html")));

export async function httpCommand() {
  process.env.REX_EFFORT_BY ??= "app"; // who the action log says ran what a client of this bridge does
  const port = bridgePort();
  const root = rendererRoot();
  const bridge = startBridge();
  const server = bridge.listen(port, root);
  let stopping = false;
  const stop = async (code: number) => {
    if (stopping) return;
    stopping = true;
    bridge.stop();
    server.close();
    await flushTelemetry();
    process.exit(code);
  };
  server.once("error", (e: NodeJS.ErrnoException) => {
    console.error(
      e.code === "EADDRINUSE"
        ? `Port ${port} is taken: the Effort desktop app already serves this bridge while it runs. Quit it, or set REX_EFFORT_HTTP_PORT.`
        : `bridge over HTTP: ${e.message}`,
    );
    void stop(1);
  });
  server.once("listening", () => {
    console.error(`Effort bridge on http://127.0.0.1:${port}; expose it with: tailscale serve --bg --https=8445 http://127.0.0.1:${port}`);
    console.error(readPassword() ? "It asks for its password (`rex-effort serve --password show`)." : "No password: anyone who can reach it can act on this host. `rex-effort serve --password show` sets one.");
    if (!root) console.error("No built interface to serve to browsers (other Efforts need none): run `pnpm --dir apps/web build`.");
  });
  process.once("SIGINT", () => void stop(0));
  process.once("SIGTERM", () => void stop(0));
  await new Promise(() => {}); // until killed
}

/** `rex-effort serve --password show|reset|off`: this host's bridge password, for browsers and other Efforts. */
export function passwordCommand(action = "show") {
  const file = passwordFile();
  const fromEnv = !!process.env.REX_EFFORT_BRIDGE_PASSWORD?.trim();
  if (!["show", "reset", "off"].includes(action)) throw new Error("serve --password: show, reset or off");
  if (fromEnv && action !== "show") throw new Error("The password comes from REX_EFFORT_BRIDGE_PASSWORD: change it where that is set.");
  if (action === "off") {
    removePassword(file);
    console.error("No bridge password now: anyone who can reach this host's bridge can act on it. Names in bridgeNames are no longer answered.");
    return;
  }
  const existing = action === "show" ? readPassword(file) : null;
  const password = existing ?? createPassword(file);
  console.log(password);
  console.error(existing ? (fromEnv ? "From REX_EFFORT_BRIDGE_PASSWORD." : `Kept in ${file}.`)
    : `${action === "reset" ? "A new password: every browser and connection signs in again." : "A password is set now: browsers and connections sign in with it."} Kept in ${file}.`);
}
