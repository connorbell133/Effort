import { validHostName } from "./hostIds.ts";

/**
 * localhost, a tailnet name, or one of `names` (burst.json `bridgeNames`; `*.example.com` is every name under it):
 * anything else is a page on another site reaching us through DNS rebinding.
 */
export function allowedHost(host: string | undefined, names: readonly string[] = []): boolean {
  const name = (host ?? "").replace(/:\d+$/, "").toLowerCase();
  return ["localhost", "127.0.0.1", "[::1]"].includes(name) || name.endsWith(".ts.net")
    || names.some((n) => (n.startsWith("*.") ? name.endsWith(n.slice(1)) && name.length > n.length - 1 : name === n));
}

export interface HostConfig {
  name: string;
  url: string;
}

/**
 * A connection's address: http(s) to a tailnet name (`tailscale serve`) or to this machine (an SSH tunnel, a second
 * engine), the only Hosts a bridge answers. No path, query or credentials.
 */
export function checkHostUrl(url: unknown): string {
  if (typeof url !== "string") throw new Error("A connection's address is a URL, as `tailscale serve status` prints it.");
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new Error(`${url} is not a URL.`);
  }
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password || u.search || u.hash || !["", "/"].includes(u.pathname))
    throw new Error("A connection's address is http(s) with no path, as `tailscale serve status` prints it.");
  if (u.protocol !== "https:" && !allowedHost(u.host)) throw new Error("A connection's address outside your tailnet (….ts.net) and localhost is https: the host's password travels with every request.");
  return u.origin;
}

/** burst.json `hosts` (name → URL) as connections; an entry that is not one is left out and named in `problems`. */
export function parseHosts(raw: unknown, problems: string[] = []): HostConfig[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const out: HostConfig[] = [];
  for (const [name, url] of Object.entries(raw)) {
    try {
      if (!validHostName(name)) throw new Error(`${name} is not a name (lowercase letters, digits and -, not "local").`);
      out.push({ name, url: checkHostUrl(url) });
    } catch (e) {
      problems.push(`burst.json hosts: ${(e as Error).message}`);
    }
  }
  return out;
}
