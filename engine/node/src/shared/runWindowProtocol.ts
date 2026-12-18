export type RunWindowParams = { effort: string; block: string; command: string; requestId: string; requireCwd?: boolean };

export type RunWindowResult =
  | { status: "done"; value: { session: string; block: string; window?: string } }
  | { status: "in_progress" | "uncertain"; message: string };

export type RunWindowLookupParams = Pick<RunWindowParams, "effort" | "requestId"> & { fingerprint: string };

export type RunWindowReceipt = RunWindowLookupParams & {
  operation: "window.run";
  host: string;
  result: Extract<RunWindowResult, { status: "done" }> | { status: "pending" };
};

export const runWindowBlock = (value: unknown): value is string =>
  typeof value === "string" && /^block:[\w-]{1,64}$/.test(value);

export const runWindowSession = (value: unknown): value is string =>
  typeof value === "string" && /^session:[\w-]{1,128}$/.test(value);

export const runWindowValidators = {
  effort: (value: unknown) => typeof value === "string" && value.length <= 8192
    && /^(?!block:)[^/\\\-\0][^/\\\0]*$/.test(value),
  block: runWindowBlock,
  command: (value: unknown) => typeof value === "string" && value.length <= 32_768
    && value.trim().length > 0 && !value.includes("\0"),
  requestId: (value: unknown) => typeof value === "string" && /^[a-z0-9_-]{1,128}$/i.test(value),
  requireCwd: (value: unknown) => value === undefined || typeof value === "boolean",
} satisfies { [K in keyof RunWindowParams]-?: (value: unknown) => boolean };

export const runWindowLookupValidators = {
  effort: runWindowValidators.effort,
  requestId: runWindowValidators.requestId,
  fingerprint: (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value),
} satisfies { [K in keyof RunWindowLookupParams]: (value: unknown) => boolean };
