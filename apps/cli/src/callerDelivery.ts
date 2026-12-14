import { execFile } from "node:child_process";
import { ENGINE_PROTOCOL_VERSION, EngineError, rejections, type Client, type EngineOperation, type EngineParams, type EngineResult, type RequestOptions } from "@effort/client-ts";
import { runCleanup } from "./cleanup.ts";
import { runDelivery } from "./delivery.ts";
import { privateEngineInvocation } from "./shell/privateEngine.ts";
import type { ShellInvocation } from "./shell/run.ts";

const mutations: ReadonlySet<EngineOperation> = new Set([
  "pr.open", "proof.post", "recorder.request", "recorder.answer", "upkeep.apply", "terminal.reopen",
]);

function scopedClient(selection: string): Pick<Client, "requestEngine"> {
  return {
    requestEngine<K extends EngineOperation>(op: K, params: EngineParams<K>, signal?: AbortSignal, options?: RequestOptions): Promise<EngineResult<K>> {
      if (signal?.aborted) return Promise.reject(signal.reason);
      const [entry, args] = privateEngineInvocation(["caller-delivery"]);
      return new Promise((resolve, reject) => {
        let submitted = false;
        const stop = () => child.kill("SIGTERM");
        const child = execFile(entry, args, { encoding: "utf8", timeout: options?.timeoutMs, maxBuffer: 4 << 20 }, (error, stdout, stderr) => {
          signal?.removeEventListener("abort", stop);
          if (signal?.aborted && (!submitted || !mutations.has(op))) return reject(signal.reason);
          if (error?.code === "ENOENT" || /^Unknown engine command: caller-delivery\b/.test(stderr))
            return reject(new EngineError("unavailable_before_dispatch", "Install or update rex-effort-engine to run scoped delivery.", { cause: error }));
          try {
            const reply = JSON.parse(stdout);
            if (reply?.error && rejections.includes(reply.error.code) && typeof reply.error.message === "string")
              return reject(new EngineError(reply.error.code, reply.error.message, { afterDispatch: true }));
            if (reply && Object.hasOwn(reply, "result")) return resolve(reply.result);
          } catch {
            // A reply that does not parse provides no evidence about whether the job completed.
          }
          reject(new EngineError("disconnected_after_dispatch", "The local Effort engine returned an unconfirmed delivery reply.", { cause: error }));
        });
        // The private engine handles SIGTERM. A submitted mutation still needs its reply or receipt.
        signal?.addEventListener("abort", stop, { once: true });
        if (signal?.aborted) {
          stop();
          return;
        }
        const input = child.stdin;
        if (!input) {
          signal?.removeEventListener("abort", stop);
          stop();
          reject(new EngineError("unavailable_before_dispatch", "Could not submit the request to the private Effort engine."));
          return;
        }
        // Only the private child sees local checkout and configuration paths and inherits the caller's environment.
        input.on("error", () => { /* The child can exit before reading. The process callback reports the error. */ });
        submitted = true;
        input.end(JSON.stringify({ selection, request: { version: ENGINE_PROTOCOL_VERSION, id: 1, op, params } }));
      });
    },
  };
}

const ready = async () => {};

export async function runCallerDelivery(
  invocation: ShellInvocation, options: Record<string, unknown>, cleanup: boolean, cwd: string,
): Promise<number | void> {
  const { effort } = invocation;
  const client = scopedClient(effort);
  const selected = await invocation.withInterruption(signal => client.requestEngine("caller.resolve", {
    effort: /[/\\]/.test(effort) ? undefined : effort || undefined, block: process.env.REX_BLOCK, session: process.env.REX_SESSION,
  }, signal));
  if (!selected) throw Error("Select a configured effort with -e before running this command.");
  if (cleanup) return runCleanup(invocation, options, client, selected.effort, ready, selected.block || process.env.REX_EFFORT_BY);
  return runDelivery(invocation, options, client, selected, cwd, undefined, ready);
}
