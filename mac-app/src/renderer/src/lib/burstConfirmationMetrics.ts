import { BURST_CONFIRMATION_LIMIT, burstConfirmationMetric, type BurstConfirmationMetric } from "../../../../../engine/node/src/shared/burstConfirmationMetrics.ts";

export const BURST_CONFIRMATION_PREFIX = "effort.analytics.burst-confirmation.v1:";

type MetricStorage = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;

export function readBurstConfirmationMetrics(storage: MetricStorage): BurstConfirmationMetric[] {
  const result: BurstConfirmationMetric[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(BURST_CONFIRMATION_PREFIX)) continue;
    try {
      const row = burstConfirmationMetric(JSON.parse(storage.getItem(key) ?? "null"));
      if (row && key === BURST_CONFIRMATION_PREFIX + row.id) result.push(row);
    } catch { /* Ignore an unavailable or malformed entry. */ }
  }
  return result.sort((a, b) => b.submittedAt - a.submittedAt);
}

/** Per-observation keys let app windows write independently without overwriting a sibling's sample. */
export function saveBurstConfirmationMetric(row: BurstConfirmationMetric, storage: MetricStorage) {
  const stored = burstConfirmationMetric(row);
  if (!stored) return;
  try {
    storage.setItem(BURST_CONFIRMATION_PREFIX + stored.id, JSON.stringify(stored));
    for (const extra of readBurstConfirmationMetrics(storage).slice(BURST_CONFIRMATION_LIMIT))
      storage.removeItem(BURST_CONFIRMATION_PREFIX + extra.id);
  } catch { /* The confirmation and its cleanup must still work when browser storage is unavailable. */ }
}
