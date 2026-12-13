import type { ArchivedBlock, BurstCreateReceipt, BurstRequest, EffortHome, EffortSummary, Handoff, OperationReceipt, Patch, SkillCheck } from "./effort.ts";
import type { CheckoutActionName, CheckoutCaller, CheckoutCommand, CheckoutIdentity, CheckoutResult, SwitchOperation, SwitchResult } from "./advancedWorkflow.ts";

export const DIRECT_BURST_ENV = "REX_EFFORT_DIRECT_BURST";
export const DIRECT_ENGINE_ENV = "REX_EFFORT_DIRECT_ENGINE";
export const BURST_WORKER_TIMEOUT_MS = 120_000;

export function engineOperationNeedsRex(operation: string): boolean {
  return operation !== "operation.lookup" && operation !== "checkout.touched";
}

export const ENGINE_PROTOCOL_VERSION = 1;
type Empty = Record<string, never>;
type Effort = { effort: string };
type BurstCheckParams = Effort & Omit<BurstRequest, "task" | "requestId">;
type BurstCreateParams = BurstCheckParams & Pick<BurstRequest, "task"> & { requestId: string };
type RexProcess = { pid?: number; cwd?: string; argv0?: string; invoked_path?: string; path?: string };
type Operations = {
  portfolio: [Empty, EffortSummary[]];
  board: [Effort, EffortHome];
  archived: [Effort, ArchivedBlock[]];
  handoff: [Effort, Handoff];
  "burst.check": [BurstCheckParams, SkillCheck];
  "burst.create": [BurstCreateParams, BurstCreateReceipt];
  "checkout.action": [Effort & { action: CheckoutActionName; path: string; name?: string; expected?: CheckoutIdentity }, CheckoutResult];
  "checkout.run": [Effort & { request: CheckoutCommand; caller: CheckoutCaller }, CheckoutResult];
  "switch.check": [SwitchOperation, SkillCheck];
  "switch.harness": [SwitchOperation, SwitchResult];
  "operation.lookup": [Effort & { requestId: string }, OperationReceipt | null];
  screen: [{ block: string; bytes?: number }, string];
  call: [{ method: "session.list" }, { sessions: { session_id: string; label: string }[] }];
  block: [{ block: string; method: "process" }, { foreground?: RexProcess; child?: RexProcess }];
  poll: [{ effort?: string }, { ok: true }];
  "linear-credential-changed": [Empty, { ok: true }];
};
export type EngineOperation = keyof Operations;
export type EngineRead = Exclude<EngineOperation, "poll" | "linear-credential-changed" | "burst.create" | "checkout.action" | "checkout.run" | "switch.harness">;
export type EngineParams<K extends EngineOperation> = Operations[K][0];
export type EngineResult<K extends EngineOperation> = Operations[K][1];

export type EngineRequest = {
  [K in EngineOperation]: { version: typeof ENGINE_PROTOCOL_VERSION; id: number; op: K; params: EngineParams<K>; traceparent?: unknown }
}[EngineOperation];

const rejected = ["invalid_request", "unsupported_version", "unsupported_operation", "operation_failed"] as const;
export type EngineRejection = (typeof rejected)[number];
export type EngineErrorCode = EngineRejection | "unavailable_before_dispatch" | "cancelled_before_dispatch"
  | "timeout_after_dispatch" | "disconnected_after_dispatch";

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  readonly afterDispatch: boolean;

  constructor(code: EngineErrorCode, message: string, options?: ErrorOptions & { afterDispatch?: boolean }) {
    super(message, options);
    this.name = "EngineError";
    this.code = code;
    this.afterDispatch = options?.afterDispatch ?? (code === "timeout_after_dispatch" || code === "disconnected_after_dispatch");
  }
}

export function engineRejection(value: unknown): EngineRejection {
  return rejected.find(code => code === value) ?? "operation_failed";
}

export type EngineReply = { version: typeof ENGINE_PROTOCOL_VERSION; id: number; result: unknown }
  | { version: typeof ENGINE_PROTOCOL_VERSION; id: number | null; code: EngineRejection; error: string };
export type RexEvent = { event: string; session?: string; block?: string };
export type EngineUpdate =
  | { link: "up" | "down"; engine: "typescript" }
  | { event: RexEvent }
  | { patch: Patch };
export type EnginePush = EngineUpdate & { version: typeof ENGINE_PROTOCOL_VERSION };

export function engineRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function rexEvent(value: unknown): value is RexEvent {
  return engineRecord(value) && typeof value.event === "string"
    && (value.session === undefined || typeof value.session === "string")
    && (value.block === undefined || typeof value.block === "string");
}

const validEffort = (value: unknown) => typeof value === "string" && /^[^/\\\-\0][^/\\\0]*$/.test(value);
const optionalText = (value: unknown) => value === undefined || (typeof value === "string" && !value.includes("\0"));
const flagValue = (value: unknown) => optionalText(value) && (typeof value !== "string" || !/^--?[^0-9\s]\S*$/.test(value));
export const validSkillList = (value: unknown): value is string[] | undefined => value === undefined ||
  (Array.isArray(value) && value.every(s => typeof s === "string" && s.trim() && !s.includes("\0") && s.length <= 1024));
