export const connectionStoreFile = "host-connections.v1.json";
export const connectionId = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
export const connectionName = (value: unknown): value is string =>
  typeof value === "string" && /^(?!local$)[a-z0-9][a-z0-9-]{0,31}$/.test(value);
export const connectionRevision = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function connectionUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  const url = URL.parse(value);
  return !!url && value === url.origin && (url.protocol === "https:" || (url.protocol === "http:"
    && (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.hostname.endsWith(".ts.net"))));
}

export type ConnectionCredential =
  | { kind: "keep" | "forget" }
  | { kind: "change"; value: string };

const fieldObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function connectionCredential(value: unknown): value is ConnectionCredential {
  if (!fieldObject(value)) return false;
  if (value.kind === "keep" || value.kind === "forget") return Object.keys(value).length === 1;
  return value.kind === "change" && Object.keys(value).length === 2 && connectionPassword(value.value);
}

export function connectionPassword(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1024
    && /^[ -~]+$/.test(value) && value.trim() === value;
}

export type ConnectionAction =
  | { kind: "add" | "edit"; url: string; credential: ConnectionCredential }
  | { kind: "remove" };

export function connectionAction(value: unknown): value is ConnectionAction {
  if (!fieldObject(value)) return false;
  if (value.kind === "remove") return Object.keys(value).length === 1;
  return (value.kind === "add" || value.kind === "edit") && Object.keys(value).length === 3
    && connectionUrl(value.url) && connectionCredential(value.credential);
}

export type ConnectionLookup = { ownerId: string; requestId: string };
export type ConnectionEdit = ConnectionLookup & { name: string; expectedRevision: number; action: ConnectionAction };
export type ConnectionRow = { name: string; revision: number; url: string | null; passwordPresent: boolean };
export type ConnectionReceipt = ConnectionLookup & {
  version: 1; name: string; revision: number; outcome: "committed" | "conflict" | "password_rejected" | "limit_reached";
};

type Disabled = { status: "disabled" };
type WrongOwner = { status: "wrong_owner" };
type Known = { status: "known"; receipt: ConnectionReceipt };
export type ConnectionReadResult = Disabled | { status: "ready"; ownerId: string; rows: ConnectionRow[] };
export type ConnectionLookupResult = Disabled | WrongOwner | Known | { status: "unknown" };
export type ConnectionEditResult = Disabled | WrongOwner | Known
  | { status: "request_id_reused" | "ambiguous" };

export type ConnectionOperations = {
  "hosts.connections.read": [Record<string, never>, ConnectionReadResult];
  "hosts.connections.edit": [ConnectionEdit, ConnectionEditResult];
  "hosts.connections.lookup": [ConnectionLookup, ConnectionLookupResult];
};

export const connectionValidators = {
  "hosts.connections.read": {},
  "hosts.connections.edit": {
    ownerId: connectionId, requestId: connectionId, name: connectionName,
    expectedRevision: connectionRevision, action: connectionAction,
  },
  "hosts.connections.lookup": { ownerId: connectionId, requestId: connectionId },
};
