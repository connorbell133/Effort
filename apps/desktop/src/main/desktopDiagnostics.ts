import { AsyncLocalStorage } from "node:async_hooks";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { installedEngineInvocation, loginPath } from "./cli.ts";
import { desktopHelperRoute, type DesktopHelperOwner } from "./desktopHelperCompatibility.ts";

type Operation = "incident.read" | "incident.record" | "burst.confirmation" | "trace.begin" | "trace.end";
type Carrier = { traceparent?: string };
type Pending = { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout };

function installedDiagnostics(version: string) {
  let worker: ChildProcessWithoutNullStreams | undefined;
  let stopped = false;
  let nextId = 1;
  let retryAfter = 0;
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

  async function request(op: Operation, value: unknown, timeout: number, assertCurrent: () => void): Promise<unknown> {
    assertCurrent();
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
      assertCurrent();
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

  function reset() {
    const child = worker;
    if (!child) return;
    worker = undefined;
    retryAfter = 0;
    for (const id of pending.keys()) complete(id, undefined, Error("The selected owner link changed."));
    // Ending input lets the helper drain a write it already accepted.
    return new Promise<void>(resolve => {
      const timer = setTimeout(() => { child.kill(); resolve(); }, 450).unref();
      child.once("close", () => { clearTimeout(timer); resolve(); });
      child.stdin.end();
    });
  }
  return {
    request, reset,
    stop() {
      stopped = true;
      return reset();
    },
  };
}

type Send = (op: Operation, value?: unknown, timeout?: number) => Promise<unknown>;

const diagnosticsOperation = {
  "incident.read": "diagnostics.incidents.read",
  "incident.record": "diagnostics.incidents.record",
  "burst.confirmation": "diagnostics.burst.confirmation",
  "trace.begin": "diagnostics.trace.begin",
  "trace.end": "diagnostics.trace.end",
} as const;

type Receiver = DesktopHelperOwner & {
  request(operation: (typeof diagnosticsOperation)[Operation], params: object, timeout: number): Promise<unknown>;
};

/** Select before dispatch. Trace end uses the receiver that began the span, even after the live owner reconnects. */
export function desktopDiagnostics(version: string, resolve: (signal: AbortSignal) => Promise<Receiver>) {
  const helper = installedDiagnostics(version);
  let traceDisabledUntil = 0;
  let stopped = false;
  let helperOwner: symbol | undefined;
  let detachHelper: (() => void) | undefined;
  let drainHelper: Promise<void> | undefined;
  const context = new AsyncLocalStorage<string>();

  async function select(operations: readonly Operation[], deadline: number): Promise<Send> {
    if (stopped) throw Error("Desktop diagnostics are closed.");
    const owner = await resolve(AbortSignal.timeout(Math.max(0, deadline - Date.now())));
    if (stopped) throw Error("Desktop diagnostics are closed.");
    if (desktopHelperRoute(owner, "local", operations.map(op => diagnosticsOperation[op])) === "helper") {
      if (helperOwner !== owner.generation) {
        detachHelper?.();
        drainHelper = helper.reset() ?? drainHelper;
        helperOwner = owner.generation;
        detachHelper = owner.onDisconnect(() => {
          helperOwner = undefined;
          drainHelper = helper.reset() ?? drainHelper;
        });
      }
      return (op, value, timeout = 5000) => helper.request(op, value, timeout, owner.assertCurrent);
    }
    return async (op, value, timeout = 5000) => {
      const params = op === "incident.read" ? { build: version }
        : op === "incident.record" ? { build: version, event: value }
        : op === "burst.confirmation" ? { metric: value }
        : value as object;
      return owner.request(diagnosticsOperation[op], params, timeout);
    };
  }

  async function before<T>(load: Promise<T>, deadline: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([load, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error("The desktop diagnostic request timed out.")), Math.max(0, deadline - Date.now())).unref();
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function request(op: Operation, value?: unknown, timeout = 5000): Promise<unknown> {
    const deadline = Date.now() + timeout;
    const send = await before(select(op === "trace.begin" || op === "trace.end" ? ["trace.begin", "trace.end"] : [op], deadline), deadline);
    if (stopped || Date.now() >= deadline) throw Error("The desktop diagnostic request timed out.");
    return before(send(op, value, deadline - Date.now()), deadline);
  }

  return {
    request,
    async trace<T>(boundary: "ipc" | "client", name: string, run: (carrier: Carrier) => T | Promise<T>): Promise<T> {
      if (Date.now() < traceDisabledUntil || stopped) return run({});
      const deadline = Date.now() + 250;
      const parent = context.getStore();
      const send = await before(select(["trace.begin", "trace.end"], deadline), deadline).catch(() => null);
      if (!send || stopped || Date.now() >= deadline) return run({});
      const start = await before(send("trace.begin", { boundary, name, parent }, deadline - Date.now()), deadline).catch(() => null);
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
        void send("trace.end", { span: span.span, failed }).catch(() => {});
      }
    },
    stop() {
      stopped = true;
      detachHelper?.();
      const flushed = helper.stop();
      if (drainHelper || flushed) return Promise.all([drainHelper, flushed]).then(() => {});
    },
  };
}
