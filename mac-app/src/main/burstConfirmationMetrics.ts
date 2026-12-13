import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BURST_CONFIRMATION_LIMIT, burstConfirmationMetric, validBurstConfirmationId, type BurstConfirmationMetric } from "../shared/burstConfirmationMetrics.ts";

const directory = (stateDir: string) => join(stateDir, "burst-confirmation-metrics");
const pathFor = (dir: string, id: string) => join(dir, id + ".json");

function readMetric(dir: string, id: string): BurstConfirmationMetric | null {
  const path = pathFor(dir, id);
  try {
    if (statSync(path).size > 1024) return null;
    const metric = burstConfirmationMetric(JSON.parse(readFileSync(path, "utf8")));
    return metric?.id === id && metric.source === "desktop" ? metric : null;
  } catch { return null; }
}

export function readDesktopBurstConfirmationMetrics(stateDir: string): BurstConfirmationMetric[] {
  const dir = directory(stateDir);
  let names: string[];
  try { names = readdirSync(dir); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const rows = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    if (!validBurstConfirmationId(id)) continue;
    const row = readMetric(dir, id);
    if (row) rows.push(row);
  }
  return rows.sort((a, b) => b.submittedAt - a.submittedAt);
}

/** Desktop-only writer. A renderer cannot select a path or submit any operation details. */
export function recordDesktopBurstConfirmation(stateDir: string, value: unknown) {
  const row = burstConfirmationMetric(value);
  if (!row || row.source !== "desktop") return;
  const dir = directory(stateDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const previous = readMetric(dir, row.id);
  if (previous && (previous.submittedAt !== row.submittedAt || previous.build !== row.build
    || previous.observedAt > row.observedAt || previous.status === "confirmed")) return;
  if (!previous && row.status !== "pending") return;
  const temp = join(dir, "." + randomUUID());
  try {
    writeFileSync(temp, JSON.stringify(row), { mode: 0o600, flag: "wx" });
    renameSync(temp, pathFor(dir, row.id));
  } finally { rmSync(temp, { force: true }); }
  if (!previous && readdirSync(dir).length > BURST_CONFIRMATION_LIMIT) {
    for (const extra of readDesktopBurstConfirmationMetrics(stateDir).slice(BURST_CONFIRMATION_LIMIT))
      rmSync(pathFor(dir, extra.id), { force: true });
  }
}
