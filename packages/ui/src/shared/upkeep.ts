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
