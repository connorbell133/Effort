import type { HostStatus } from "../shared/hostIds.ts";
import { scopedSettingEditable } from "../shared/settingsPolicy.ts";
import { api } from "./bridge.ts";

/** How a host takes config writes: every key, only the scoped policy's, or not known yet (nothing is offered). */
export type HostWrites = "every" | "scoped" | "unknown";
const own = (): HostWrites => api.settingsWrites === "scoped" ? "scoped" : "every";

/**
 * How the host that owns an effort takes config writes. `host`: the effort's other host, undefined on this one. A write
 * for an effort on another host is forwarded there and that host applies its own policy, so its connection's report
 * counts (read from the host's /bridge/info, peers.ts), not this client's (EFT-285). A local effort: this client's own
 * `settingsWrites`. `hosts` null: the connections are not known yet, so nothing on another host is offered until they are.
 */
export function settingsWritesFor(host: string | undefined, hosts: readonly HostStatus[] | null | undefined): HostWrites {
  if (!host) return own();
  if (!hosts) return "unknown";
  return hosts.find((h) => h.name === host)?.settingsWrites === "scoped" ? "scoped" : "every";
}

/**
 * Whether this client can change a setting at a scope, on a host that takes config writes as `writes` says. Per key,
 * not per method: a browser on `rex-effort serve --http` has configSet, but its host takes only the scoped settings
 * policy's keys from it (harness commands and flags run on the host, so they change there). Settings shows the rest
 * read-only rather than failing on save (EFT-280).
 */
export function canWriteSetting(key: string, global: boolean, writes: HostWrites = own()): boolean {
  if (!api.configSet || !api.configUnset || writes === "unknown") return false;
  return writes === "every" || scopedSettingEditable(key, global);
}
