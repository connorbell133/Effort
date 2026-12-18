import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { effortHome, serveLockPath, tryAcquireLock, withLock, writeJson } from "./core.ts";
import { initialConnectionSnapshot, readConnectionSnapshot } from "./connectionOwner.ts";
import { connectionName, connectionPassword, connectionStoreFile, connectionUrl } from "../shared/connectionProtocol.ts";

// Internal offline migration primitives. No command, startup migration or public transport calls them.
function offline<T>(run: (paths: { privateFile: string; settings: string; passwords: string }) => T): T {
  const release = tryAcquireLock(serveLockPath);
  if (!release) throw Error("Stop the connection owner before changing the snapshot format.");
  const settings = join(effortHome, "burst.json");
  const privateFile = join(effortHome, connectionStoreFile);
  const passwords = join(effortHome, "host-passwords.json");
  try {
    return withLock(settings + ".lock", () => withLock(privateFile + ".lock", () => run({ privateFile, settings, passwords })));
  } finally {
    release();
  }
}

function legacy(path: string, privateFile = false): Record<string, unknown> {
  try {
    const file = lstatSync(path);
    if (!file.isFile() || (privateFile && ((file.mode & 0o777) !== 0o600 || (process.getuid && file.uid !== process.getuid()))))
      throw Error();
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Error();
    return parsed as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw Error("Legacy connection data is unavailable.");
  }
}

export function importLegacyConnections() {
  return offline(({ privateFile, settings, passwords }) => {
    if (readConnectionSnapshot(privateFile)) return;
    const { hosts = {} } = legacy(settings);
    if (!hosts || typeof hosts !== "object" || Array.isArray(hosts)) throw Error("Invalid legacy connections.");
    const routes = Object.entries(hosts);
    const saved = legacy(passwords, true);
    if (routes.length > 64 || routes.some(([name, url]) => !connectionName(name) || !connectionUrl(url))
      || Object.entries(saved).some(([name, password]) => !Object.hasOwn(hosts, name) || !connectionPassword(password)))
      throw Error("Legacy connection routes or credentials cannot be imported.");
    writeJson(privateFile, initialConnectionSnapshot(routes.map(([name, url]) =>
      ({ name, url, revision: 1, password: Object.hasOwn(saved, name) ? saved[name] as string : undefined }))));
  });
}

export function exportLegacyConnections() {
  offline(({ privateFile, settings, passwords }) => {
    const snapshot = readConnectionSnapshot(privateFile);
    if (!snapshot) return;
    const current = snapshot.rows.filter(({ url }) => url !== null);
    // Existing readers refuse the legacy pair while the snapshot exists. Keep it present on either write failure
    // so an offline retry can complete the export before any updated client sees the restored legacy files.
    writeJson(settings, { ...legacy(settings), hosts: Object.fromEntries(current.map(({ name, url }) => [name, url])) });
    writeJson(passwords, Object.fromEntries(current.filter(({ password }) => password !== undefined)
      .map(({ name, password }) => [name, password])));
    unlinkSync(privateFile);
    const dir = openSync(effortHome, "r");
    try { fsyncSync(dir); } finally { closeSync(dir); }
  });
}
