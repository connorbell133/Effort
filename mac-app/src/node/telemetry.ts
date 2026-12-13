import type * as Api from "@opentelemetry/api";
import type { SpanExporter } from "@opentelemetry/sdk-trace";
import { appendFile, close, constants, open } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { EngineError } from "../shared/engineProtocol.ts";
import { flushRemoteTelemetry } from "./telemetryExport.ts";

const flushBudgetMs = 250;
const traceparentFormat = /^00-[a-f0-9]{32}-[a-f0-9]{16}-[a-f0-9]{2}$/;
const kinds = { cli: "INTERNAL", ipc: "SERVER", client: "CLIENT", host: "SERVER" } as const;
type Boundary = keyof typeof kinds;
type Carrier = { traceparent?: string };

function loadPackages() {
  const local = createRequire(import.meta.url);
  let load = local;
  try {
    local.resolve("@opentelemetry/sdk-trace");
  } catch {
    // The packaged CLI sources live in Resources/mac-app; the app's dependencies live in Resources/app.
    load = createRequire(new URL("../../../app/package.json", import.meta.url));
  }
  return {
    api: load("@opentelemetry/api") as typeof Api,
    hooks: load("@opentelemetry/context-async-hooks") as typeof import("@opentelemetry/context-async-hooks"),
    core: load("@opentelemetry/core") as typeof import("@opentelemetry/core"),
    sdk: load("@opentelemetry/sdk-trace") as typeof import("@opentelemetry/sdk-trace"),
  };
}

function startTelemetry(destination: string | SpanExporter) {
  const { api, hooks, core, sdk } = loadPackages();
  const failure = { code: core.ExportResultCode.FAILED };
  const output: SpanExporter = typeof destination !== "string" ? destination : {
    export(spans, done) {
      // Keep the local sink small and explicit, independent of attributes registered by other instrumentation.
      const lines = spans.map(span => JSON.stringify({
        name: span.name,
        traceId: span.spanContext().traceId,
        spanId: span.spanContext().spanId,
        parentSpanId: span.parentSpanContext?.spanId,
        kind: span.kind,
        startTime: span.startTime,
        duration: span.duration,
        status: span.status.code,
        errorType: span.attributes["error.type"],
      }));
      const flag = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NONBLOCK;
      open(destination, flag, 0o600, (error, fd) => {
        if (error) return done(failure);
        appendFile(fd, lines.join("\n") + "\n", writeError => {
          close(fd, closeError => done(writeError || closeError ? failure : { code: core.ExportResultCode.SUCCESS }));
        });
      });
    },
    async shutdown() {},
  };
  const processor = new sdk.BatchSpanProcessor({
    exporter: {
      export(spans, done) {
        try { output.export(spans, done); }
        catch { done(failure); }
      },
      shutdown: () => output.shutdown(),
    },
    maxQueueSize: 256,
    maxExportBatchSize: 32,
    exportTimeoutMillis: flushBudgetMs,
  });
  const provider = new sdk.TracerProvider({ spanProcessors: [processor] });
  const propagator = new core.W3CTraceContextPropagator();
  api.trace.setGlobalTracerProvider(provider);
  api.context.setGlobalContextManager(new hooks.AsyncLocalStorageContextManager().enable());
  api.propagation.setGlobalPropagator(propagator);
  return { api, propagator, provider, tracer: provider.getTracer("effort") };
}

let runtime: ReturnType<typeof startTelemetry> | null | undefined;

/** Initialize at most once per process. Tests can install their own exporter before the first operation. */
export function initializeTelemetry(exporter?: SpanExporter) {
  if (runtime !== undefined) return;
  const file = process.env.REX_EFFORT_TRACE_FILE;
  runtime = null;
  const destination = exporter ?? (file && isAbsolute(file) ? file : null);
  if (!destination) return;
  try { runtime = startTelemetry(destination); }
  catch { /* A missing or unusable optional SDK must not stop the command. */ }
}

/** operation is a registered name, never a request ID, argument or result. */
export async function traceOperation<T>(
  boundary: Boundary, operation: string, run: (carrier: Carrier) => T | Promise<T>, incoming?: unknown,
): Promise<T> {
  initializeTelemetry();
  if (!runtime) return run({});
  const { api, propagator, tracer } = runtime;
  const carrier: Carrier = {};
  const parent = boundary !== "host" ? api.context.active() :
    typeof incoming === "string" && incoming.length === 55 && traceparentFormat.test(incoming)
      ? propagator.extract(api.ROOT_CONTEXT, { traceparent: incoming }, api.defaultTextMapGetter)
      : api.ROOT_CONTEXT;
  return tracer.startActiveSpan(`effort.${boundary}.${operation}`, { kind: api.SpanKind[kinds[boundary]] }, parent, async span => {
    try {
      if (boundary === "client") {
        const headers: Carrier = {};
        propagator.inject(api.context.active(), headers, api.defaultTextMapSetter);
        carrier.traceparent = headers.traceparent;
      }
      const result = await run(carrier);
      if (boundary === "cli" && process.exitCode) {
        span.setStatus({ code: api.SpanStatusCode.ERROR });
        span.setAttribute("error.type", "nonzero_exit");
      }
      return result;
    } catch (error) {
      span.setStatus({ code: api.SpanStatusCode.ERROR });
      span.setAttribute("error.type", error instanceof EngineError ? error.code : "operation_failed");
      throw error;
    } finally {
      span.end();
    }
  });
}

/** Shutdown callers wait at most one budget, even with several queued batches or a stalled exporter. */
export function flushTelemetry(): Promise<void> | undefined {
  const local = runtime?.provider.forceFlush({ timeoutMillis: flushBudgetMs }).catch(() => {});
  const remote = flushRemoteTelemetry(flushBudgetMs);
  return local && remote ? Promise.all([local, remote]).then(() => {}) : local ?? remote;
}
