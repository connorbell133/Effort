import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { effortHome, withLock, writeJson } from "./core.ts";
import {
  connectionId, connectionName, connectionPassword, connectionRevision, connectionStoreFile, connectionUrl,
  type ConnectionEdit, type ConnectionEditResult, type ConnectionLookup, type ConnectionLookupResult,
  type ConnectionReadResult, type ConnectionReceipt, type ConnectionRow,
} from "../shared/connectionProtocol.ts";

type Row = Omit<ConnectionRow, "passwordPresent"> & { password?: string };
type Entry = { intent: string; receipt: ConnectionReceipt };
export type ConnectionSnapshot = { version: 1; ownerId: string; rows: Row[]; receipts: Entry[] };
const MAX_NAMES = 64;
// Never evict a receipt and then silently accept its ID again. Provisioned owners fail closed at the bound.
const MAX_RECEIPTS = 4096;

export function readConnectionSnapshot(path: string): ConnectionSnapshot | null {
  try {
    const file = lstatSync(path);
    if (!file.isFile() || (file.mode & 0o777) !== 0o600 || (process.getuid && file.uid !== process.getuid()))
      throw Error();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw Error("Private connection state is unavailable.");
  }
  try {
    const state: ConnectionSnapshot = JSON.parse(readFileSync(path, "utf8"));
    if (state.version !== 1 || !connectionId(state.ownerId) || !Array.isArray(state.rows)
        || state.rows.length > MAX_NAMES + MAX_RECEIPTS || !Array.isArray(state.receipts) || state.receipts.length > MAX_RECEIPTS
        || state.rows.some(row => !connectionName(row.name) || !connectionRevision(row.revision)
          || (row.url !== null && !connectionUrl(row.url)) || (row.password !== undefined && (!row.url || !connectionPassword(row.password))))
        || new Set(state.rows.map(row => row.name)).size !== state.rows.length
        || state.receipts.some(({ intent, receipt }) => typeof intent !== "string" || receipt.version !== 1
          || receipt.ownerId !== state.ownerId || !connectionId(receipt.requestId) || !connectionName(receipt.name)
          || !connectionRevision(receipt.revision) || !["committed", "conflict", "password_rejected", "limit_reached"].includes(receipt.outcome))
        || new Set(state.receipts.map(({ receipt }) => receipt.requestId)).size !== state.receipts.length) throw Error();
    return state;
  } catch {
    throw Error("Private connection state is unavailable.");
  }
}

export function initialConnectionSnapshot(rows: Row[]): ConnectionSnapshot {
  return { version: 1, ownerId: randomUUID(), rows, receipts: [] };
}

function publicReceipt({ version, ownerId, requestId, name, revision, outcome }: ConnectionReceipt): ConnectionReceipt {
  return { version, ownerId, requestId, name, revision, outcome };
}

// The receipt records only public intent. Credential replacements are recovered by lookup only.
function publicIntent({ name, expectedRevision, action }: ConnectionEdit): string {
  return JSON.stringify([name, expectedRevision, action.kind,
    action.kind === "remove" ? null : action.url, action.kind === "remove" ? null : action.credential.kind]);
}

async function acceptsPassword(url: string, password: string | undefined): Promise<boolean> {
  try {
    const response = await fetch(url + "/bridge/info", {
      headers: { "x-effort-via": "1", ...(password === undefined ? {} : { authorization: "Bearer " + password }) },
      redirect: "error", signal: AbortSignal.timeout(8000),
    });
    if (response.status === 403 || (response.status >= 300 && response.status < 400)) return false;
    const info = response.ok ? await response.json() : null;
    if (!info?.auth) return password === undefined;
    return password !== undefined && (!Array.isArray(info.methods) || info.methods.length > 0);
  } catch {
    return password === undefined;
  }
}

export function connectionOwner(home = effortHome, {
  probe = acceptsPassword,
  write = writeJson,
}: { probe?: typeof acceptsPassword; write?: typeof writeJson } = {}) {
  const path = join(home, connectionStoreFile);
  const load = () => readConnectionSnapshot(path);
  const known = (receipt: ConnectionReceipt) => ({ status: "known" as const, receipt: publicReceipt(receipt) });

  return {
    read(): ConnectionReadResult {
      const state = load();
      if (!state) return { status: "disabled" };
      return { status: "ready", ownerId: state.ownerId, rows: state.rows.map(({ name, revision, url, password }) =>
        ({ name, revision, url, passwordPresent: password !== undefined })) };
    },
    lookup({ ownerId, requestId }: ConnectionLookup): ConnectionLookupResult {
      const state = load();
      if (!state) return { status: "disabled" };
      if (state.ownerId !== ownerId) return { status: "wrong_owner" };
      const entry = state.receipts.find(entry => entry.receipt.requestId === requestId);
      return entry ? known(entry.receipt) : { status: "unknown" };
    },
    async edit(request: ConnectionEdit): Promise<ConnectionEditResult> {
      const { ownerId, requestId, name, expectedRevision, action } = request;
      const intent = publicIntent(request);
      function inspect() {
        const state = load();
        if (!state) return { terminal: { status: "disabled" } } as const;
        if (state.ownerId !== ownerId) return { terminal: { status: "wrong_owner" } } as const;
        const entry = state.receipts.find(entry => entry.receipt.requestId === requestId);
        if (entry) {
          const changesPassword = action.kind !== "remove" && action.credential.kind === "change";
          return { terminal: !changesPassword && entry.intent === intent
            ? known(entry.receipt) : { status: "request_id_reused" as const } } as const;
        }
        const row = state.rows.find(row => row.name === name);
        const revision = row?.revision ?? 0;
        const conflict = revision !== expectedRevision || (action.kind === "add" ? !!row?.url : !row?.url);
        return { state, row, revision, conflict } as const;
      }
      const before = inspect();
      if (before.terminal) return before.terminal;
      const password = action.kind === "remove" || action.credential.kind === "forget" ? undefined
        : action.credential.kind === "change" ? action.credential.value : before.row?.password;
      const rejected = !before.conflict && action.kind !== "remove" && !await probe(action.url, password).catch(() => false);

      return withLock(path + ".lock", () => {
        const current = inspect();
        if (current.terminal) return current.terminal;
        const { state, row, revision, conflict } = current;
        // Exhaustion has no durable receipt. Never mutate on a request we cannot record.
        if (state.receipts.length >= MAX_RECEIPTS) throw Error("Private connection receipt capacity exhausted.");
        const outcome = before.conflict || conflict ? "conflict" : rejected ? "password_rejected"
          : action.kind === "add" && state.rows.filter(row => row.url !== null).length >= MAX_NAMES ? "limit_reached" : "committed";
        const next = outcome === "committed" ? revision + 1 : revision;
        if (!Number.isSafeInteger(next)) throw Error("Private connection revision capacity exhausted.");
        const receipt: ConnectionReceipt = { version: 1, ownerId, requestId, name, revision: next, outcome };
        if (outcome === "committed") {
          const updated = { name, revision: next, url: action.kind === "remove" ? null : action.url, password };
          if (row) state.rows[state.rows.indexOf(row)] = updated;
          else state.rows.push(updated);
        }
        state.receipts.push({ intent, receipt });
        try {
          write(path, state);
        } catch {
          // A rename can be visible even if directory fsync or acknowledgement failed.
          return { status: "ambiguous" };
        }
        return known(receipt);
      });
    },
  };
}
