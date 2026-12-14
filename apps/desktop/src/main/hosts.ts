import { Agent } from "undici";
import type { Bridge, BridgeEvent } from "../../../../engine/node/src/shared/effort.ts";
import { advancedWorkflowTimeout } from "../../../../engine/node/src/shared/advancedWorkflow.ts";
import {
  checkHostUrl, parseHosts, routeHosts as createRouter,
  type Handlers, type RouterOptions as GatewayOptions,
} from "../../../../packages/gateway/index.ts";
import { checkPassword, HostConnection, type ConnectionOptions } from "../../../../packages/gateway/node.ts";

export { checkHostUrl, parseHosts };
export { hostPasswords, VIA_HEADER } from "../../../../packages/gateway/node.ts";

type GlossarySource = Required<Pick<Bridge, "board" | "settings" | "diff">>;
type RouterOptions = Omit<GatewayOptions, "connect" | "checkPassword" | "dictate"> &
  Pick<ConnectionOptions, "version" | "stateDir" | "fetch" | "retryMs"> &
  { dictate(from: GlossarySource, effort: string, blockId: string | null, pcm: string): Promise<unknown> };

// Forks use their host-owned deadline in place of Undici's default response-header timeout.
const fork = { timeoutMs: advancedWorkflowTimeout("checkout.action", "fork").timeoutMs, dispatcher: new Agent({ headersTimeout: 0 }) };

export function routeHosts<T extends Handlers>(local: T, { version, stateDir, fetch, retryMs, ...options }: RouterOptions) {
  const router = createRouter(local, {
    ...options,
    dictate: (from, effort, blockId, pcm) => options.dictate(from as GlossarySource, effort, blockId, pcm),
    connect: (config, peer) => new HostConnection(config, { ...peer, version, stateDir, fetch, retryMs, fork }),
    checkPassword: (name, url, password) => checkPassword(name, url, password, fetch ?? globalThis.fetch),
  });
  return {
    ...router,
    subscribe: (callback: (event: BridgeEvent) => void) =>
      router.subscribe(event => callback(event as BridgeEvent)),
  };
}
