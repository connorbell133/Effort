import { Agent } from "undici";
import { advancedWorkflowTimeout } from "../../../../engine/node/src/shared/advancedWorkflow.ts";
import {
  checkHostUrl, parseHosts, routeHosts as createRouter,
  type Handlers, type RouterOptions as GatewayOptions,
} from "../../../../packages/gateway/index.ts";
import { checkPassword, HostConnection, type ConnectionOptions } from "../../../../packages/gateway/node.ts";

export { checkHostUrl, parseHosts };
export { hostPasswords, VIA_HEADER } from "../../../../packages/gateway/node.ts";

type RouterOptions = Omit<GatewayOptions, "connect" | "checkPassword"> &
  Pick<ConnectionOptions, "version" | "stateDir" | "fetch" | "retryMs">;

// Forks use their host-owned deadline in place of Undici's default response-header timeout.
const fork = { timeoutMs: advancedWorkflowTimeout("checkout.action", "fork").timeoutMs, dispatcher: new Agent({ headersTimeout: 0 }) };

export function routeHosts<T extends Handlers>(local: T, { version, stateDir, fetch, retryMs, ...options }: RouterOptions) {
  return createRouter(local, {
    ...options,
    connect: (config, peer) => new HostConnection(config, { ...peer, version, stateDir, fetch, retryMs, fork }),
    checkPassword: (name, url, password) => checkPassword(name, url, password, fetch ?? globalThis.fetch),
  });
}
