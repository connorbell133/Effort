import type { Span, SpanContext, SpanKind } from "@opentelemetry/api";
import type { ProtobufTraceSerializer } from "@opentelemetry/otlp-transformer";
import type { Resource } from "@opentelemetry/resources";
import type { ReadableSpan, SpanProcessor } from "@opentelemetry/sdk-trace";
import { createHmac } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import commands from "../engine/commands.json" with { type: "json" };
import { isBridgeMethod } from "../shared/bridgeMethods.ts";
import { engineCapabilities } from "../shared/engineProtocol.ts";
import { telemetryAuthorization } from "./telemetryExport.ts";
import { loadTelemetryPublisherSeed } from "./telemetryIdentity.ts";

export type OperationBoundary = "cli" | "ipc" | "client" | "host";
type Authorization = ReturnType<typeof telemetryAuthorization>;
type Target = Exclude<Authorization, string>;
type TraceRecord = { target: Target; name: string; kind: SpanKind };
type DropReason = "revoked" | "overflow" | "timeout" | "transport" | "rejected";
type Active = { count: number; abort: AbortController };
const wireScope = { name: "effort.operations" };
const registered = {
  // Scorecards publish only through their explicit usage-consent path.
  cli: (name: string) => name !== "scorecard" && Object.hasOwn(commands, name),
  ipc: isBridgeMethod,
  client: (name: string) => name === "unknown" || engineCapabilities.operations.some(op => op === name),
  host: (name: string) => engineCapabilities.operations.some(op => op === name),
} satisfies Record<OperationBoundary, (name: string) => boolean>;

export function isRegisteredTraceOperation(boundary: OperationBoundary, operation: string) {
  return registered[boundary](operation);
}

export function operationTraceGrant(boundary: OperationBoundary, operation: string): Target | undefined {
  if (!isRegisteredTraceOperation(boundary, operation)) return;
  try {
    const target = telemetryAuthorization("diagnostics");
    if (typeof target !== "string") return target;
  } catch { /* A failed consent read cannot affect an operation. */ }
}

const sameTarget = (left: Target, right: Target) => left.origin === right.origin && left.token === right.token;

function remapContext(context: SpanContext, seed: Buffer, target: Target): SpanContext {
  const pseudonym = (domain: "trace" | "span", input: string) => {
    const length = domain === "trace" ? 32 : 16;
    const value = createHmac("sha256", seed)
      .update(`effort-otel-traces-v1\0${domain}\0${target.origin}\0${target.token}\0${input}`).digest("hex").slice(0, length);
    return /^0+$/.test(value) ? value.slice(1) + "1" : value;
  };
  return { traceId: pseudonym("trace", context.traceId), spanId: pseudonym("span", context.spanId), traceFlags: 1, isRemote: context.isRemote === true };
}

function safeSpan(span: ReadableSpan, record: TraceRecord, seed: Buffer, resource: Resource): ReadableSpan {
  const context = remapContext(span.spanContext(), seed, record.target);
  return {
    name: record.name, kind: record.kind, resource, instrumentationScope: wireScope,
    spanContext: () => context,
    parentSpanContext: span.parentSpanContext && remapContext(span.parentSpanContext, seed, record.target),
    startTime: [...span.startTime], endTime: [...span.endTime], duration: [...span.duration], ended: true,
    status: { code: span.status.code === 2 ? 2 : 1 },
    attributes: {}, events: [], links: [], droppedAttributesCount: 0, droppedEventsCount: 0, droppedLinksCount: 0,
  };
}

async function acknowledgement(response: Response): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const bytes = new Uint8Array(8192);
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return bytes.subarray(0, offset);
      if (offset + value.length > bytes.length) throw Error("Oversize OTLP acknowledgement");
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); }
}

/** The processor accepts only spans explicitly opened by Effort's operation boundary. */
export class OperationTraceDelivery {
  private readonly marked = new WeakMap<object, TraceRecord>();
  private readonly rows: ReadableSpan[] = [];
  private target?: Target;
  private active?: Active;
  private timer?: NodeJS.Timeout;
  private watcher?: NodeJS.Timeout;
  private seed?: Buffer;
  private resource?: Resource;
  private sent = 0;
  private readonly dropped = { revoked: 0, overflow: 0, timeout: 0, transport: 0, rejected: 0 };
  private readonly load: NodeJS.Require;

  constructor(load: NodeJS.Require) { this.load = load; }

