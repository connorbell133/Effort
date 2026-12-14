import { setTimeout as delay } from "node:timers/promises";
import { FINISH_OPERATION_TIMEOUT_MS, PR_OPEN_TIMEOUT_MS, type Client, type EngineParams, type EngineResult } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

const waiting = new Set(["PENDING", "EXPECTED"]);
const str = (value: unknown) => typeof value === "string" ? value : undefined;
type DeliveryClient = Pick<Client, "requestEngine">;
type Caller = { effort: string; block?: string };
type Options = Record<string, unknown>;
type WriteOp = "pr.open" | "proof.post" | "recorder.request" | "recorder.answer";

function display(result: { display?: string }) {
  if (result.display === undefined) throw Error("The engine completed the request but did not return its CLI output.");
  return result.display;
}

async function durableWrite<K extends WriteOp>(
  shell: ShellInvocation, client: DeliveryClient, op: K, params: EngineParams<K>,
): Promise<EngineResult<K>> {
  try {
    return await shell.withInterruption(signal => client.requestEngine(op, params, signal, {
      timeoutMs: op === "pr.open" ? PR_OPEN_TIMEOUT_MS : FINISH_OPERATION_TIMEOUT_MS,
    }));
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "disconnected_after_dispatch" || code === "timeout_after_dispatch")
      throw Error("The host did not confirm the delivery. Inspect the original branch, pull request or recorder before trying again.");
    throw error;
  }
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
  standalone: () => Promise<void>, waitFor: (op: "recorder.request") => Promise<void>,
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
    if (!/^https?:\/\//.test(params.target)) return standalone();
    const scope = await client.requestEngine("proof.scope", params);
    if (!("mode" in scope)) throw Error(scope.message);
    if (scope.mode === "caller") return standalone();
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
  if (command === "record") await waitFor("recorder.request");
  const result = command === "record"
    ? await durableWrite(shell, client, "recorder.request", { ...caller, pr, recorder: str(options.recorder) })
    : await durableWrite(shell, client, "recorder.answer", {
      ...caller, pr, kind: command === "recorded" ? "recorded" : "record_blocked",
      text: command === "recorded" ? (str(options.url) ?? "") : (Array.isArray(options.text) ? options.text.join(" ") : ""),
    });
  if (!("recorder" in result)) throw Error(result.message);
  text(result.message);
}
