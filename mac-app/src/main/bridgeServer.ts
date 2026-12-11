// What the desktop app and a headless host (`rex-effort serve --http`) share: this host's handlers, routed to the
// hosts it is connected to, and the bridge over HTTP for browsers and for other Efforts.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadBurst } from "../engine/burst.ts";
import { appVersion } from "./appPath.ts";
import { cli } from "./cli.ts";
import { STATE_DIR } from "./effortPaths.ts";
import { addLocalProject, dictateWith, handlers, httpHandlers, noteEvent, stopHandlers } from "./handlers.ts";
import { routeHosts } from "./hosts.ts";
import { serveBridge } from "./http.ts";
import * as rex from "./rexConnection.ts";

export const bridgePort = () => Number(process.env.REX_EFFORT_HTTP_PORT) || 5199;

/** Starts the engine link and the connections to other hosts. `handlers` answer for every host; `subscribe` too. */
export function startBridge() {
  const router = routeHosts(handlers, {
    subscribe: rex.subscribe,
    hosts: () => loadBurst({}).hosts,
    saveHosts: async (hosts) => {
      await cli("rex-effort", "config", "set", "hosts", JSON.stringify(hosts), "--global");
      rex.changed({ setup: true });
    },
    addProject: addLocalProject,
    dictate: dictateWith,
    version: appVersion(),
    stateDir: STATE_DIR,
  });
  router.subscribe(noteEvent);
  rex.start();
  return {
    handlers: router.handlers,
    subscribe: router.subscribe,
    /**
     * The bridge over HTTP on 127.0.0.1:`port`, serving the built renderer from `root` when it is there. A request
     * from another Effort is answered for this host alone.
     */
    listen(port: number, root?: string) {
      return serveBridge(httpHandlers(router.handlers), router.subscribe, undefined, root && existsSync(join(root, "index.html")) ? root : undefined, {
        info: { version: appVersion() },
        own: { handlers: httpHandlers(router.own), subscribe: rex.subscribe },
      }).listen(port, "127.0.0.1");
    },
    stop() {
      router.stop();
      stopHandlers();
    },
  };
}
