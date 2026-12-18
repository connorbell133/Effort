// Trusted Node-side access to the owner's atomic snapshot. No bridge handler exposes this module.
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkHostUrl } from "./hostAddress.ts";
import { validHostName } from "./hostIds.ts";
import { effortHome } from "./paths.ts";
import { HostConnection, type ConnectionOptions } from "./peers.ts";

export type CommittedConnection = { ownerId: string; name: string; revision: number };
type Row = { name: string; revision: number; url: string | null; password?: string };
const ownerIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const unavailable = () => Error("The committed connection is unavailable. Refresh its saved revision.");

function snapshot(home: string): { ownerId: string; rows: Row[] } | null {
  let fd;
  try {
    fd = openSync(join(home, "host-connections.v1.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw unavailable();
  }
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || (file.mode & 0o777) !== 0o600 || (process.getuid && file.uid !== process.getuid())) throw unavailable();
    const value = JSON.parse(readFileSync(fd, "utf8"));
    if (value.version !== 1 || typeof value.ownerId !== "string" || !ownerIdPattern.test(value.ownerId)
        || !Array.isArray(value.rows) || value.rows.length > 4160) throw unavailable();
    const names = new Set<string>();
    for (const row of value.rows) {
      if (!validHostName(row.name) || names.has(row.name) || !Number.isSafeInteger(row.revision) || row.revision < 1
          || (row.url !== null && checkHostUrl(row.url) !== row.url)
          || (row.password !== undefined && (row.url === null || typeof row.password !== "string"
            || !/^[!-~](?:[ -~]{0,1022}[!-~])?$/.test(row.password)))) throw unavailable();
      names.add(row.name);
    }
    return { ownerId: value.ownerId, rows: value.rows as Row[] };
  } catch {
    throw unavailable();
  } finally {
    closeSync(fd);
  }
}

/** Null means a legacy home. A provisioned home returns only active selectors, never credentials. */
export function committedConnections(home = effortHome()): CommittedConnection[] | null {
  const state = snapshot(home);
  if (!state) return null;
  return state.rows.filter(row => row.url !== null)
    .map(({ name, revision }) => ({ ownerId: state.ownerId, name, revision }));
}

type Options = Omit<ConnectionOptions, "password" | "stateDir">;

function containsSecret(value: unknown, password: string, seen = new WeakSet<object>()): boolean {
  if (typeof value === "string") return value.includes(password);
  if (value === null || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  if (value instanceof Error && (value.message.includes(password) || value.stack?.includes(password) || containsSecret(value.cause, password, seen))) return true;
  return Object.entries(value).some(([key, item]) => key.includes(password) || containsSecret(item, password, seen));
}

/** Bind the exact committed pair inside the trusted transport. The returned handle has no credential accessor. */
export function openCommittedConnection(selector: CommittedConnection, options: Options, home = effortHome()) {
  const { ownerId, name, revision } = selector;
  function selected() {
    const state = snapshot(home);
    const row = state?.ownerId === ownerId && state.rows.find(row => row.name === name && row.revision === revision);
    if (!row || row.url === null) throw unavailable();
    return { url: row.url, password: row.password };
  }
  const { url, password } = selected();
  const safe = (value: unknown) => password === undefined || !containsSecret(value, password);
  // Stop cancels any requests still in flight. Each new request also rechecks the exact
  // snapshot, so an old process cannot reconnect with a superseded credential.
  const lifetime = new AbortController();
  const request = options.fetch ?? fetch;
  function current() {
    const row = selected();
    if (row.url !== url || row.password !== password || lifetime.signal.aborted) throw unavailable();
  }
  const connection = new HostConnection({ name, url }, {
    ...options,
    password,
    stateDir: undefined,
    fetch: (input, init) => {
      current();
      if (new URL(String(input)).origin !== url) throw unavailable();
      const signal = init?.signal ? AbortSignal.any([init.signal, lifetime.signal]) : lifetime.signal;
      return request(input, { ...init, signal, redirect: "error" });
    },
    emit: event => { if (!lifetime.signal.aborted && safe(event)) options.emit(event); },
  });
  return {
    name, url,
    get status() {
      const { error, version, ...status } = connection.status;
      return { ...status, error: error === null ? null : "Could not reach the saved connection.",
        version: safe(version) ? version : null };
    },
    get methods(): ReadonlySet<string> | null {
      const methods = connection.advertisedMethods;
      return methods ? new Set([...methods].filter(safe)) : null;
    },
    get summaries() { return connection.summaries.filter(safe); },
    start: () => connection.start(),
    stop() {
      connection.stop();
      lifetime.abort();
    },
    async call(method: string, args: readonly unknown[]) {
      try {
        current();
        const result = await connection.call(method, args);
        current();
        if (!safe(result)) throw unavailable();
        return result;
      } catch (error) {
        if (!safe(error)) throw unavailable();
        throw error;
      }
    },
  };
}
