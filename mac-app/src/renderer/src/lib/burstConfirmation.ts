import type { BoardRevision, BurstCreateReceipt, BurstCreateResult, EffortHome } from "../../../shared/effort";
import type { BurstConfirmationMetric, BurstPresentation } from "../../../shared/burstConfirmationMetrics";
import { version } from "../../../../package.json";
import { isElectron } from "../env";
import { refreshEffortHome } from "./api";
import { api, sampleData } from "./bridge";
import { saveBurstConfirmationMetric } from "./burstConfirmationMetrics";
import { captureIncident, createIncidentCorrelation } from "./incidents";

const sampleEvery = 200;
const suspension = 2000;
const confirmationWindow = 5000;
const lateWindow = 30_000;
const pendingWindow = 130_000;
const receiptGrace = 1500;

type Target = { kind: "block" | "queue"; id: string };
type Cause = "not_in_board" | "render_missing" | "notification_missing";
type Revision = "unchanged" | "advanced" | "unavailable";
type View = { root: HTMLElement; board: () => EffortHome | null };
type Attempt = {
  effort: string;
  requestId: string;
  dashboard: View;
  metric: BurstConfirmationMetric;
  correlation: ReturnType<typeof createIncidentCorrelation>;
  submitted: number;
  baseline: BoardRevision | undefined;
  receipt?: { at: number; target: Target };
  toast: boolean;
  rendered: boolean;
  incident?: { at: number; cause: Cause };
  checkingUntil?: number;
};

const dashboards = new Map<string, View>();
const attempts = new Map<string, Attempt>();
const markers = new WeakMap<HTMLElement, { effort: string; target: Target }>();
let timer: ReturnType<typeof setInterval> | undefined;
let previousSample: { wall: number; mono: number };

const foreground = () => document.visibilityState === "visible" && document.hasFocus();
const time = () => ({ wall: Date.now(), mono: performance.now() });
const interrupted = (last: ReturnType<typeof time>, now: ReturnType<typeof time>) =>
  now.mono - last.mono > suspension || now.wall - last.wall > suspension || now.wall < last.wall;
const visibleElement = (node: HTMLElement) =>
  node.getClientRects().length > 0 && !node.closest("[inert], [aria-hidden=true]")
  && (node.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? getComputedStyle(node).visibility === "visible");
const sameTarget = (a: Target, b: Target) => a.kind === b.kind && a.id === b.id;
const targetFor = (result: BurstCreateResult): Target => result.phase === "started"
  ? { kind: "block", id: result.block } : { kind: "queue", id: result.queueId };

/** Capture a committed row for comparison in memory. The DOM marker has no identifier. */
export function burstConfirmationRow(effort: string, kind: Target["kind"], id?: string) {
  return (node: HTMLElement | null) => {
    if (node && id) markers.set(node, { effort, target: { kind, id } });
  };
}

export function watchBurstDashboard(effort: string, root: HTMLElement, board: View["board"]) {
  const view = { root, board };
  dashboards.set(effort, view);
  return () => {
    if (dashboards.get(effort) === view) dashboards.delete(effort);
    for (const attempt of attempts.values()) if (attempt.dashboard === view) finish(attempt, "excluded");
  };
}

function save(attempt: Attempt, status: BurstPresentation, elapsedMs: number | null = null) {
  const observedAt = Date.now();
  const recoveredAt = status === "confirmed" && attempt.metric.status === "unconfirmed" ? observedAt : null;
  attempt.metric = { ...attempt.metric, observedAt, status, elapsedMs, recoveredAt };
  if (window.desktopBridge?.recordBurstConfirmation) {
    void window.desktopBridge.recordBurstConfirmation(attempt.metric).catch(() => {});
    return;
  }
  try { saveBurstConfirmationMetric(attempt.metric, localStorage); } catch { /* The view still works without storage. */ }
}

function finish(attempt: Attempt, status?: BurstPresentation) {
  if (status && !attempt.rendered && !attempt.incident) save(attempt, status);
  attempts.delete(attempt.requestId);
  if (attempts.size) return;
  clearInterval(timer);
  timer = undefined;
  document.removeEventListener("visibilitychange", exclude);
  document.removeEventListener("freeze", exclude);
  window.removeEventListener("blur", exclude);
  window.removeEventListener("pagehide", exclude);
}

function exclude() {
  for (const attempt of attempts.values()) finish(attempt, "excluded");
}

export function watchBurstSubmission(effort: string, requestId: string) {
  const dashboard = dashboards.get(effort);
  if (sampleData || !dashboard || !foreground() || attempts.size >= 32) return;
  const { wall, mono } = time();
  if (timer && interrupted(previousSample, { wall, mono })) exclude();
  let correlation: Attempt["correlation"];
  try { correlation = createIncidentCorrelation(); } catch { return; }
  const attempt: Attempt = {
    dashboard, effort, requestId, correlation, submitted: mono, baseline: dashboard.board()?.revision,
    metric: {
      id: correlation, submittedAt: wall, observedAt: wall, source: isElectron ? "desktop" : "browser",
      build: version, phase: null, status: "pending", elapsedMs: null, recoveredAt: null,
    },
    toast: false, rendered: false,
  };
  attempts.set(requestId, attempt);
  save(attempt, "pending");
  if (timer) return;
  previousSample = { wall, mono };
  timer = setInterval(tick, sampleEvery);
  document.addEventListener("visibilitychange", exclude);
  document.addEventListener("freeze", exclude);
  window.addEventListener("blur", exclude);
  window.addEventListener("pagehide", exclude);
}

