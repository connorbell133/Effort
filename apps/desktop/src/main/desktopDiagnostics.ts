import { AsyncLocalStorage } from "node:async_hooks";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { installedEngineInvocation, loginPath } from "./cli.ts";

type Operation = "incident.read" | "incident.record" | "burst.confirmation" | "trace.begin" | "trace.end";
type Carrier = { traceparent?: string };
type Pending = { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout };

export function desktopDiagnostics(version: string) {
  let worker: ChildProcessWithoutNullStreams | undefined;
  let stopped = false;
  let nextId = 1;
  let retryAfter = 0;
  let traceDisabledUntil = 0;
  const context = new AsyncLocalStorage<string>();
  const pending = new Map<number, Pending>();

  function complete(id: number, result: unknown, error?: Error) {
    const call = pending.get(id);
    if (!call) return;
    pending.delete(id);
    clearTimeout(call.timer);
    if (error) call.reject(error);
    else call.resolve(result);
  }

  function start({ file, args, env }: ReturnType<typeof installedEngineInvocation>) {
    const child = spawn(file, args, { env });
    child.stderr.resume();
    child.stdin.on("error", () => {});
    const output = createInterface({ input: child.stdout });
    output.on("line", line => {
      try {
        const { id, result, error } = JSON.parse(line);
        if (Number.isSafeInteger(id))
          complete(id, result, typeof error === "string" ? Error(error) : undefined);
      } catch { /* Ignore unrelated output from older installations. */ }
    });
    const disconnected = () => {
      if (worker !== child) return;
      worker = undefined;
      retryAfter = Date.now() + 5000;
      for (const id of pending.keys()) complete(id, undefined, Error("The desktop diagnostics helper stopped."));
    };
    child.once("error", disconnected);
    child.once("close", disconnected);
    return child;
  }

  async function request(op: Operation, value?: unknown, timeout = 5000): Promise<unknown> {
    if (stopped || Date.now() < retryAfter || pending.size >= 64)
      throw Error("The desktop diagnostics helper is unavailable.");
    const deadline = Date.now() + timeout;
    if (!worker) {
      const launch = installedEngineInvocation(["desktop-diagnostics", version]);
      if (!isAbsolute(launch.file)) {
        let timer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([loginPath(), new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(Error("The desktop diagnostic request timed out.")), timeout).unref();
          })]);
        } finally {
          clearTimeout(timer);
        }
        if (stopped || Date.now() < retryAfter || pending.size >= 64)
          throw Error("The desktop diagnostics helper is unavailable.");
      }
      worker ??= start(launch);
    }
    const child = worker;
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => complete(id, undefined, Error("The desktop diagnostic request timed out.")), deadline - Date.now());
      timer.unref();
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ id, op, value }) + "\n");
    });
  }

  return {
    request,
    async trace<T>(boundary: "ipc" | "client", name: string, run: (carrier: Carrier) => T | Promise<T>): Promise<T> {
      if (Date.now() < traceDisabledUntil) return run({});
      const parent = context.getStore();
      const start = await request("trace.begin", { boundary, name, parent }, 250).catch(() => null);
      const span = start as { span?: number; traceparent?: string; disabled?: true } | null;
      if (span?.disabled === true) traceDisabledUntil = Date.now() + 1000;
      if (!span?.traceparent || !Number.isSafeInteger(span.span)) return run({});
      const { traceparent } = span;
      let failed = true;
      try {
        const value = await context.run(traceparent, () => run({ traceparent }));
        failed = false;
        return value;
      } finally {
        void request("trace.end", { span: span.span, failed }).catch(() => {});
      }
    },
    stop() {
      stopped = true;
      // Close this private helper's input. The separately running session owner is untouched.
      const child = worker;
      if (!child) return;
      return new Promise<void>(resolve => {
        const timer = setTimeout(() => { child.kill(); resolve(); }, 450).unref();
        child.once("close", () => { clearTimeout(timer); resolve(); });
        child.stdin.end();
      });
    },
  };
}
