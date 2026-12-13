import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import commands from "../engine/commands.json" with { type: "json" };
import type { IncidentEvent } from "../shared/incidents.ts";
import { readTelemetryConsent } from "./telemetryConsent.ts";

const channels = ["diagnostics", "usage"] as const;
type Channel = typeof channels[number];
const dropReasons = ["not_configured", "no_consent", "revoked", "overflow", "timeout", "transport", "rejected"] as const;
type DropReason = typeof dropReasons[number];

export const remoteDiagnosticKinds = ["renderer_error", "renderer_gone", "renderer_hang", "main_failure", "delivery_not_visible", "notification_failed"] as const;
export type RemoteDiagnosticKind = typeof remoteDiagnosticKinds[number];
export type RemoteUsageOutcome = "success" | "failure" | "cancelled" | "unknown";
const usageOutcomes = new Set<string>(["success", "failure", "cancelled", "unknown"]);
const diagnosticKinds = new Set<string>(remoteDiagnosticKinds);

type Row =
  | { channel: "diagnostics"; kind: RemoteDiagnosticKind; time: number }
  | { channel: "usage"; command: string; outcome: RemoteUsageOutcome; time: number };
type Target = { origin: string; token: string };
type Authorization = Target | "not_configured" | "no_consent";
type Stats = { sent: number; pending: number; dropped: Record<DropReason, number> };
type Active = { abort: AbortController; dropped?: DropReason };
type Queue = {
  rows: Row[];
  schedule?: NodeJS.Timeout;
  active?: Active;
  target?: Target;
  sent: number;
  dropped: Record<DropReason, number>;
};

const newQueue = (): Queue => ({
  rows: [], sent: 0, dropped: { not_configured: 0, no_consent: 0, revoked: 0, overflow: 0, timeout: 0, transport: 0, rejected: 0 },
});
const tokenPattern = /^phc_[a-zA-Z0-9_-]{1,200}$/;

export function telemetryAuthorization(channel: Channel): Authorization {
  const token = process.env.REX_EFFORT_POSTHOG_PROJECT_TOKEN;
  if (!token || !tokenPattern.test(token)) return "not_configured";
  const consent = readTelemetryConsent();
  if (!consent[channel]) return "no_consent";
  const origin = consent.region === "local" ? consent.origin : `https://${consent.region}.i.posthog.com`;
  return { origin, token };
}

function logPayload(row: Extract<Row, { channel: "diagnostics" }>) {
  const text = (key: string, stringValue: string) => ({ key, value: { stringValue } });
  return { resourceLogs: [{
    resource: { attributes: [text("service.name", "effort")] },
    scopeLogs: [{
      scope: { name: "effort.diagnostics" },
      logRecords: [{
        timeUnixNano: (BigInt(row.time) * 1_000_000n).toString(),
        severityNumber: 17,
        body: { stringValue: "effort.incident" },
        attributes: [text("incident.kind", row.kind)],
      }],
    }],
  }] };
}

function usagePayload(row: Extract<Row, { channel: "usage" }>, token: string, distinctId: string) {
  return {
    api_key: token,
    event: "effort_command_outcome",
    distinct_id: distinctId,
    timestamp: new Date(row.time).toISOString(),
    properties: {
      command: row.command,
      outcome: row.outcome,
      $process_person_profile: false,
      $geoip_disable: true,
    },
  };
}

// The response provides acknowledgement only. Bound its size and never retain its text in diagnostics.
export async function readTelemetryAcknowledgement(response: Response): Promise<unknown> {
  if (!response.body) return {};
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let data = "";
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 8192) throw Error("Oversize telemetry acknowledgement");
      data += decoder.decode(value, { stream: true });
    }
    data += decoder.decode();
    return data ? JSON.parse(data) : {};
  } finally {
    await reader.cancel().catch(() => {});
  }
}

type Options = {
  authorize?: (channel: Channel) => Authorization;
  maxPending?: number;
  requestMs?: number;
  consentCheckMs?: number;
};

/** One process-local queue per opt-in, with at most one in-flight request in each. */
export class TelemetryDelivery {
  private readonly queues = { diagnostics: newQueue(), usage: newQueue() };
  private readonly options: Options;
  private distinctId?: string;
  private watcher?: NodeJS.Timeout;

  constructor(options: Options = {}) {
    this.options = options;
  }

  diagnostic(kind: unknown) {
    if (typeof kind !== "string" || !diagnosticKinds.has(kind)) return;
    this.enqueue({ channel: "diagnostics", kind: kind as RemoteDiagnosticKind, time: Date.now() });
  }

  usage(command: unknown, outcome: unknown) {
    if (typeof command !== "string" || !Object.hasOwn(commands, command)
      || typeof outcome !== "string" || !usageOutcomes.has(outcome)) return;
    this.enqueue({ channel: "usage", command, outcome: outcome as RemoteUsageOutcome, time: Date.now() });
  }

  stats(): Record<Channel, Stats> {
    const read = (c: Channel): Stats => {
      const queue = this.queues[c];
      return { sent: queue.sent, pending: this.pending(queue), dropped: { ...queue.dropped } };
    };
    return { diagnostics: read("diagnostics"), usage: read("usage") };
  }

  hasWork(): boolean {
    return channels.some(channel => this.pending(this.queues[channel]) > 0);
  }

  async flush(budgetMs: number) {
    const deadline = performance.now() + budgetMs;
    while (this.hasWork() && performance.now() < deadline) {
      for (const channel of channels) this.start(channel);
      if (this.hasWork()) await delay(Math.min(10, Math.max(0, deadline - performance.now())));
    }
    if (this.hasWork()) {
      for (const channel of channels) this.discard(this.queues[channel], "timeout");
      this.stopWatcher();
    }
  }