/** Only an exact positive typed result establishes server-side success. */
export function watchBurstReceipt(effort: string, requestId: string, result: string | BurstCreateReceipt) {
  const attempt = attempts.get(requestId);
  if (!attempt || attempt.effort !== effort) return;
  if (typeof result === "string" || result.phase === "failed") { finish(attempt, "unknown"); return; }
  if ("message" in result || result.requestId !== requestId || result.effort !== effort || attempt.receipt) return;
  attempt.receipt = { at: performance.now(), target: targetFor(result) };
  attempt.metric.phase = result.phase === "started" ? "started" : "queued";
  save(attempt, "pending");
  return () => { if (foreground()) attempt.toast = true; };
}

function presentInBoard(board: EffortHome | null, target: Target): boolean {
  return target.kind === "block" ? !!board?.blocks.some(block => block.id === target.id)
    : !!board?.queue?.some(entry => entry.identity === target.id);
}

function renderedInView(attempt: Attempt, target: Target): boolean {
  for (const node of attempt.dashboard.root.querySelectorAll<HTMLElement>("[data-burst-confirmation-row]")) {
    const marker = markers.get(node);
    if (marker?.effort === attempt.effort && sameTarget(target, marker.target) && visibleElement(node)) return true;
  }
  return false;
}

function revisionAfter(first?: BoardRevision, current?: BoardRevision): Revision {
  if (!first || !current) return "unavailable";
  return first.epoch !== current.epoch || current.sequence > first.sequence ? "advanced" : "unchanged";
}

function incident(attempt: Attempt, code: "ui.stale-view" | "ui.notification-failed" | "ui.recovered", cause: Cause) {
  captureIncident({
    code, correlation: attempt.correlation, frame: "ui.burst-confirmation", phase: attempt.metric.phase!,
    revision: revisionAfter(attempt.baseline, attempt.dashboard.board()?.revision), cause,
  });
}

function checkQueuePromotion(attempt: Attempt, now: number): boolean {
  if (attempt.checkingUntil !== undefined || !api.operationLookup || attempt.receipt?.target.kind !== "queue") return false;
  attempt.checkingUntil = now + receiptGrace;
  void api.operationLookup(attempt.effort, attempt.requestId).then(receipt => {
    if (attempts.get(attempt.requestId) !== attempt) return;
    const result = receipt?.result;
    if (result?.phase === "started" && result.requestId === attempt.requestId && result.effort === attempt.effort)
      attempt.receipt!.target = targetFor(result);
  }).catch(() => {}).finally(() => { attempt.checkingUntil = 0; });
  return true;
}

function sample(attempt: Attempt, now: number) {
  const { receipt, dashboard } = attempt;
  if (!dashboard.root.isConnected || dashboards.get(attempt.effort) !== dashboard) { finish(attempt, "excluded"); return; }
  if (!receipt) {
    if (now - attempt.submitted >= pendingWindow) finish(attempt, "unknown");
    return;
  }
  const board = dashboard.board();
  const present = presentInBoard(board, receipt.target);
  const visible = visibleElement(dashboard.root);
  if (visible && !attempt.rendered && present && renderedInView(attempt, receipt.target)) {
    attempt.rendered = true;
    save(attempt, "confirmed", Math.round(now - attempt.submitted));
  }
  const previous = attempt.incident;
  if (previous) {
    const recovered = previous.cause === "notification_missing" ? attempt.toast : attempt.rendered;
    if (recovered) {
      incident(attempt, "ui.recovered", previous.cause);
      finish(attempt);
    } else if (now - previous.at >= lateWindow) finish(attempt);
    return;
  }
  if (attempt.rendered && attempt.toast) { finish(attempt); return; }
  if (now - receipt.at < confirmationWindow) return;
  if (!visible) { finish(attempt, "excluded"); return; }
  if (!attempt.rendered && !present && checkQueuePromotion(attempt, now)) return;
  if (attempt.checkingUntil && attempt.checkingUntil > now) return;
  const cause = attempt.rendered ? "notification_missing" : present ? "render_missing" : "not_in_board";
  attempt.incident = { at: now, cause };
  incident(attempt, attempt.rendered ? "ui.notification-failed" : "ui.stale-view", cause);
  if (!attempt.rendered) {
    save(attempt, "unconfirmed");
    void refreshEffortHome(attempt.effort);
  }
}

function tick() {
  const now = time();
  const last = previousSample;
  previousSample = now;
  // Some platforms pause monotonic time in sleep, others advance it. Either gap invalidates the foreground sample.
  if (!foreground() || interrupted(last, now)) {
    exclude();
    return;
  }
  for (const attempt of attempts.values()) sample(attempt, now.mono);
}
