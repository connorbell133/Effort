// What the desktop app and a headless host (`rex-effort serve --http`) share: this host's handlers, routed to the
// hosts it is connected to, and the bridge over HTTP for browsers and for other Efforts.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadBurst } from "../../../../engine/node/src/engine/burst.ts";
import { appVersion } from "./appPath.ts";
import { bridgeNames, watchedPassword } from "./bridgeAuth.ts";
import { cli } from "./cli.ts";
import { STATE_DIR } from "../../../../engine/node/src/adapters/effortPaths.ts";
import { httpHandlers } from "../../../../packages/gateway/index.ts";
import { addLocalProject, dictateWith, handlers, noteEvent, stopHandlers } from "./handlers.ts";
import { hostPasswords, routeHosts } from "./hosts.ts";
import { serveBridge } from "./http.ts";
import * as rex from "./rexConnection.ts";

const password = watchedPassword();
/** burst.json `bridgeNames`, read at most every two seconds. */
const names = (() => {
  let at = 0;
  let value: string[] = [];
  return () => {
    if (Date.now() - at > 2000) (at = Date.now()), (value = bridgeNames(loadBurst({}).bridgeNames));
    return value;
  };
})();
export const bridgePort = () => Number(process.env.REX_EFFORT_HTTP_PORT) || 5199;

/** Starts the engine link and the connections to other hosts. `handlers` answer for every host; `subscribe` too. */
export function startBridge(sdk?: rex.SdkRelay) {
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
    passwords: hostPasswords(),
  });
  router.subscribe(noteEvent);
  rex.start(sdk);
  return {
    handlers: router.handlers,
    subscribe: router.subscribe,
    /**
     * The bridge over HTTP on 127.0.0.1:`port`, serving the built renderer from `root` when it is there. A request
     * from another Effort is answered for this host alone.
     */
    listen(port: number, root?: string) {
      return serveBridge(httpHandlers(router.handlers, { ready: rex.up, offlineReads: router.offlineReads }), router.subscribe, undefined, root && existsSync(join(root, "index.html")) ? root : undefined, {
        info: { version: appVersion(), boardRevisions: true },
        own: { handlers: httpHandlers(router.own, { ready: rex.up }), subscribe: rex.subscribe },
        auth: () => ({ password: password(), names: names() }),
      }).listen(port, "127.0.0.1");
    },
    stop() {
      router.stop();
      stopHandlers();
    },
  };
}
