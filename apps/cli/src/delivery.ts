import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { EngineError, FINISH_OPERATION_TIMEOUT_MS, PR_OPEN_TIMEOUT_MS, type Client, type EngineParams, type EngineResult } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

const waiting = new Set(["PENDING", "EXPECTED"]);
const str = (value: unknown) => typeof value === "string" ? value : undefined;
type DeliveryClient = Pick<Client, "requestEngine"> & Partial<Pick<Client, "ready">>;
type Caller = { effort: string; block?: string };
type Options = Record<string, unknown>;
type WriteOp = "pr.open" | "proof.post" | "recorder.request" | "recorder.answer";

function display(result: { display?: string }) {
  if (result.display === undefined) throw Error("The engine completed the request but did not return its CLI output.");
  return result.display;
}

async function durableWrite<K extends WriteOp>(
  shell: ShellInvocation, client: DeliveryClient, op: K, params: EngineParams<K>,
  unconfirmed?: (cause: unknown, detail?: string) => Error,
): Promise<EngineResult<K>> {
  try {
    return await shell.withInterruption(signal => client.requestEngine(op, params, signal, {
      timeoutMs: op === "pr.open" ? PR_OPEN_TIMEOUT_MS : FINISH_OPERATION_TIMEOUT_MS,
    }));
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "disconnected_after_dispatch" || code === "timeout_after_dispatch")
      throw unconfirmed?.(error) ?? Error("The host did not confirm the delivery. Inspect the original branch, pull request or recorder before trying again.");
    if (unconfirmed && error instanceof EngineError && error.code === "operation_failed" && error.afterDispatch)
      throw unconfirmed(error, error.message);
    throw error;
  }
}

function matchesRecordingPr(spec: string, pr: unknown): boolean {
  if (typeof pr !== "string") return false;
  const requested = /^(?:([\w.-]+\/[\w.-]+))?#?(\d+)$/.exec(spec.trim());
  const confirmed = /^(?:([\w.-]+\/[\w.-]+))?#(\d+)$/.exec(pr);
  return !!requested && !!confirmed && requested[2] === confirmed[2] && (!requested[1] || requested[1] === confirmed[1]);
}

async function waitForChecks(
  shell: ShellInvocation, client: DeliveryClient, caller: Caller,
  signal: AbortSignal, poll: (signal: AbortSignal) => Promise<unknown>,
) {
  let starting = 4;
  while (true) {
    const status = await client.requestEngine("pr.status", caller, signal, { timeoutMs: FINISH_OPERATION_TIMEOUT_MS });
    if (status.status !== "observed") throw Error(status.message);
    const pr = status.pr;
    if (pr?.state !== "OPEN" || (!waiting.has(pr.ci) && (pr.ci || starting-- <= 0))) return;
    if (status.message) shell.write({ kind: "progress", text: status.message });
    try { await poll(signal); }
    catch (error) { throw signal.aborted ? signal.reason : error; }
  }
}

export async function runDelivery(
  shell: ShellInvocation, options: Options, client: DeliveryClient, caller: Caller, cwd: string,
  scoped: (() => Promise<number | void>) | undefined, waitFor: (op: "recorder.request" | "recorder.lookup") => Promise<void>,
  poll: (signal: AbortSignal) => Promise<unknown> = signal => delay(15_000, undefined, { signal }),
): Promise<number | void> {
  const { command, write } = shell;
  const text = (text: string) => write({ kind: "text", text });
  if (command === "pr") {
    const result = await durableWrite(shell, client, "pr.open", {
      ...caller, draft: !!options.draft, force: !!options.force, title: str(options.title), body: str(options.body), format: "text",
    });
    if (!("branch" in result)) throw Error(result.message);
    return text(display(result));
  }
  if (command === "proof") {
    const params = { ...caller, cwd, target: str(options.target) ?? "", pr: typeof options.pr === "number" ? options.pr || undefined : undefined };
    if (scoped) {
      if (!/^https?:\/\//.test(params.target)) return scoped();
      const scope = await client.requestEngine("proof.scope", { ...params, target: "https://example.invalid/" });
      if (!("mode" in scope)) throw Error(scope.message);
      if (scope.mode === "caller") return scoped();
    }
    const result = await durableWrite(shell, client, "proof.post", { ...params, format: "text" });
    if (!("head" in result)) throw Error(result.message);
    return text(display(result));
  }
  if (command === "checks") {
    return shell.withInterruption(async signal => {
      if (options.wait) await waitForChecks(shell, client, caller, signal, poll);
      const result = await client.requestEngine("pr.checks", { ...caller, format: options.json ? "json" : "text" },
        signal, { timeoutMs: FINISH_OPERATION_TIMEOUT_MS });
      if (result.status !== "checked") throw Error(result.message);
      text(display(result));
      if (result.left.length) return 1;
    });
  }
  const pr = str(options.pr) ?? "";
  const request = command === "record";
  const recorded = command === "recorded";
  const op = request ? "recorder.request" : "recorder.answer";
  const explicitId = str(options.request_id);
  let requestId: string | undefined = explicitId ?? randomUUID();
  const lookup = (requestId: string) => client.requestEngine("recorder.lookup", { ...caller, requestId, operation: op }, undefined, { timeoutMs: 2000 });
  if (client.ready) {
    // Probe the additive capability before dispatch so older hosts keep their original request shape.
    try { await lookup(requestId); }
    catch (error) {
      if (!(error instanceof EngineError) || error.code !== "unsupported_operation") throw error;
      if (explicitId) throw Error("The owner does not support recorder request receipts.");
      requestId = undefined;
    }
  }
  const unconfirmed = (cause?: unknown, detail?: string) => {
    const action = request ? "recording request" : "recorder answer";
    const guidance = `The host did not confirm the ${action} for PR ${JSON.stringify(pr)} in effort ${JSON.stringify(caller.effort)}.` +
      " Check the Board and the recorder's terminal before trying again." + (requestId ? " Request " + requestId + "." : "");
    return Error(detail ? detail + "\n" + guidance : guidance, { cause });
  };
  if (request) await waitFor("recorder.request");
  const result = await (request
    ? durableWrite(shell, client, "recorder.request", { ...caller, pr, recorder: str(options.recorder), requestId }, unconfirmed)
    : durableWrite(shell, client, "recorder.answer", {
      ...caller, pr, requestId, kind: recorded ? "recorded" : "record_blocked",
      text: recorded ? (str(options.url) ?? "") : (Array.isArray(options.text) ? options.text.join(" ") : ""),
    }, unconfirmed)).catch(async error => {
    if (!requestId || !error.cause) throw error;
    try {
      if (client.ready) await waitFor("recorder.lookup");
      const receipt = await lookup(requestId);
      if (receipt?.requestId === requestId && receipt.operation === op) return receipt.result;
    } catch {
      // Report the original ambiguous reply if the owner still cannot confirm the receipt.
    }
    throw error;
  });
  if (result?.status === "refused" && str(result.message)?.trim()) throw Error(result.message);
  if (result?.status === "unavailable" || result?.status === "uncertain") throw unconfirmed(undefined, str(result.message));
  if (result?.status !== (request ? "requested" : recorded ? "recorded" : "blocked") ||
      !matchesRecordingPr(pr, result.pr) || !str(result.recorder)?.trim() || !str(result.message)?.trim()) throw unconfirmed();
  text(result.message);
}
