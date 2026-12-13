import type * as Api from "@opentelemetry/api";
import type { SpanExporter } from "@opentelemetry/sdk-trace";
import { appendFile, close, constants, open } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { EngineError } from "../shared/engineProtocol.ts";
import { flushRemoteTelemetry } from "./telemetryExport.ts";
import { OperationTraceDelivery, operationTraceGrant, type OperationBoundary } from "./telemetryTraces.ts";

const flushBudgetMs = 250;
const traceparentFormat = /^00-[a-f0-9]{32}-[a-f0-9]{16}-[a-f0-9]{2}$/;
const kinds = { cli: "INTERNAL", ipc: "SERVER", client: "CLIENT", host: "SERVER" } as const;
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
    load,
    api: load("@opentelemetry/api") as typeof Api,
    hooks: load("@opentelemetry/context-async-hooks") as typeof import("@opentelemetry/context-async-hooks"),
    core: load("@opentelemetry/core") as typeof import("@opentelemetry/core"),
    sdk: load("@opentelemetry/sdk-trace") as typeof import("@opentelemetry/sdk-trace"),
  };
}

function startTelemetry(destination: string | SpanExporter | null) {
  const { api, hooks, core, sdk, load } = loadPackages();
  const failure = { code: core.ExportResultCode.FAILED };
  const output = typeof destination !== "string" ? destination : {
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
  } satisfies SpanExporter;
  const traces = new OperationTraceDelivery(load);
  const local = output ? new sdk.BatchSpanProcessor({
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
  }) : undefined;
  const provider = new sdk.TracerProvider({ spanProcessors: local ? [local, traces.processor] : [traces.processor] });
  const propagator = new core.W3CTraceContextPropagator();
  api.trace.setGlobalTracerProvider(provider);
  api.context.setGlobalContextManager(new hooks.AsyncLocalStorageContextManager().enable());
  api.propagation.setGlobalPropagator(propagator);
  return { api, propagator, provider, local, traces, tracer: provider.getTracer("effort") };
}

let runtime: ReturnType<typeof startTelemetry> | null | undefined;

/** Initialize at most once per process. Tests can install their own exporter before the first operation. */
export function initializeTelemetry(exporter?: SpanExporter, remote = false) {
  if (runtime !== undefined) return;
  const file = process.env.REX_EFFORT_TRACE_FILE;
  const destination = exporter ?? (file && isAbsolute(file) ? file : null);
  if (!destination && !remote) return;
  runtime = null;
  try { runtime = startTelemetry(destination); }
  catch { /* A missing or unusable optional SDK must not stop the command. */ }
}

/** operation is a registered name, never a request ID, argument or result. */
export async function traceOperation<T>(
  boundary: OperationBoundary, operation: string, run: (carrier: Carrier) => T | Promise<T>, incoming?: unknown,
): Promise<T> {
  const grant = operationTraceGrant(boundary, operation);
  initializeTelemetry(undefined, !!grant);
  if (!runtime) return run({});
  const { api, propagator, tracer, traces } = runtime;
  const carrier: Carrier = {};
  const parent = boundary !== "host" ? api.context.active() :
    typeof incoming === "string" && incoming.length === 55 && traceparentFormat.test(incoming)
      ? propagator.extract(api.ROOT_CONTEXT, { traceparent: incoming }, api.defaultTextMapGetter)
      : api.ROOT_CONTEXT;
  const name = `effort.${boundary}.${operation}`, kind = api.SpanKind[kinds[boundary]];
  return tracer.startActiveSpan(name, { kind }, parent, async span => {
    if (grant) traces.track(span, grant, name, kind);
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
  const local = runtime?.local ? runtime.provider.forceFlush({ timeoutMillis: flushBudgetMs }).catch(() => {}) : undefined;
  const pending = [local, flushRemoteTelemetry(flushBudgetMs), runtime?.traces.flush(flushBudgetMs)];
  if (pending.some(Boolean)) return Promise.all(pending).then(() => {});
}

export const operationTraceStats = () => runtime?.traces.stats();