export function checkDependentPlacement(req: Omit<BurstRequest, "task">) {
  if (req.after && (req.repo || req.dir || req.base)) throw Error("A dependent burst uses the preceding burst's checkout.");
}

export const validOperationId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9_-]{1,128}$/i.test(value);
const validBlock = (value: unknown) => typeof value === "string" && /^block:[\w-]{1,64}$/.test(value);
const validBytes = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
type Field = (value: unknown) => boolean;
type Validators = { [K in EngineOperation]: { [P in keyof EngineParams<K>]-?: Field } };
const textValue = (value: unknown) => typeof value === "string" && value.trim().length > 0 && optionalText(value);
const optionalBoolean = (value: unknown) => value === undefined || typeof value === "boolean";
const exactPath = (value: unknown) => typeof value === "string" && value.startsWith("/") && optionalText(value);
const checkoutOptions = {
  fork: { name: textValue, from: optionalText, base: optionalText, branch: optionalText, fromLastCommit: optionalBoolean, askWriter: optionalBoolean },
  checkpoint: { what: (value: unknown) => typeof value === "string" && optionalText(value) },
  "merge-back": { name: textValue, resolve: (value: unknown) => value === undefined || value === "parent" || value === "fork" },
  "catch-up": { checkout: optionalText, allowConflicts: optionalBoolean },
  abandon: { name: textValue, force: optionalBoolean },
} satisfies Record<CheckoutCommand["command"], Record<string, Field>>;
function matchesFields(value: Record<string, unknown>, fields: Record<string, Field>): boolean {
  return Object.keys(value).every(key => Object.hasOwn(fields, key))
    && Object.entries(fields).every(([key, valid]) => valid(Object.hasOwn(value, key) ? value[key] : undefined));
}
function validCheckoutCommand(value: unknown): boolean {
  if (!engineRecord(value)) return false;
  const { command, ...fields } = value;
  return typeof command === "string" && Object.hasOwn(checkoutOptions, command)
    && matchesFields(fields, checkoutOptions[command as keyof typeof checkoutOptions]);
}
const validCheckoutCaller = (value: unknown) => engineRecord(value) && matchesFields(value, {
  cwd: exactPath, block: value => value === undefined || validBlock(value), actor: optionalText,
});
const nullableText = (value: unknown) => value === null || textValue(value);
const validCheckoutIdentity = (value: unknown) => value === undefined || engineRecord(value) && matchesFields(value, {
  main: exactPath, branch: nullableText, head: nullableText, parent: value => value === null || exactPath(value),
  baseCommit: nullableText, fork: nullableText,
});
const switchFields = {
  effort: validEffort, target: textValue, agent: textValue, model: optionalText, level: optionalText,
  without: validSkillList, interrupt: optionalBoolean, exact: optionalBoolean,
  caller: (value: unknown) => value === undefined || validCheckoutCaller(value),
};

// The private socket also accepts unversioned requests from existing clients. Version 1 advertises only the operations
// with checked parameters. In particular, its Rex adapters accept the read methods the app uses.
const burstFields = {
  effort: validEffort, profile: flagValue, repo: flagValue, dir: flagValue, base: flagValue, name: flagValue,
  parent: flagValue, after: optionalText, skills: validSkillList, without: validSkillList,
};
const validators: Validators = {
  portfolio: {},
  board: { effort: validEffort },
  archived: { effort: validEffort },
  handoff: { effort: validEffort },
  "burst.check": burstFields,
  "operation.lookup": { effort: validEffort, requestId: validOperationId },
  "burst.create": {
    ...burstFields, requestId: validOperationId, task: value => typeof value === "string" && optionalText(value),
  },
  "checkout.action": { effort: validEffort, action: value => value !== "checkpoint" && typeof value === "string" && Object.hasOwn(checkoutOptions, value), path: exactPath, name: optionalText, expected: validCheckoutIdentity },
  "checkout.run": { effort: validEffort, request: validCheckoutCommand, caller: validCheckoutCaller },
  "switch.check": switchFields,
  "switch.harness": switchFields,
  screen: { block: validBlock, bytes: value => value === undefined || validBytes(value) },
  call: { method: value => value === "session.list" },
  block: { block: validBlock, method: value => value === "process" },
  poll: { effort: value => value === undefined || validEffort(value) },
  "linear-credential-changed": {},
};

export const engineCapabilities = {
  version: ENGINE_PROTOCOL_VERSION,
  operations: Object.keys(validators) as EngineOperation[],
  traceContext: "w3c",
};

export const engineRequestId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

export function validateEngineRequest(value: Record<string, unknown>): EngineRequest {
  if (value.version !== ENGINE_PROTOCOL_VERSION)
    throw new EngineError("unsupported_version", "Unsupported engine protocol version");
  if (!engineRequestId(value.id) || typeof value.op !== "string" || !engineRecord(value.params)
    || Object.keys(value).some(key => !["id", "op", "version", "params", "traceparent"].includes(key)))
    throw new EngineError("invalid_request", "Expected an engine request ID, operation and parameter object");
  if (!Object.hasOwn(validators, value.op))
    throw new EngineError("unsupported_operation", "Unsupported engine operation");
  const fields: Record<string, Field> = validators[value.op as EngineOperation];
  const params = value.params;
  if (!matchesFields(params, fields))
    throw new EngineError("invalid_request", "Invalid engine operation parameters");
  return value as EngineRequest;
}