  readonly processor: SpanProcessor = {
    onStart() {},
    onEnd: span => this.accept(span),
    async forceFlush() {}, // Signal queues share the explicit process exit budget in flushTelemetry.
    async shutdown() {},
  };

  track(span: Span, target: Target, name: string, kind: SpanKind) {
    this.marked.set(span, { target, name, kind });
  }

  stats() {
    return { pending: this.rows.length + (this.active?.count ?? 0), sent: this.sent, dropped: { ...this.dropped } };
  }

  flush(budget: number): Promise<void> | undefined {
    if (this.rows.length || this.active?.count) return this.drain(budget);
  }

  private async drain(budget: number) {
    const deadline = performance.now() + budget;
    while (performance.now() < deadline && (this.rows.length || this.active?.count)) {
      this.start();
      if (this.rows.length || this.active?.count) await delay(Math.min(10, Math.max(0, deadline - performance.now())));
    }
    if (this.rows.length || this.active?.count) this.discard("timeout");
  }

  private discard(reason: DropReason) {
    this.dropped[reason] += this.rows.length;
    this.rows.length = 0;
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.active?.count) {
      this.dropped[reason] += this.active.count;
      this.active.count = 0;
      this.active.abort.abort();
    }
    this.stopWatcher();
  }

  private refresh() {
    let authorization: Authorization = "no_consent";
    try { authorization = telemetryAuthorization("diagnostics"); } catch { /* Fail closed. */ }
    const target = typeof authorization === "string" ? undefined : authorization;
    if (this.target && (!target || !sameTarget(this.target, target))) this.discard("revoked");
    this.target = target;
    return target;
  }

  private accept(span: ReadableSpan) {
    const record = this.marked.get(span);
    if (!record) return;
    this.marked.delete(span);
    const target = this.refresh();
    if (!target || !sameTarget(target, record.target)) {
      this.dropped.revoked++;
      return;
    }
    if (this.rows.length + (this.active?.count ?? 0) >= 64) {
      this.dropped.overflow++;
      return;
    }
    try {
      this.seed ??= loadTelemetryPublisherSeed();
      const { resourceFromAttributes } = this.load("@opentelemetry/resources") as typeof import("@opentelemetry/resources");
      this.resource ??= resourceFromAttributes({ "service.name": "effort" });
      this.rows.push(safeSpan(span, record, this.seed, this.resource));
    } catch {
      this.dropped.transport++;
      return;
    }
    this.schedule();
    this.watcher ??= setInterval(() => this.refresh(), 50).unref();
  }

  private stopWatcher() {
    if (this.rows.length || this.active?.count) return;
    clearInterval(this.watcher);
    this.watcher = undefined;
  }

  private schedule() {
    if (!this.timer && this.rows.length && !this.active) this.timer = setTimeout(() => this.start(), 0).unref();
  }

  private start() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.active || !this.rows.length) return;
    const target = this.refresh();
    const rows = this.rows.splice(0, 16);
    if (!target || !rows.length) return;
    const active = { count: rows.length, abort: new AbortController() };
    this.active = active;
    void this.send(target, rows, active).finally(() => {
      this.active = undefined;
      this.schedule();
      this.stopWatcher();
    });
  }

  private async send(target: Target, rows: ReadableSpan[], active: Active) {
    let timedOut = false;
    const deadline = setTimeout(() => { timedOut = true; active.abort.abort(); }, 1000).unref();
    try {
      const { ProtobufTraceSerializer: codec } = this.load("@opentelemetry/otlp-transformer") as { ProtobufTraceSerializer: typeof ProtobufTraceSerializer };
      const body = codec.serializeRequest(rows);
      const response = await fetch(new URL("/i/v1/traces", target.origin), {
        method: "POST", body: body && new Uint8Array(body), redirect: "error", signal: active.abort.signal,
        headers: { "Content-Type": "application/x-protobuf", Authorization: "Bearer " + target.token },
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        this.dropped.rejected += active.count;
        return;
      }
      const bytes = await acknowledgement(response);
      if (!active.count) return;
      const rejected = Number(codec.deserializeResponse(bytes).partialSuccess?.rejectedSpans ?? 0);
      if (!Number.isInteger(rejected) || rejected < 0 || rejected > active.count) throw Error("Invalid OTLP rejection count");
      this.sent += active.count - rejected;
      this.dropped.rejected += rejected;
    } catch {
      this.dropped[timedOut ? "timeout" : "transport"] += active.count;
    } finally { clearTimeout(deadline); }
  }
}
