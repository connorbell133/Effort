import { setTimeout as delay } from "node:timers/promises";
import { FINISH_OPERATION_TIMEOUT_MS, PR_OPEN_TIMEOUT_MS, type Client, type EngineParams, type EngineResult } from "@effort/client-ts";
import { formatPrChecks, formatPrOpen, formatProofPost } from "../../../engine/node/src/shared/finishFormat.ts";
import { fill } from "../../../engine/node/src/shared/template.ts";
import type { ShellInvocation } from "./shell/run.ts";

const waiting = new Set(["PENDING", "EXPECTED"]);
const str = (value: unknown) => typeof value === "string" ? value : undefined;
const finishTextPrefix = "burst.texts.finish_commands.";

type DeliveryClient = Pick<Client, "requestEngine">;
type Caller = { effort: string; block?: string };
type Options = Record<string, unknown>;
type WriteOp = "pr.open" | "proof.post" | "recorder.request" | "recorder.answer";

async function finishTexts(client: DeliveryClient, effort: string): Promise<Record<string, string>> {
  const rows: unknown = await client.requestEngine("settings", { effort });
  if (!Array.isArray(rows)) throw Error("The engine returned invalid settings for this effort.");
  return Object.fromEntries(rows.flatMap(row => typeof row?.key === "string" && row.key.startsWith(finishTextPrefix)
    && typeof row.value === "string" ? [[row.key.slice(finishTextPrefix.length), row.value]] : []));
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
  shell: ShellInvocation, client: DeliveryClient, caller: Caller, texts: Record<string, string>,
  signal: AbortSignal, poll: (signal: AbortSignal) => Promise<unknown>,
) {
  let starting = 4;
  while (true) {
    const status = await client.requestEngine("pr.status", caller, signal);
    if (status.status !== "observed") throw Error(status.message);
    const pr = status.pr;
    if (pr?.state !== "OPEN" || (!waiting.has(pr.ci) && (pr.ci || starting-- <= 0))) return;
    shell.write({ kind: "progress", text: fill(texts.checks_waiting, { n: pr.n, ci: pr.ci.toLowerCase() || "not started" }) });
    try { await poll(signal); }
    catch (error) { throw signal.aborted ? signal.reason : error; }
  }
}

export async function runDelivery(
  shell: ShellInvocation, options: Options, client: DeliveryClient, caller: Caller, cwd: string,
  standalone: () => Promise<void>, poll: (signal: AbortSignal) => Promise<unknown> = signal => delay(15_000, undefined, { signal }),
): Promise<number | void> {
  const { command, write } = shell;
  const text = (text: string) => write({ kind: "text", text });
  if (command === "pr") {
    const texts = await finishTexts(client, caller.effort);
    const result = await durableWrite(shell, client, "pr.open", {
      ...caller, draft: !!options.draft, force: !!options.force, title: str(options.title), body: str(options.body),
    });
    return text(formatPrOpen(result, texts));
  }
  if (command === "proof") {
    const params = { ...caller, cwd, target: str(options.target) ?? "", pr: typeof options.pr === "number" ? options.pr || undefined : undefined };
    if (!/^https?:\/\//.test(params.target)) return standalone();
    const scope = await client.requestEngine("proof.scope", params);
    if (!("mode" in scope)) throw Error(scope.message);
    if (scope.mode === "caller") return standalone();
    const texts = await finishTexts(client, caller.effort);
    const result = await durableWrite(shell, client, "proof.post", params);
    return text(formatProofPost(result, texts));
  }
  if (command === "checks") {
    const texts = await finishTexts(client, caller.effort);
    return shell.withInterruption(async signal => {
      if (options.wait) await waitForChecks(shell, client, caller, texts, signal, poll);
      const result = await client.requestEngine("pr.checks", caller, signal, { timeoutMs: FINISH_OPERATION_TIMEOUT_MS });
      const report = formatPrChecks(result, !!options.json, texts);
      text(report.text);
      if (report.left) return 1;
    });
  }
  const pr = str(options.pr) ?? "";
  const result = command === "record"
    ? await durableWrite(shell, client, "recorder.request", { ...caller, pr, recorder: str(options.recorder) })
    : await durableWrite(shell, client, "recorder.answer", {
      ...caller, pr, kind: command === "recorded" ? "recorded" : "record_blocked",
      text: command === "recorded" ? (str(options.url) ?? "") : (Array.isArray(options.text) ? options.text.join(" ") : ""),
    });
  if (!("recorder" in result)) throw Error(result.message);
  text(result.message);
}
