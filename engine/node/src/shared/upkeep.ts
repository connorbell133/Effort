export type UpkeepAction = "retire" | "sweep" | "close";

export interface UpkeepRequest {
  effort: string;
  action: UpkeepAction;
  block?: string;
  exactBlock?: boolean;
  skip?: string[];
}

export interface UpkeepSelection {
  id: string;
  fingerprint: string;
}

export interface UpkeepResource extends UpkeepSelection {
  label: string;
  skipKey?: string;
}

export interface UpkeepPreview {
  lines: string[];
  resources: UpkeepResource[];
}

export interface UpkeepOutcome {
  id: string;
  label: string;
  status: "applied" | "kept" | "stale" | "failed";
  reason?: string;
}

export interface UpkeepResult {
  lines: string[];
  resources: UpkeepOutcome[];
}

export const validUpkeepAction = (value: unknown): value is UpkeepAction =>
  value === "retire" || value === "sweep" || value === "close";

const fingerprint = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export const validUpkeepSelection = (value: unknown): value is UpkeepSelection[] =>
  Array.isArray(value) && value.length <= 2000 && value.every(item => item && typeof item === "object"
    && Object.keys(item).length === 2 && fingerprint(item.id) && fingerprint(item.fingerprint))
    && new Set(value.map(item => item.id)).size === value.length;

export const validUpkeepSkip = (value: unknown): value is string[] | undefined =>
  value === undefined || (Array.isArray(value) && value.length <= 2000
    && value.every(item => typeof item === "string" && item.length <= 4096 && !item.includes("\0")));

export const UPKEEP_TIMEOUT_MS = 150_000;
