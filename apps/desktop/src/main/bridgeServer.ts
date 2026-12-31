// What the desktop app and a headless host (`rex-effort serve --http`) share: this host's handlers, routed to the
// hosts it is connected to, and the bridge over HTTP for browsers and for other Efforts.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { appVersion } from "./appPath.ts";
import { bridgeNames, watchedPassword } from "./bridgeAuth.ts";
import { writeDesktopHosts } from "./cli.ts";
import { effortHome, STATE_DIR } from "./localPaths.ts";
import { httpHandlers } from "@effort/gateway";
import { legacyConnectionsAvailable, privateProjectPeer, readRoutingSettings } from "@effort/gateway/node";
import { addLocalProject, dictateWith, handlers, noteEvent, runOnEngine, stopHandlers } from "./handlers.ts";
import { hostPasswords, routeHosts } from "./hosts.ts";
import { serveBridge } from "./http.ts";
import { createRunAction } from "./runActions.ts";
import { fromForwardedDesktop } from "./desktopHelperCompatibility.ts";
import * as rex from "./rexConnection.ts";

const password = watchedPassword();
/** burst.json `bridgeNames`, read at most every two seconds. */
const names = (() => {
  let at = 0;
  let value: string[] = [];
  return () => {
    if (Date.now() - at > 2000) (at = Date.now()), (value = bridgeNames(readRoutingSettings().bridgeNames));
    return value;
  };
})();
export const bridgePort = () => Number(process.env.REX_EFFORT_HTTP_PORT) || 5199;

/** Starts the engine link and the connections to other hosts. `handlers` answer for every host; `subscribe` too. */
export function startBridge(sdk?: rex.SdkRelay) {
  const router = routeHosts(handlers, {
    subscribe: rex.subscribe,
    hosts: () => readRoutingSettings().hosts,
    legacyConnectionsAvailable,
    committedConnectionHome: effortHome(),
    saveHosts: async (hosts) => {
      // The owner saves the connection list. Only an older Node owner without the operation uses the private helper.
      const routes = Object.entries(hosts).map(([name, url]) => ({ name, url }));
      await rex.viaEngineMutation("hosts.routes.set", { routes }, () => writeDesktopHosts(hosts));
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
  const routed = {
    ...router.handlers,
    run: createRunAction(params => {
      const { effort, block, requireCwd, command, requestId } = params;
      return router.bindRun([effort, block, requireCwd, command, requestId], () => runOnEngine(params));
    }),
  };
  return {
    handlers: routed,
    subscribe: router.subscribe,
    /**
     * The bridge over HTTP on 127.0.0.1:`port`, serving the built renderer from `root` when it is there. A request
     * from another Effort is answered for this host alone.
     */
    listen(port: number, root?: string) {
      const own = { ...router.own };
      const forwarded = <Args extends unknown[], Result>(handler: (...args: Args) => Promise<Result>) =>
        (...args: Args) => fromForwardedDesktop(() => handler(...args));
      own.transcript = forwarded(own.transcript);
      own.transcriptSlice = forwarded(own.transcriptSlice);
      own.toolImage = forwarded(own.toolImage);
      own.session = forwarded(own.session);
      return serveBridge(httpHandlers(routed, { ready: rex.up, availability: rex.availability, offlineReads: router.offlineReads }), router.subscribe, undefined, root && existsSync(join(root, "index.html")) ? root : undefined, {
        info: { version: appVersion(), boardRevisions: true, exactUpkeep: true },
        own: {
          handlers: {
            ...httpHandlers(own, { ready: rex.up, availability: rex.availability }),
            runReceipt: (effort: string, block: string, requireCwd: boolean, command: string, requestId: string) =>
              runOnEngine({ effort, block, requireCwd, command, requestId }),
          },
          subscribe: rex.subscribe,
        },
        privateProjectPeer: privateProjectPeer(() => rex.desktopOwner("local")),
        auth: () => ({ password: password(), names: names() }),
      }).listen(port, "127.0.0.1");
    },
    stop() {
      router.stop();
      stopHandlers();
    },
  };
}
