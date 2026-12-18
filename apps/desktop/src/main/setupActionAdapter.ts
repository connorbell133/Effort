// Private local action contract, independent of the GitHub read helper and public bridge.
import { validateLinearKey, retryLinearCredentialAccess, type KeyStore } from "./linearKeychain.ts";
import { readLinearSetup, type LinearSource, type LinearIdentity } from "./linearSetup.ts";
import { setupAction } from "./setupTerminal.ts";

export const ACTION_MARKER = "@effort-setup-action ";
const PROTOCOL = 1;
const OPERATIONS = ["hello", "linear.status", "linear.save", "linear.remove", "linear.refresh", "terminal.preview", "terminal.open"] as const;
type Status = "saved" | "removed" | "current" | "refresh-pending" | "preview-ready" | "opened";
type ErrorCode = "invalid-request" | "unsupported-version" | "unsupported-operation" | "not-negotiated"
  | "activation-required" | "stale-request" | "busy" | "cancelled" | "identity-rejected"
  | "change-unverified" | "unsupported-action" | "preview-required" | "terminal-unavailable";
type Result =
  | { id: number; ok: { protocol: number; ops: typeof OPERATIONS } | { state: Status; refreshPending?: boolean } | { state: "linear-status"; source: LinearSource; identity: LinearIdentity } }
  | { id: number | null; error: ErrorCode };
type Action = ReturnType<typeof setupAction>;
type Dependencies = {
  identity: typeof fetch;
  store: KeyStore;
  inherited?: () => string | undefined;
  withCredentialLock: (operation: () => Promise<void>) => Promise<void>;
  owner: { refreshCredential: () => Promise<boolean>; setupChanged: () => void };
  terminal: {
    context: () => { harness: string; root: string; home: string; host: string } | Promise<{ harness: string; root: string; home: string; host: string }>;
    openPreview: (action: Action) => Promise<void>;
  };
};

export function actionReceipt(result: Result) {
  return ACTION_MARKER + JSON.stringify(result) + "\n";
}

export function createSetupActionAdapter(deps: Dependencies) {
  let negotiated = false;
  let lastId = 0;
  let refreshPending = false;
  let notifyPending = false;
  let active: { id: number; writing: boolean; cancelled: boolean } | undefined;
  let preview: { id: number; action: Action } | undefined;

  // An unavailable owner does not undo a verified Keychain change. Retain the
  // refresh and retry explicitly, without revalidating or rewriting the key.
  async function refreshOwner() {
    if (refreshPending) {
      try { refreshPending = !(await deps.owner.refreshCredential()); } catch { /* retry later */ }
    }
    if (notifyPending) {
      try {
        deps.owner.setupChanged();
        notifyPending = false;
      } catch { /* retry later */ }
    }
    return refreshPending || notifyPending;
  }

  async function change(id: number, op: "linear.save" | "linear.remove", candidate: string | undefined): Promise<Result> {
    const current = { id, writing: false, cancelled: false };
    active = current;
    let error: ErrorCode | undefined;
    try {
      await deps.withCredentialLock(async () => {
        if (current.cancelled) return;
        if (op === "linear.save") {
          let validated: string;
          try { validated = await validateLinearKey(candidate, deps.identity); }
          catch {
            error = "identity-rejected";
            return;
          }
          if (current.cancelled) return;
          current.writing = true;
          await deps.store.write(validated);
        } else {
          current.writing = true;
          await deps.store.remove();
        }
      });
      if (current.cancelled) return { id, error: "cancelled" };
      if (error) return { id, error };
      if (!current.writing) return { id, error: "change-unverified" };
      refreshPending = true;
      notifyPending = true;
      return { id, ok: { state: op === "linear.save" ? "saved" : "removed", refreshPending: await refreshOwner() } };
    } catch {
      return { id, error: current.cancelled ? "cancelled" : "change-unverified" };
    } finally {
      active = undefined;
    }
  }

  async function receive(request: unknown, activated: boolean, candidate?: string): Promise<Result> {
    if (!request || typeof request !== "object" || Array.isArray(request)) return { id: null, error: "invalid-request" };
    const r = request as Record<string, unknown>;
    const id = typeof r.id === "number" && Number.isSafeInteger(r.id) && r.id > 0 ? r.id : null;
    if (id === null || typeof r.op !== "string") return { id, error: "invalid-request" };
    if (r.protocol !== PROTOCOL) return { id, error: "unsupported-version" };
    const op = OPERATIONS.find(operation => operation === r.op);
    if (!op) return { id, error: "unsupported-operation" };
    const fields = op === "terminal.preview" ? ["action"] : op === "terminal.open" ? ["preview"] : [];
    if (Object.keys(r).some(key => !["id", "op", "protocol", ...fields].includes(key))
      || (candidate !== undefined && op !== "linear.save")
      || (op === "terminal.preview" && typeof r.action !== "string")
      || (op === "terminal.open" && (typeof r.preview !== "number" || !Number.isSafeInteger(r.preview) || r.preview <= 0))) {
      return { id, error: "invalid-request" };
    }
    if (op !== "hello" && !negotiated) return { id, error: "not-negotiated" };
    if (op !== "hello" && !activated) return { id, error: "activation-required" };
    if (id <= lastId) return { id, error: "stale-request" };
    lastId = id;
    if (op === "hello") {
      negotiated = true;
      return { id, ok: { protocol: PROTOCOL, ops: OPERATIONS } };
    }
    if (active) return { id, error: "busy" };
    switch (op) {
      case "linear.status": {
        active = { id, writing: false, cancelled: false };
        try {
          retryLinearCredentialAccess();
          const { source, state: identity } = await readLinearSetup(deps.store, deps.identity, deps.inherited?.() ?? "");
          if (active.cancelled) return { id, error: "cancelled" };
          return { id, ok: { state: "linear-status", source, identity } };
        } catch { return { id, error: "change-unverified" }; }
        finally { active = undefined; }
      }
      case "linear.save":
      case "linear.remove":
        return change(id, op, candidate);
      case "linear.refresh": {
        active = { id, writing: true, cancelled: false };
        try {
          refreshPending = true;
          return { id, ok: { state: await refreshOwner() ? "refresh-pending" : "current" } };
        } finally {
          active = undefined;
        }
      }
      case "terminal.preview": {
        preview = undefined;
        const current = { id, writing: false, cancelled: false };
        active = current;
        try {
          const { harness, root, home, host } = await deps.terminal.context();
          if (current.cancelled) return { id, error: "cancelled" };
          preview = { id, action: setupAction(r.action, harness, root, home, host) };
          return { id, ok: { state: "preview-ready" } };
        } catch { return { id, error: "unsupported-action" }; }
        finally { active = undefined; }
      }
      case "terminal.open": {
        if (!preview || preview.id !== r.preview) return { id, error: "preview-required" };
        const { action } = preview;
        preview = undefined;
        active = { id, writing: true, cancelled: false };
        try {
          await deps.terminal.openPreview(action);
          return { id, ok: { state: "opened" } };
        } catch { return { id, error: "terminal-unavailable" }; }
        finally { active = undefined; }
      }
    }
  }

  return {
    receive: (request: unknown) => receive(request, false),
    // For the trusted native click handler. The optional secret has no JSON field,
    // receipt, command argument, log or owner payload.
    activate: (request: unknown, candidate?: string) => receive(request, true, candidate),
    terminalPreview: (id: number) => preview?.id === id ? { ...preview.action } : undefined,
    cancel(id: number) {
      if (preview?.id === id) preview = undefined;
      if (active?.id === id && !active.writing) active.cancelled = true;
    },
  };
}
