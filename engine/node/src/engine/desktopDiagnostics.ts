import { createInterface } from "node:readline";
import { recordDesktopBurstConfirmation } from "../adapters/burstConfirmationMetrics.ts";
import { desktopIncidentStore } from "../adapters/incidentStore.ts";
import { EngineError, engineRecord, engineRequestId } from "../shared/engineProtocol.ts";
import { burstConfirmationMetric, type BurstConfirmationMetric } from "../shared/burstConfirmationMetrics.ts";
import { incidentBuild, parseIncident, type IncidentEvent, type IncidentPreview } from "../shared/incidents.ts";
import { recordDesktopIncidentWithExport } from "../node/telemetryExport.ts";
import { flushTelemetry, traceOperation } from "../node/telemetry.ts";
import { isRegisteredTraceOperation } from "../node/telemetryTraces.ts";
import { stateDir } from "./core.ts";

type Begin = { boundary: "ipc" | "client"; name: string; parent?: string };
type Begun = { span: number; traceparent: string } | { disabled: true } | null;
export type DiagnosticsRequests = {
  "diagnostics.incidents.read": [{ build: string }, IncidentPreview];
  "diagnostics.incidents.record": [{ build: string; event: IncidentEvent }, null];
  "diagnostics.burst.confirmation": [{ metric: BurstConfirmationMetric }, null];
  "diagnostics.trace.begin": [Begin, Begun];
  "diagnostics.trace.end": [{ span: number; failed: boolean }, null];
};

const traceparentPattern = /^00-[a-f0-9]{32}-[a-f0-9]{16}-[a-f0-9]{2}$/;
const invalid = () => new EngineError("invalid_request", "Invalid desktop diagnostic request.");
const fields = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key));

/** An owner shares storage and export policy. Only the connection that began a span can end it. */
export function createDesktopDiagnosticsReceiver(directory = stateDir) {
  const stores = new Map<string, ReturnType<typeof desktopIncidentStore>>();
  const storeFor = (value: unknown) => {
    const build = incidentBuild(value);
    let store = stores.get(build);
    if (!store) {
      if (stores.size >= 16) stores.delete(stores.keys().next().value!);
      stores.set(build, store = desktopIncidentStore(directory, build));
    }
    return store;
  };

  return {
    connect() {
      type Finish = (failed: boolean) => Promise<void>;
      const spans = new Map<number, Finish>();
      let nextSpan = 0;
      let closed = false;
      const writes = new Set<Promise<unknown>>();
      function begin({ boundary, name, parent }: Begin): Promise<Begun> {
        if (!isRegisteredTraceOperation(boundary, name) || spans.size >= 64) return Promise.resolve(null);
        const id = ++nextSpan;
        return new Promise(resolve => {
          const active = traceOperation(boundary, name, ({ traceparent }) => {
            if (!traceparent) { resolve({ disabled: true }); return; }
            const incomplete = new Promise<void>((done, reject) => {
              const wait = setTimeout(() => { void spans.get(id)?.(true); }, 180_000).unref();
              spans.set(id, async failed => {
                clearTimeout(wait);
                spans.delete(id);
                if (failed) reject(Error("Desktop operation failed."));
                else done();
                await active.catch(() => {});
              });
            });
            resolve({ span: id, traceparent });
            return incomplete;
          }, parent, true);
          void active.catch(() => resolve(null));
        });
      }

      async function request<K extends keyof DiagnosticsRequests>(op: K, params: DiagnosticsRequests[K][0]): Promise<DiagnosticsRequests[K][1]>;
      async function request(op: keyof DiagnosticsRequests, params: unknown): Promise<unknown> {
        if (closed) throw new EngineError("operation_failed", "The desktop diagnostic connection closed.");
        if (!engineRecord(params) || Buffer.byteLength(JSON.stringify(params)) > 8192) throw invalid();
        switch (op) {
          case "diagnostics.incidents.read":
            if (!fields(params, ["build"]) || (typeof params.build !== "string" || params.build.length > 40)) throw invalid();
            return storeFor(params.build).preview();
          case "diagnostics.incidents.record": {
            const event = parseIncident(params.event);
            if (!fields(params, ["build", "event"]) || typeof params.build !== "string" || params.build.length > 40 || !event) throw invalid();
            if (writes.size >= 40) throw new EngineError("operation_failed", "The desktop diagnostic receiver is busy.");
            const work = recordDesktopIncidentWithExport(storeFor(params.build).record, event);
            writes.add(work);
            try { await work; }
            finally { writes.delete(work); }
            return null;
          }
          case "diagnostics.burst.confirmation": {
            const metric = burstConfirmationMetric(params.metric);
            if (!fields(params, ["metric"]) || metric?.source !== "desktop") throw invalid();
            recordDesktopBurstConfirmation(directory, metric);
            return null;
          }
          case "diagnostics.trace.begin": {
            const { boundary, name, parent } = params;
            if (!fields(params, ["boundary", "name", "parent"]) || typeof name !== "string" || name.length > 128
              || (boundary !== "ipc" && boundary !== "client")
              || (parent !== undefined && (typeof parent !== "string" || !traceparentPattern.test(parent)))) throw invalid();
            return begin({ boundary, name, parent });
          }
          case "diagnostics.trace.end":
            if (!fields(params, ["span", "failed"]) || !engineRequestId(params.span) || typeof params.failed !== "boolean") throw invalid();
            await spans.get(params.span)?.(params.failed);
            return null;
        }
      }

      return {
        request,
        async close() {
          closed = true;
          await Promise.allSettled([...writes, ...[...spans.values()].map(finish => finish(true))]);
          await flushTelemetry();
        },
      };
    },
  };
}