  private pending(queue: Queue): number {
    return queue.rows.length + Number(!!queue.active && !queue.active.dropped);
  }

  private discard(queue: Queue, reason: DropReason) {
    queue.dropped[reason] += queue.rows.length;
    queue.rows.length = 0;
    clearTimeout(queue.schedule);
    queue.schedule = undefined;
    if (queue.active && !queue.active.dropped) {
      queue.active.dropped = reason;
      queue.dropped[reason]++;
      queue.active.abort.abort();
    }
  }

  private refresh(channel: Channel): Authorization {
    const queue = this.queues[channel];
    let grant: Authorization;
    try {
      grant = (this.options.authorize ?? telemetryAuthorization)(channel);
    } catch {
      grant = "no_consent";
    }
    if (typeof grant === "string" || (queue.target && (queue.target.origin !== grant.origin || queue.target.token !== grant.token))) {
      this.discard(queue, "revoked");
      if (channel === "usage") this.distinctId = undefined;
    }
    queue.target = typeof grant === "string" ? undefined : grant;
    return grant;
  }

  private enqueue(row: Row) {
    const queue = this.queues[row.channel];
    const grant = this.refresh(row.channel);
    if (typeof grant === "string") {
      queue.dropped[grant]++;
      return;
    }
    if (this.pending(queue) >= (this.options.maxPending ?? 64)) {
      queue.dropped.overflow++;
      return;
    }
    queue.rows.push(row);
    this.schedule(row.channel);
    this.watcher ??= setInterval(() => {
      for (const channel of channels) {
        if (this.pending(this.queues[channel])) this.refresh(channel);
      }
      this.stopWatcher();
    }, this.options.consentCheckMs ?? 50).unref();
  }

  private stopWatcher() {
    if (this.hasWork()) return;
    clearInterval(this.watcher);
    this.watcher = undefined;
  }

  private schedule(channel: Channel) {
    const queue = this.queues[channel];
    if (!queue.active && queue.rows.length && !queue.schedule)
      queue.schedule = setTimeout(() => this.start(channel), 0).unref();
  }

  private start(channel: Channel) {
    const queue = this.queues[channel];
    clearTimeout(queue.schedule);
    queue.schedule = undefined;
    if (queue.active || !queue.rows.length) return;
    const target = this.refresh(channel);
    const row = queue.rows.shift();
    if (typeof target === "string" || !row) return;
    const active = { abort: new AbortController() };
    queue.active = active;
    void this.send(queue, row, target, active).finally(() => {
      queue.active = undefined;
      this.schedule(channel);
      this.stopWatcher();
    });
  }

  private async send(queue: Queue, row: Row, target: Target, active: Active) {
    const deadline = setTimeout(() => {
      if (!active.dropped) {
        active.dropped = "timeout";
        queue.dropped.timeout++;
        active.abort.abort();
      }
    }, this.options.requestMs ?? 1000).unref();
    try {
      const diagnostics = row.channel === "diagnostics";
      const body = diagnostics ? logPayload(row) : usagePayload(row, target.token, this.distinctId ??= randomUUID());
      const response = await fetch(new URL(diagnostics ? "/i/v1/logs" : "/i/v0/e/", target.origin), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(diagnostics ? { Authorization: "Bearer " + target.token } : {}),
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: active.abort.signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (!active.dropped) queue.dropped.rejected++;
        return;
      }
      const result = await readTelemetryAcknowledgement(response) as { status?: unknown; partialSuccess?: { rejectedLogRecords?: unknown } };
      if (active.dropped) return;
      const accepted = diagnostics ? !(Number(result?.partialSuccess?.rejectedLogRecords) > 0) : result?.status === 1;
      if (accepted) queue.sent++;
      else queue.dropped.rejected++;
    } catch {
      if (!active.dropped) queue.dropped.transport++;
    } finally {
      clearTimeout(deadline);
    }
  }
}

const remote = new TelemetryDelivery();

// Incident owners call this once after accepting a local incident, never from a generic exception handler.
export const recordRemoteDiagnostic = (kind: unknown) => remote.diagnostic(kind);

const diagnosticKindsByIncident: Record<IncidentEvent["code"], RemoteDiagnosticKind | null> = {
  "renderer.bootstrap": "renderer_error",
  "renderer.error": "renderer_error",
  "renderer.rejection": "renderer_error",
  "renderer.boundary": "renderer_error",
  "electron.renderer-crash": "renderer_gone",
  "electron.renderer-oom": "renderer_gone",
  "electron.renderer-killed": "renderer_gone",
  "electron.renderer-launch-failed": "renderer_gone",
  "electron.renderer-integrity": "renderer_gone",
  "electron.renderer-abnormal": "renderer_gone",
  "electron.renderer-hang": "renderer_hang",
  "ui.stale-view": "delivery_not_visible",
  "ui.notification-failed": "notification_failed",
  "ui.recovered": null,
};

/** Only the owner that accepted the local occurrence can send its static diagnostic category. */
export async function recordDesktopIncidentWithExport(record: (event: IncidentEvent) => Promise<boolean>, event: IncidentEvent) {
  if (await record(event)) recordRemoteDiagnostic(diagnosticKindsByIncident[event.code]);
}

// The durable command recorder supplies its independently observed outcome; trace sampling does not drive usage.
export const recordRemoteUsage = (command: unknown, outcome: unknown) => remote.usage(command, outcome);
export const telemetryDeliveryStats = () => remote.stats();
export const flushRemoteTelemetry = (budgetMs: number) => remote.hasWork() ? remote.flush(budgetMs) : undefined;
