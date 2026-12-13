import { EngineError } from "../shared/engineProtocol.ts";
import { UnknownDelivery } from "../shared/signalProtocol.ts";
import type { Bag } from "./core.ts";
import { requestLocalOperation } from "./operationClient.ts";
import { environmentCaller, sendFromCli } from "./signalDelivery.ts";
import { runSignal } from "./signalWorkflow.ts";

const timeoutOptions = (timeout: number) => ({
  timeoutMs: Math.min(2_147_483_647, Math.max(0, timeout) * 1000 + 10_000),
});

export async function signalCommand(cmd: "send" | "ask" | "done" | "wait", a: Bag, cfg: Bag, external?: AbortSignal): Promise<string> {
  const cancel = external ? undefined : new AbortController();
  const interrupt = () => cancel?.abort(Object.assign(Error("Cancelled."), { exitCode: 130 }));
  const terminate = () => cancel?.abort(Object.assign(Error("Cancelled."), { exitCode: 143 }));
  if (cancel) {
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", terminate);
  }
  const abort = external ?? cancel!.signal;
  try {
    if (cmd === "send") {
      const params = {
        effort: cfg.name, target: a.name, text: a.text, queue: a.queue, force: a.force, timeout: a.timeout,
        caller: environmentCaller(),
      };
      let hosted;
      try {
        if (!process.env.REX_EFFORT_BY || params.caller.actor)
          hosted = await requestLocalOperation(cfg, "block.sendLocal", params, abort, {
            ...timeoutOptions(a.queue ? a.timeout : 60), disconnectOnAbort: a.queue,
          });
      } catch (error) {
        if (error instanceof EngineError && ["timeout_after_dispatch", "disconnected_after_dispatch"].includes(error.code))
          throw new UnknownDelivery(error);
        throw error;
      }
      const result = hosted?.result ?? await sendFromCli(cfg, params, { signal: abort, by: process.env.REX_EFFORT_BY });
      if (result.status !== "delivered") throw Object.assign(Error(result.message), { exitCode: result.status === "timeout" ? 124 : 1 });
      return result.message;
    }
    if (cmd === "wait") {
      const params = { effort: cfg.name, target: a.name, until: a.until, timeout: a.timeout };
      const hosted = await requestLocalOperation(cfg, "signal.wait", params, abort, {
        ...timeoutOptions(a.timeout), disconnectOnAbort: true,
      });
      const result = hosted?.result ?? await runSignal(cfg, "signal.wait", params, abort);
      if (result.exitCode) throw Object.assign(Error(result.text), { exitCode: result.exitCode });
      return result.text;
    }
    const block = process.env.REX_BLOCK ?? "";
    const text = a.text?.join(" ");
    if (cmd === "done") {
      const params = { effort: cfg.name, block, text: a.text?.length ? text : undefined };
      const hosted = block && await requestLocalOperation(cfg, "signal.done", params, abort, timeoutOptions(120));
      return (hosted ? hosted.result : await runSignal(cfg, "signal.done", params, abort)).text;
    }
    const params = { effort: cfg.name, block, text };
    const hosted = block && await requestLocalOperation(cfg, "signal.ask", params, abort);
    return (hosted ? hosted.result : await runSignal(cfg, "signal.ask", params, abort)).text;
  } catch (error) {
    if (abort.aborted) {
      if (error instanceof UnknownDelivery) throw Object.assign(error, { exitCode: abort.reason.exitCode });
      throw abort.reason;
    }
    throw error;
  } finally {
    if (cancel) {
      process.removeListener("SIGINT", interrupt);
      process.removeListener("SIGTERM", terminate);
    }
  }
}