/** The installed helper for older supported owners uses the same redaction and exporter as the typed channel. */
export async function desktopDiagnostics(args: string[]) {
  if (args.length !== 1) throw Error("Expected the desktop build version.");
  const build = incidentBuild(args[0]);
  const diagnostics = createDesktopDiagnosticsReceiver().connect();
  const input = createInterface({ input: process.stdin });
  try {
    for await (const line of input) {
      let id: number | null = null;
      try {
        if (line.length > 8192) throw invalid();
        const request: unknown = JSON.parse(line);
        if (!engineRecord(request) || !engineRequestId(request.id)) throw invalid();
        id = request.id;
        const { op, value } = request;
        let result: unknown = null;
        switch (op) {
          case "incident.read":
            result = await diagnostics.request("diagnostics.incidents.read", { build });
            break;
          case "incident.record": {
            const event = parseIncident(value);
            if (!event) throw invalid();
            result = await diagnostics.request("diagnostics.incidents.record", { build, event });
            break;
          }
          case "trace.begin":
            if (engineRecord(value) && (value.boundary === "ipc" || value.boundary === "client") && typeof value.name === "string")
              result = await diagnostics.request("diagnostics.trace.begin", {
                boundary: value.boundary, name: value.name,
                ...(typeof value.parent === "string" && traceparentPattern.test(value.parent) && { parent: value.parent }),
              });
            break;
          case "trace.end":
            if (engineRecord(value) && engineRequestId(value.span))
              await diagnostics.request("diagnostics.trace.end", { span: value.span, failed: value.failed === true });
            break;
          case "burst.confirmation": {
            const metric = burstConfirmationMetric(value);
            if (metric?.source === "desktop") await diagnostics.request("diagnostics.burst.confirmation", { metric });
            break;
          }
          default: throw invalid();
        }
        process.stdout.write(JSON.stringify({ id, result }) + "\n");
      } catch {
        process.stdout.write(JSON.stringify({ id, error: "The desktop diagnostic request failed." }) + "\n");
      }
    }
  } finally {
    await diagnostics.close();
  }
}
