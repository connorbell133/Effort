import { createInterface } from "node:readline";
import { recordDesktopBurstConfirmation } from "../adapters/burstConfirmationMetrics.ts";
import { desktopIncidentStore } from "../adapters/incidentStore.ts";
import { engineRecord, engineRequestId } from "../shared/engineProtocol.ts";
import { incidentBuild, parseIncident } from "../shared/incidents.ts";
import { recordDesktopIncidentWithExport } from "../node/telemetryExport.ts";
import { flushTelemetry, traceOperation } from "../node/telemetry.ts";
import { isRegisteredTraceOperation } from "../node/telemetryTraces.ts";
import { stateDir } from "./core.ts";

/** Local diagnostics keep their storage and opt-in exporter without requiring a running session owner. */
export async function desktopDiagnostics(args: string[]) {
  if (args.length !== 1) throw Error("Expected the desktop build version.");
  const store = desktopIncidentStore(stateDir, incidentBuild(args[0]));
  const input = createInterface({ input: process.stdin });
  const spans = new Map<number, (failed: boolean) => Promise<void>>();
  const begin = (id: number, value: unknown) => {
    if (!engineRecord(value) || typeof value.name !== "string" || (value.boundary !== "ipc" && value.boundary !== "client")
      || !isRegisteredTraceOperation(value.boundary, value.name) || spans.size >= 64) return null;
    const { boundary, name, parent } = value;
    let finish: ((error?: Error) => void) | undefined;
    return new Promise<{ span: number; traceparent: string } | { disabled: true } | null>(resolve => {
      const active = traceOperation(boundary, name, ({ traceparent }) => {
        if (!traceparent) { resolve({ disabled: true }); return; }
        const incomplete = new Promise<void>((done, reject) => {
          finish = error => error ? reject(error) : done();
        });
        const wait = setTimeout(() => { void spans.get(id)?.(true); }, 180_000).unref();
        spans.set(id, async failed => {
          clearTimeout(wait);
          spans.delete(id);
          finish?.(failed ? Error("Desktop operation failed.") : undefined);
          await active.catch(() => {});
        });
        resolve({ span: id, traceparent });
        return incomplete;
      }, parent, true);
      void active.catch(() => resolve(null));
    });
  };
  for await (const line of input) {
    let id: number | null = null;
    try {
      if (line.length > 8192) throw Error("Desktop diagnostic request is too large.");
      const request: unknown = JSON.parse(line);
      if (!engineRecord(request) || !engineRequestId(request.id)) throw Error("Invalid desktop diagnostic request.");
      id = request.id;
      let result: unknown = null;
      switch (request.op) {
        case "incident.read":
          result = await store.preview();
          break;
        case "incident.record": {
          const incident = parseIncident(request.value);
          if (!incident) throw Error("Invalid desktop incident.");
          await recordDesktopIncidentWithExport(store.record, incident);
          break;
        }
        case "trace.begin":
          result = await begin(id, request.value);
          break;
        case "trace.end":
          if (engineRecord(request.value) && engineRequestId(request.value.span))
            await spans.get(request.value.span)?.(request.value.failed === true);
          break;
        case "burst.confirmation":
          recordDesktopBurstConfirmation(stateDir, request.value);
          break;
        default: throw Error("Unknown desktop diagnostic operation.");
      }
      process.stdout.write(JSON.stringify({ id, result }) + "\n");
    } catch {
      process.stdout.write(JSON.stringify({ id, error: "The desktop diagnostic request failed." }) + "\n");
    }
  }
  await Promise.all([...spans.values()].map(finish => finish(true)));
  await flushTelemetry();
}
