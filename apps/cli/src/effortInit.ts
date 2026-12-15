import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute } from "node:path";
import type { Client, ProvisioningReceipt } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

type Selection = { kind: "id" | "label"; value: string };
type Session = { session_id: string; label: string };
const sessionId = /^session:[A-Za-z0-9_-]{1,128}$/;
const effortLabel = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;

export function initSelection(effort: string, env: NodeJS.ProcessEnv = process.env): Selection | undefined {
  if (env.REX_EFFORT_DIRECT_ENGINE === "1" || effort.includes("/") || effort.endsWith(".json") || effort.startsWith("block:")) return;
  if (effort.startsWith("session:")) return sessionId.test(effort) ? { kind: "id", value: effort } : undefined;
  if (effort) return effortLabel.test(effort.trim()) ? { kind: "label", value: effort } : undefined;
  // Rex resolves a caller block before the session context. That selection needs the compatibility CLI.
  if (!env.REX_BLOCK && env.REX_SESSION && sessionId.test(env.REX_SESSION)) return { kind: "id", value: env.REX_SESSION };
}

function selectSession(selection: Selection, sessions: Session[]): Session | undefined {
  if (!Array.isArray(sessions) || sessions.some(row => typeof row?.session_id !== "string" || typeof row.label !== "string"))
    throw Error("The Effort engine returned an invalid Rex session list.");
  const matches = sessions.filter(row => (selection.kind === "id" ? row.session_id : row.label) === selection.value);
  const [selected] = matches;
  if (!selected) {
    if (selection.kind === "label") throw Error("no Rex session named " + selection.value);
    return;
  }
  if (matches.length !== 1 || sessions.some(row => row !== selected && row.label === selected.label))
    throw Error("More than one Rex session matches " + JSON.stringify(selected.label) + ". Rename the duplicate session before running init.");
  if (!sessionId.test(selected.session_id) || !effortLabel.test(selected.label.trim())) return;
  return selected;
}

function unconfirmed(selected: Session, requestId: string, message?: string) {
  return Error((message ? message + "\n" : "") + "The host did not confirm registration of " + JSON.stringify(selected.label) +
    ". Inspect the original Rex session before trying again. Request " + requestId + ".");
}

function confirmedPath(receipt: ProvisioningReceipt | null, selected: Session, requestId: string): string {
  if (receipt?.requestId !== requestId || receipt.operation !== "effort.init") throw unconfirmed(selected, requestId);
  if (receipt.phase === "failed" && typeof receipt.message === "string" && receipt.message.trim()) throw Error(receipt.message);
  if (receipt.phase !== "complete") throw unconfirmed(selected, requestId, typeof receipt.message === "string" ? receipt.message : undefined);
  const result = receipt.effort;
  const name = selected.label.replace(/[^A-Za-z0-9_.-]+/g, "-");
  if (result?.host !== "local" || result.session !== selected.label || result.name !== name || typeof result.path !== "string" ||
      !isAbsolute(result.path) || result.path.includes("\0") || basename(dirname(result.path)) !== "efforts" ||
      basename(result.path) !== name + ".json") throw unconfirmed(selected, requestId);
  return result.path;
}

export async function runEffortInit(
  selection: Selection, shell: Pick<ShellInvocation, "write">, client: Pick<Client, "requestEngine">,
  waitFor: (op: "effort.init" | "provisioning.lookup") => Promise<void>, signal: AbortSignal,
): Promise<boolean> {
  const listed = await client.requestEngine("call", { method: "session.list" }, signal);
  const selected = selectSession(selection, listed?.sessions);
  if (!selected) return false;
  await waitFor("effort.init");
  signal.throwIfAborted();
  const requestId = randomUUID();
  let receipt: ProvisioningReceipt | null;
  try {
    receipt = await client.requestEngine("effort.init", { host: "local", session: selected.session_id, requestId }, signal);
  } catch (error) {
    const failure = error as Error & { code?: string; afterDispatch?: boolean };
    if (failure?.code === "cancelled_before_dispatch") signal.throwIfAborted();
    const unknown = failure?.code === "disconnected_after_dispatch" || failure?.code === "timeout_after_dispatch";
    const operationFailed = failure?.code === "operation_failed" && failure.afterDispatch;
    if (!unknown && !operationFailed) throw error;
    // A read-only lookup can recover the original result without submitting another registration.
    try {
      await waitFor("provisioning.lookup");
      receipt = await client.requestEngine("provisioning.lookup", { requestId }, signal, { timeoutMs: 2000 });
    } catch {
      receipt = null;
    }
    if (!receipt && operationFailed) throw unconfirmed(selected, requestId, failure.message);
  }
  shell.write({ kind: "text", text: confirmedPath(receipt, selected, requestId) });
  return true;
}
