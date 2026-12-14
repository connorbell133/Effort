import { config } from "./localCommands.ts";

/** Desktop connection settings are separate from the ordinary settings editor's scope. */
export function writeRoutingHosts(hosts: unknown) {
  if (!hosts || typeof hosts !== "object" || Array.isArray(hosts)) throw Error("Expected a connection name-to-URL object.");
  for (const [name, value] of Object.entries(hosts)) {
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(name) || name === "local" || typeof value !== "string")
      throw Error("Invalid desktop connection.");
    const url = URL.parse(value);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.origin !== value
        || (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && !url.hostname.endsWith(".ts.net")))
      throw Error("Invalid desktop connection URL.");
  }
  config({}, { glob: true, key: "hosts", op: "set", value: JSON.stringify(hosts) }, true);
  return { ok: true };
}
