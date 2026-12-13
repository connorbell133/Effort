// The Session tab's arithmetic: token counts, durations, and what a reported limit means now. Pure, for the tests.
import type { BlockSession } from "../../../../../../engine/node/src/shared/effort";

/** t3code's formatContextWindowTokens (lib/contextWindow.ts), with millions: 940, 9.4k, 94k, 9.4M. */
export function formatTokens(n: number): string {
  if (n < 1_000) return `${Math.round(n)}`;
  if (n < 10_000) return `${(Math.round(n / 100) / 10).toString()}k`;
  if (n < 999_500) return `${Math.round(n / 1_000)}k`;
  if (n < 10_000_000) return `${(Math.round(n / 100_000) / 10).toString()}M`;
  return `${Math.round(n / 1_000_000)}M`;
}

/** t3code's formatDuration (usageLimitsCopy.ts): 2d 3h, 4h 12m, 7m. */
export function formatDuration(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m % 60}m`;
  return `${m}m`;
}

/** "just now", "4m ago", "2h 5m ago"; null for no time. */
export function ago(at: string | null, now: number): string | null {
  const t = at ? Date.parse(at) : NaN;
  if (Number.isNaN(t)) return null;
  return now - t < 60_000 ? "just now" : `${formatDuration(now - t)} ago`;
}

export type Tone = "error" | "warning" | null;

/** The context bar: percent used when the window is known (t3code's tones: 80% warns, 90% errors). */
export function contextView(c: NonNullable<BlockSession["context"]>) {
  const used = c.window ? Math.round(Math.max(0, Math.min(100, (c.used / c.window) * 100))) : null;
  return {
    used,
    tone: (used === null ? null : used >= 90 ? "error" : used >= 80 ? "warning" : null) as Tone,
    value: c.window ? `${formatTokens(c.used)} / ${formatTokens(c.window)}` : formatTokens(c.used),
  };
}

/**
 * One limit window as it stands now: room left, or, once its reset time has passed since it was reported, nothing
 * known (the next report says the new number). t3code's tones: 20% left warns, 10% errors.
 */
export function limitView(w: NonNullable<BlockSession["limits"]>["windows"][number], now: number) {
  const resetsAt = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  const reset = !Number.isNaN(resetsAt) && resetsAt <= now;
  const left = Math.round(Math.max(0, Math.min(100, 100 - w.usedPercent)));
  return {
    left: reset ? null : left,
    tone: (reset ? null : left <= 10 ? "error" : left <= 20 ? "warning" : null) as Tone,
    value: reset ? "reset" : `${left}% left`,
    detail: reset
      ? `Reset ${formatDuration(now - resetsAt)} ago: its new usage comes with the next turn`
      : Number.isNaN(resetsAt)
        ? null
        : `Resets in ${formatDuration(resetsAt - now)} · ${new Date(resetsAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`,
  };
}

/** Its subagents split: running ones show, the rest fold. */
export function splitSubagents(subs: BlockSession["subagents"]) {
  return { running: subs.filter((s) => s.state === "running"), rest: subs.filter((s) => s.state !== "running") };
}
