import type { ProjectFoldersParams, ProjectFoldersResult } from "../engine/projectFolders.ts";
import { connectionValidators, type ConnectionOperations } from "./connectionProtocol.ts";
import type { DiagnosticsRequests } from "../engine/desktopDiagnostics.ts";
import { parseIncident } from "./incidents.ts";
import { burstConfirmationMetric } from "./burstConfirmationMetrics.ts";
import type { TranscriptRequests, TranscriptTarget } from "../engine/desktopTranscript.ts";
import { terminalValidators, type TerminalOperations } from "./terminalProtocol.ts";
import {
  runWindowLookupValidators, runWindowValidators, type RunWindowLookupParams, type RunWindowParams,
  type RunWindowReceipt, type RunWindowResult,
} from "./runWindowProtocol.ts";
import type { ArchivedBlock, BlockModels, HarnessKind, HarnessModel, SlashCommand, BurstCreateReceipt, BurstRequest, Checkout, EffortHome, EffortSummary, Handoff, Note, OperationReceipt, PromptFile, Patch, Profile, ProjectConfig, SettingRow, SkillCheck } from "./effort.ts";
import type { FinishOperations } from "./finishOperations.ts";
import { signalValidators, type SignalOperations } from "./signalProtocol.ts";
import type { DeferSelection, ReviewOperation, ReviewParams, ReviewSelection } from "./reviewActions.ts";
import type { CheckoutActionName, CheckoutCaller, CheckoutCommand, CheckoutIdentity, CheckoutResult, SwitchOperation, SwitchResult } from "./advancedWorkflow.ts";
import { validFinishedUpkeep, validUpkeepAction, validUpkeepSelection, validUpkeepSkip, type UpkeepPreview, type UpkeepRequest, type UpkeepResult, type UpkeepSelection } from "./upkeep.ts";

import type { ArchivedInventory, BoardDetails, BoardPrDetails, PortfolioPrograms } from "./projectionProtocol.ts";
import type { ProvisioningOperations } from "./provisioning.ts";
import { validBlockDiffEffort, type BlockDiffParams, type BlockDiffResult } from "./blockDiffProtocol.ts";
export { scopedSettingEditable, scopedSettingSetEditable } from "./settingsPolicy.ts";

export const DIRECT_BURST_ENV = "REX_EFFORT_DIRECT_BURST";
export const DIRECT_ENGINE_ENV = "REX_EFFORT_DIRECT_ENGINE";
export const BURST_WORKER_TIMEOUT_MS = 120_000;

export function engineOperationNeedsRex(operation: string): boolean {
  return ![
    "harness.profileModels", "harness.catalog", "operation.lookup", "window.run.lookup", "handoff.snapshot", "archived.screen", "archived.report", "caller.resolve", "terminal.capture", "terminal.history", "terminal.live", "terminal.approve", "upkeep.preview", "upkeep.apply", "profiles", "settings", "settings.global", "project.config", "notes", "checkout.touched", "pr.open", "pr.checks", "pr.status", "proof.post", "proof.scope", "recorder.answer", "recorder.lookup",
    "kickoff.read", "verdict.select", "verdict.accept", "queue.list", "queue.cancel", "queue.move", "project.inspect", "project.folders", "project.provider", "project.git", "provisioning.lookup", "provisioning.resume",
    "settings.set", "settings.patch", "settings.unset", "project.config.update", "prompt.read", "prompt.write", "notes.append", "block.diff",
    "transcript.slice", "transcript.image", "transcript.session", "diagnostics.incidents.read", "diagnostics.incidents.record", "diagnostics.burst.confirmation", "diagnostics.trace.begin", "diagnostics.trace.end", "transcript.resolve",
    "setup.skills", "effort.diagnosis", "settings.editor.set", "settings.editor.patch", "settings.editor.unset", "hosts.routes.set", "hosts.connections.read", "hosts.connections.edit", "hosts.connections.lookup",
  ].includes(operation);
}

export const ENGINE_PROTOCOL_VERSION = 1;
type Empty = Record<string, never>;
type Effort = { effort: string };
type ArchivedReportText = { path: string; kind: "text"; text: string; truncated: boolean; mtime: string };
export type HandoffSnapshot = { text: string; at: string | null; final: true };
export type TerminalAttachParams = { host: "local"; effort: string; block: string; session?: string };
export type TerminalAttachment = {
  host: "local"; effort: string; block: string; session: string; rexHost: string; socketPath: string; apiRevision: number;
};
type BurstCheckParams = Effort & Omit<BurstRequest, "task" | "requestId">;
export type BurstCliSelection = { effort: string; mode: "effort" | "session" | "global" | "standing"; block?: string };
export type BurstCliOptions = {
  profile?: string; name?: string; repo?: string; dir?: string; in?: string; branch?: string; base?: string;
  replace?: string; move_to?: string; after?: string; from_orchestrator?: boolean; approved?: boolean;
  as?: "writer" | "helper"; agent?: string; model?: string; level?: string; until?: string; shared?: boolean;
  skill?: string[]; without_skill?: string[]; fork?: true | string; parent?: string; holds?: string;
  owns?: string[]; from_last_commit?: boolean; ask_writer?: boolean;
};
type BurstCliCheckParams = BurstCliSelection & { cwd: string; options: BurstCliOptions };
type BurstCliCreateParams = BurstCliCheckParams & {
  requestId: string; task: string; brief?: { source: "file" | "stdin"; text: string }; by?: string;
};
type CallerBurstContext = { cwd: string; block?: string };
export type CallerBurstResolve = { effort?: string; caller: CallerBurstContext & { session?: string }; intent: "check" | "create" };
export type CallerBurstSelection = Omit<BurstCliSelection, "block"> & { caller: CallerBurstContext };
export type CallerBurstCheck = CallerBurstSelection & { options: Omit<BurstCliOptions, "approved"> };
export type CallerBurstCreate = CallerBurstCheck & Pick<BurstCliCreateParams, "requestId" | "task" | "brief">;
type BurstCreateParams = BurstCheckParams & Pick<BurstRequest, "task"> & { requestId: string };
type HarnessBlock = { block: string; harness?: string | null };
type RexProcess = { pid?: number; cwd?: string; argv0?: string; invoked_path?: string; path?: string };
type CheckoutHoldParams = Effort & { items: string[]; forBlock?: string; caller?: string };
export type CheckoutHold = { block: string; items: string[] };
export type CheckoutChange = { path: string; how: string[]; committed: boolean };
export type CheckoutChanges = { block: string; checkout: string; rows: CheckoutChange[] };
export type CheckoutTouch = { files: string[]; block?: string; session?: string; tool: string; check: boolean; failed: boolean; by?: string };
export type CheckoutTouchResult = { status: "done"; output: string; warnings: string[] } | { status: "use-local" };
type SettingTarget = { scope: SettingsScope; key: string };
type PromptTarget = { effort: string; name: string };
export type SettingsScope = { kind: "global" } | { kind: "effort"; effort: string };
type Operations = ConnectionOperations & DiagnosticsRequests & TranscriptRequests & FinishOperations & SignalOperations & TerminalOperations & ProvisioningOperations & {
  "terminal.attach": [TerminalAttachParams, TerminalAttachment];
  "window.run": [RunWindowParams, RunWindowResult];
  "window.run.lookup": [RunWindowLookupParams, RunWindowReceipt | null];
  portfolio: [Empty, EffortSummary[]];
  board: [Effort, EffortHome];
  "board.details": [Effort & { expanded?: string[]; includeBlockStatus?: boolean }, BoardDetails];
  "board.focus": [Effort & { block: string }, { ok: true }];
  "board.itemAction": [Effort & { block: string; kind: "ask" | "done"; expected: string; reply?: string }, { ok: true }];
  "board.kickoff": [Effort & { block: string; ticket: string }, { ok: true }];
  "board.prDetails": [Effort & { repo: string; n: number }, BoardPrDetails];
  "board.recordingHistory": [Effort, string[][]];
  "portfolio.programs": [Empty, PortfolioPrograms[]];
  "archived.inventory": [Effort, ArchivedInventory];
  "archived.report": [Effort & { block: string; path: string }, ArchivedReportText];
  archived: [Effort, ArchivedBlock[]];
  handoff: [Effort, Handoff];
  "handoff.snapshot": [Effort, HandoffSnapshot];
  profiles: [Effort, Profile[]];
  settings: [Effort, SettingRow[]];
  "settings.global": [Empty, SettingRow[]];
  "project.folders": [ProjectFoldersParams, ProjectFoldersResult];
  "project.config": [Effort, ProjectConfig];
  notes: [Effort, Note[]];
  "settings.set": [SettingTarget & { value: string }, SettingRow[]];
  "settings.patch": [SettingTarget & { fields: Record<string, string> }, SettingRow[]];
  "settings.unset": [SettingTarget, SettingRow[]];
  "settings.editor.set": [SettingTarget & { value: string }, SettingRow[]];
  "settings.editor.patch": [SettingTarget & { fields: Record<string, string> }, SettingRow[]];
  "settings.editor.unset": [SettingTarget, SettingRow[]];
  "setup.skills": [{ kind: "claude" | "codex" }, boolean];
  "effort.diagnosis": [Effort, { session: string; problems: string[] }];
  "hosts.routes.set": [{ routes: { name: string; url: string }[] }, { ok: true }];
  "project.config.update": [{ effort: string; changes: Record<string, string | null>; setup_revision?: string }, ProjectConfig];
  "prompt.read": [PromptTarget, PromptFile];
  "prompt.write": [PromptTarget & { text: string | null }, PromptFile];
  "notes.append": [{ effort: string; requestId: string; text: string }, Note[]];
  "burst.check": [BurstCheckParams, SkillCheck];
  "burst.create": [BurstCreateParams, BurstCreateReceipt];
  "burst.cli.resolve": [{ effort?: string; block?: string; session?: string; check: boolean }, BurstCliSelection];
  "burst.cli.check": [BurstCliCheckParams, SkillCheck];
  "burst.cli.create": [BurstCliCreateParams, BurstCreateReceipt];
  "burst.caller.resolve": [CallerBurstResolve, CallerBurstSelection];
  "burst.caller.check": [CallerBurstCheck, SkillCheck];
  "burst.caller.create": [CallerBurstCreate, BurstCreateReceipt];
  "checkout.action": [Effort & { action: CheckoutActionName; path: string; name?: string; expected?: CheckoutIdentity }, CheckoutResult];
  "checkout.run": [Effort & { request: CheckoutCommand; caller: CheckoutCaller }, CheckoutResult];
  "switch.check": [SwitchOperation, SkillCheck];
  "switch.harness": [SwitchOperation, SwitchResult];
  "upkeep.preview": [UpkeepRequest, UpkeepPreview];
  "upkeep.apply": [UpkeepRequest & { expected?: UpkeepSelection[]; actor?: string | null }, UpkeepResult];
  "operation.lookup": [Effort & { requestId: string }, OperationReceipt | null];
  "caller.resolve": [{ effort?: string; block?: string; session?: string }, (Effort & { block?: string }) | null];
  "checkout.hold": [CheckoutHoldParams, CheckoutHold];
  "checkout.tryHold": [CheckoutHoldParams, { status: "held"; hold: CheckoutHold } | { status: "busy"; taken: string[] }];
  "checkout.release": [CheckoutHoldParams, CheckoutHold];
  "checkout.holds": [Effort, CheckoutHold[]];
  "checkout.writer": [Effort & { name: string; checkout: string; path?: string; owns?: string[]; by?: string }, { message: string; warnings: string[] }];
  "checkout.changed": [Effort & { block: string }, CheckoutChanges];
  "checkout.list": [Effort, Checkout[]];
  "checkout.touched": [CheckoutTouch, CheckoutTouchResult];
  "harness.commands": [HarnessBlock, SlashCommand[]];
  "harness.models": [HarnessBlock, BlockModels | null];
  "harness.profileModels": [{ kind: HarnessKind }, HarnessModel[]];
  "harness.catalog": [{ kind: HarnessKind }, { models: HarnessModel[]; efforts: string[] }];
  "block.diff": [BlockDiffParams, BlockDiffResult];
  "archived.screen": [{ block: string }, string | null];
  screen: [{ block: string; bytes?: number }, string];
  call: [{ method: "session.list" }, { sessions: { session_id: string; label: string }[] }];
  block: [{ block: string; method: "process" }, { foreground?: RexProcess; child?: RexProcess }];
  poll: [{ effort?: string }, { ok: true }];
  "linear-credential-changed": [Empty, { ok: true }];
  "verdict.select": [Effort & { kind: "accept" | "reject"; target: string; text: string }, ReviewSelection];
  "queue.defer.select": [Effort & { target: string; after: string }, DeferSelection];
  "queue.list": [Effort & { json?: boolean }, string];
  "kickoff.read": [Effort & { json?: boolean }, string];
  "kickoff.ack": [Effort & { text: string; callerBlock?: string; codexThread?: string; by?: string }, string];
} & { [O in ReviewOperation]: [ReviewParams<O>, string] };
export type EngineOperation = keyof Operations;
export type EngineRead = Exclude<EngineOperation, "poll" | "linear-credential-changed" | "burst.create"
  | "burst.cli.create" | "burst.caller.create" | "effort.create" | "effort.init" | "effort.project.assign" | "project.lead.open" | "project.git" | "provisioning.resume"
  | "settings.set" | "settings.patch" | "settings.unset" | "project.config.update" | "prompt.write" | "notes.append"
  | "settings.editor.set" | "settings.editor.patch" | "settings.editor.unset" | "hosts.routes.set" | "hosts.connections.edit"
  | "checkout.hold" | "checkout.tryHold" | "checkout.release" | "checkout.writer" | "checkout.touched"
  | "block.send" | "block.sendLocal" | "signal.ask" | "signal.done" | Exclude<keyof FinishOperations, "pr.checks" | "pr.status" | "proof.scope"> | ReviewOperation | "kickoff.ack" | "checkout.action" | "checkout.run" | "switch.harness" | "upkeep.apply"
  | "board.focus" | "board.itemAction" | "board.kickoff" | "terminal.key" | "terminal.answer" | "terminal.approve" | "terminal.place" | "terminal.detach" | "terminal.reopen" | "port.lease" | "service.start" | "window.run">;
export type EngineParams<K extends EngineOperation> = Operations[K][0];
export type EngineResult<K extends EngineOperation> = Operations[K][1];

export type EngineRequest = {
  [K in EngineOperation]: { version: typeof ENGINE_PROTOCOL_VERSION; id: number; op: K; params: EngineParams<K>; traceparent?: unknown; audience?: "app" }
}[EngineOperation];

/** `busy`: the engine refused the command before starting it because every slot for it stayed taken. Safe to resend. */
const rejected = ["invalid_request", "unsupported_version", "unsupported_operation", "operation_failed", "busy"] as const;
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
export type TranscriptChanged = TranscriptTarget & { event: "transcript.changed" };
export type RexEvent = { event: string; session?: string; block?: string };
export type EngineUpdate =
  | { link: "up" | "down"; engine: "typescript" }
  | { event: RexEvent | TranscriptChanged }
  | { patch: Patch };
export type EnginePush = EngineUpdate & { version: typeof ENGINE_PROTOCOL_VERSION };

export function engineRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function rexEvent(value: unknown): value is RexEvent {
  if (engineRecord(value) && value.event === "transcript.changed")
    return matchesFields(value, { event: v => v === "transcript.changed", ...transcriptTarget });
  return engineRecord(value) && typeof value.event === "string"
    && (value.session === undefined || typeof value.session === "string")
    && (value.block === undefined || typeof value.block === "string");
}

const validEffort = (value: unknown) => typeof value === "string" && /^[^/\\\-\0][^/\\\0]*$/.test(value);
export const validHandoffEffort = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value !== "." && value !== ".." && !/[/\\\0]/.test(value);
const optionalText = (value: unknown) => value === undefined || (typeof value === "string" && !value.includes("\0"));
const flagValue = (value: unknown) => optionalText(value) && (typeof value !== "string" || !/^--?[^0-9\s]\S*$/.test(value));
export const validSkillList = (value: unknown): value is string[] | undefined => value === undefined ||
  (Array.isArray(value) && value.every(s => typeof s === "string" && s.trim() && !s.includes("\0") && s.length <= 1024));
export function checkDependentPlacement(req: Omit<BurstRequest, "task">) {
  if (req.after && (req.repo || req.dir || req.base)) throw Error("A dependent burst uses the preceding burst's checkout.");
}

export const validOperationId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9_-]{1,128}$/i.test(value);
const validBlock = (value: unknown) => typeof value === "string" && /^block:[\w-]{1,64}$/.test(value);
const validHarnessKind = (value: unknown) => value === "claude" || value === "codex" || value === "opencode";
const harnessBlock = {
  block: validBlock,
  harness: (value: unknown) => value === undefined || value === null || (typeof value === "string" && /^[\w-]{1,40}$/.test(value)),
};
const validBytes = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const checkoutText = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 8192 && !value.includes("\0");
const checkoutPath = (value: unknown) => checkoutText(value) && value.startsWith("/");
const checkoutTexts = (field: (value: unknown) => boolean) => (value: unknown) =>
  Array.isArray(value) && value.length <= 1024 && value.every(field);
const optional = (field: (value: unknown) => boolean) => (value: unknown) => value === undefined || field(value);
const boolean = (value: unknown) => typeof value === "boolean";
const finishFormat = (value: unknown) => value === undefined || value === "text" || value === "json";
const finishCaller = { effort: validEffort, block: (value: unknown) => value === undefined || validBlock(value) };
const finishText = (value: unknown) => typeof value === "string" && optionalText(value);
const finishFlag = (value: unknown) => value === undefined || typeof value === "boolean";
const nonempty = (value: unknown) => typeof value === "string" && value.trim().length > 0 && optionalText(value);
const optionalBoolean = (value: unknown) => value === undefined || typeof value === "boolean";
const reviewCaller = { callerBlock: (value: unknown) => value === undefined || validBlock(value), by: optionalText };
const workExpectation = {
  expectedRound: (value: unknown) => value === undefined || value === 0 || validBytes(value),
  expectedCheckout: (value: unknown) => value === null || optionalText(value),
};
const verdictFields = {
  effort: validEffort, block: nonempty, text: (value: unknown) => typeof value === "string" && optionalText(value),
  expectedDone: (value: unknown) => value === null || value === undefined || nonempty(value),
  expectedAvailability: (value: unknown) => value === undefined || value === "live" || value === "recorded",
  ...reviewCaller, ...workExpectation,
};
const queueFields = {
  effort: validEffort, name: nonempty, ...reviewCaller,
  expectedQueueId: (value: unknown) => value === undefined || nonempty(value),
  expectedAfter: (value: unknown) => value === undefined || nonempty(value),
  expectedCheckout: workExpectation.expectedCheckout,
};
type Field = (value: unknown) => boolean;
type Validators = { [K in EngineOperation]: { [P in keyof EngineParams<K>]-?: Field } };
const textValue = (value: unknown) => typeof value === "string" && value.trim().length > 0 && optionalText(value);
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
const burstSelection = {
  effort: validEffort, mode: (value: unknown) => value === "effort" || value === "session" || value === "global" || value === "standing",
};
const burstCallerFields = { cwd: exactPath, block: optional(validBlock) };
const optionalRexSession = optional((value: unknown) => typeof value === "string" && /^session:[\w-]{1,64}$/.test(value));
const cliBurstOptions = {
  profile: optionalText, name: optionalText, repo: optionalText, dir: optionalText, in: optionalText, branch: optionalText,
  base: optionalText, replace: optionalText, move_to: optionalText, after: optionalText, parent: optionalText, agent: optionalText,
  model: optionalText, level: optionalText, until: optionalText, holds: optionalText,
  owns: optional(checkoutTexts(checkoutText)), skill: validSkillList, without_skill: validSkillList,
  from_orchestrator: optionalBoolean, approved: optionalBoolean, shared: optionalBoolean,
  from_last_commit: optionalBoolean, ask_writer: optionalBoolean,
  as: (value: unknown) => value === undefined || value === "writer" || value === "helper",
  fork: (value: unknown) => value === true || optionalText(value),
} satisfies { [K in keyof BurstCliOptions]-?: Field };
const cliBurstFields = {
  ...burstSelection, ...burstCallerFields,
  options: (value: unknown) => engineRecord(value) && matchesFields(value, cliBurstOptions),
};
const { approved: _legacyApproval, ...callerBurstOptions } = cliBurstOptions;
const callerBurstFields = {
  ...burstSelection,
  caller: (value: unknown) => engineRecord(value) && matchesFields(value, burstCallerFields),
  options: (value: unknown) => engineRecord(value) && matchesFields(value, callerBurstOptions),
};
const burstBrief = optional((value: unknown) => engineRecord(value) && matchesFields(value, {
  source: source => source === "file" || source === "stdin", text: text => typeof text === "string",
}));
const holdFields = {
  effort: validEffort, items: checkoutTexts(checkoutText), forBlock: optional(checkoutText), caller: optional(checkoutText),
};
const upkeepFields = {
  effort: validEffort, action: validUpkeepAction, skip: validUpkeepSkip,
  exactBlock: (value: unknown) => value === undefined || typeof value === "boolean",
  finishedOnly: (value: unknown) => value === undefined || value === true,
  block: (value: unknown) => value === undefined || (typeof value === "string" && value.length > 0 && value.length <= 1024 && optionalText(value)),
};
const settingTarget = {
  scope: (v: unknown) => engineRecord(v) && (v.kind === "global" ? matchesFields(v, { kind: k => k === "global" })
    : matchesFields(v, { kind: k => k === "effort", effort: validEffort })),
  key: (v: unknown) => typeof v === "string" && /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(v),
};
const promptTarget = {
  effort: validEffort,
  name: (v: unknown) => typeof v === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.md$/.test(v),
};
const editFields = (v: unknown, unset: boolean) => engineRecord(v) && Object.keys(v).length > 0
  && Object.values(v).every(value => (unset && value === null) || finishText(value));

const transcriptTarget = {
  effort: (value: unknown) => typeof value === "string" && value.length <= 8192 && !value.startsWith("block:") && validEffort(value),
  block: validBlock,
};
const transcriptNumber = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
const transcriptHash = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const transcriptQuery = optional((value: unknown) => value === null || engineRecord(value) && matchesFields(value, {
  log: optional(v => typeof v === "string" && v.length <= 2048 && !v.includes("\0")),
  rev: optional(transcriptNumber),
  before: optional(transcriptNumber),
  start: optional(transcriptNumber),
  limit: optional(v => transcriptNumber(v) && Number(v) >= 1 && Number(v) <= 100),
  continuity: optional(v => engineRecord(v) && matchesFields(v, {
    history: transcriptHash, digest: transcriptHash, offset: transcriptNumber,
  })),
}));
const diagnosticBuild = (value: unknown) => typeof value === "string" && value.length <= 40;
const traceParent = (value: unknown) => typeof value === "string" && /^00-[a-f0-9]{32}-[a-f0-9]{16}-[a-f0-9]{2}$/.test(value);

const hostRoutes = (value: unknown) => Array.isArray(value) && value.length <= 64
  && new Set(value.map(route => engineRecord(route) ? route.name : undefined)).size === value.length
  && value.every(route => engineRecord(route) && matchesFields(route, {
    name: name => typeof name === "string" && /^[a-z0-9][a-z0-9-]{0,31}$/.test(name) && name !== "local",
    url: url => typeof url === "string" && /^https?:\/\/[^/?#\s]+$/.test(url),
  }));

const validators: Validators = {
  ...signalValidators,
  "terminal.attach": { host: value => value === "local", effort: validEffort, block: validBlock, session: optionalRexSession },
  ...terminalValidators,
  "window.run": runWindowValidators,
  "window.run.lookup": runWindowLookupValidators,
  portfolio: {},
  board: { effort: validEffort },
  "board.details": { effort: validEffort, expanded: optional(checkoutTexts(checkoutText)),
    includeBlockStatus: optional(value => typeof value === "boolean") },
  "board.focus": { effort: validEffort, block: validBlock },
  "board.itemAction": { effort: validEffort, block: validBlock, kind: value => value === "ask" || value === "done",
    expected: finishText, reply: optional(nonempty) },
  "board.kickoff": { effort: validEffort, block: validBlock, ticket: nonempty },
  "board.prDetails": { effort: validEffort, repo: value => typeof value === "string" && /^[\w.-]+\/[\w.-]+$/.test(value), n: validBytes },
  "board.recordingHistory": { effort: validEffort },
  "portfolio.programs": {},
  "archived.inventory": { effort: validEffort },
  "archived.report": {
    effort: value => typeof value === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(value),
    block: validBlock,
    path: value => typeof value === "string" && value.length > 0 && value.length <= 4096 && !value.includes("\0"),
  },
  archived: { effort: validEffort },
  handoff: { effort: validEffort },
  "handoff.snapshot": { effort: validHandoffEffort },
  profiles: { effort: validEffort },
  settings: { effort: validEffort },
  "settings.global": {},
  "project.config": { effort: validEffort },
  notes: { effort: validEffort },
  "effort.create": {
    host: value => value === "local", requestId: validOperationId, checkout: exactPath,
    name: value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/.test(value) && value === value.trim(),
    expectedProject: nonempty, agent: optional(nonempty), model: optional(nonempty), level: optional(nonempty),
  },
  "effort.init": {
    host: value => value === "local", requestId: validOperationId,
    session: value => typeof value === "string" && /^session:[A-Za-z0-9_-]{1,128}$/.test(value),
  },
  "effort.project.inspect": { host: value => value === "local", effort: validEffort },
  "effort.project.assign": {
    host: value => value === "local", requestId: validOperationId, effort: validEffort, project: nonempty,
    session: value => typeof value === "string" && /^session:[A-Za-z0-9_-]{1,128}$/.test(value),
    revision: value => typeof value === "string" && /^[0-9a-f]{16}$/.test(value),
  },
  "project.inspect": { host: value => value === "local", checkout: optional(exactPath), effort: optional(validEffort) },
  "project.folders": { path: value => value === null || exactPath(value) },
  "project.lead.open": {
    host: value => value === "local", requestId: validOperationId, expectedProject: nonempty,
    checkout: optional(exactPath), effort: optional(validEffort), agent: optional(nonempty),
  },
  "project.provider": { host: value => value === "local", checkout: optional(exactPath), effort: optional(validEffort) },
  "project.git": { host: value => value === "local", effort: validEffort, expectedProject: optional(nonempty) },
  "project.lead.binding": { host: value => value === "local", effort: validEffort, block: validBlock, project: nonempty },
  "provisioning.lookup": { requestId: validOperationId },
  "provisioning.resume": { requestId: validOperationId },
  "burst.check": burstFields,
  "burst.cli.resolve": {
    effort: optional(validEffort), block: optional(validBlock), session: optionalRexSession, check: boolean,
  },
  "burst.cli.check": cliBurstFields,
  "burst.cli.create": { ...cliBurstFields, requestId: validOperationId, task: finishText, by: optionalText, brief: burstBrief },
  "burst.caller.resolve": {
    effort: optional(validEffort),
    caller: value => engineRecord(value) && matchesFields(value, { ...burstCallerFields, session: optionalRexSession }),
    intent: value => value === "check" || value === "create",
  },
  "burst.caller.check": callerBurstFields,
  "burst.caller.create": { ...callerBurstFields, requestId: validOperationId, task: finishText, brief: burstBrief },
  "upkeep.preview": upkeepFields,
  "upkeep.apply": {
    ...upkeepFields, expected: value => value === undefined || validUpkeepSelection(value),
    actor: value => value === null || (optionalText(value) && (typeof value !== "string" || value.length <= 128)),
  },
  "operation.lookup": { effort: validEffort, requestId: validOperationId },
  "caller.resolve": {
    effort: value => value === undefined || (typeof value === "string" && value.length <= 8192 && !!value
      && !value.includes("/") && !value.includes("\\") && !value.includes("\0")),
    block: value => value === undefined || (typeof value === "string" && /^block:[\w-]{1,64}$/.test(value)),
    session: value => value === undefined || (typeof value === "string" && /^session:[\w-]{1,64}$/.test(value)),
  },
  "checkout.hold": { ...holdFields, items: value => holdFields.items(value) && (value as unknown[]).length > 0 },
  "checkout.tryHold": { ...holdFields, items: value => holdFields.items(value) && (value as unknown[]).length > 0 },
  "checkout.release": holdFields,
  "checkout.holds": { effort: validEffort },
  "checkout.writer": {
    effort: validEffort, name: checkoutText, checkout: checkoutText, path: optional(checkoutPath),
    owns: optional(checkoutTexts(checkoutText)), by: optional(checkoutText),
  },
  "checkout.changed": { effort: validEffort, block: checkoutText },
  "checkout.list": { effort: validEffort },
  "checkout.touched": {
    files: checkoutTexts(checkoutPath), block: optional(checkoutText), session: optional(checkoutText),
    tool: checkoutText, check: boolean, failed: boolean, by: optional(checkoutText),
  },
  "burst.create": {
    ...burstFields, requestId: validOperationId, task: value => typeof value === "string" && optionalText(value),
  },
  "pr.open": { ...finishCaller, draft: finishFlag, force: finishFlag, title: optionalText, body: optionalText, format: finishFormat },
  "pr.checks": { ...finishCaller, wait: value => value === undefined || value === false, format: finishFormat },
  "pr.status": finishCaller,
  "proof.post": {
    ...finishCaller, cwd: value => finishText(value) && (value as string).startsWith("/"), target: finishText, format: finishFormat,
    pr: value => value === undefined || validBytes(value),
  },
  "proof.scope": {
    ...finishCaller, cwd: value => finishText(value) && (value as string).startsWith("/"), target: finishText, format: finishFormat,
    pr: value => value === undefined || validBytes(value),
  },
  "recorder.request": { ...finishCaller, pr: finishText, recorder: optionalText, requestId: optional(validOperationId), viaOrchestrator: optionalBoolean },
  "recorder.answer": { ...finishCaller, kind: value => value === "recorded" || value === "record_blocked", pr: finishText, text: finishText, requestId: optional(validOperationId) },
  "recorder.lookup": {
    ...finishCaller, operation: value => value === "recorder.request" || value === "recorder.answer", requestId: validOperationId,
  },
  "checkout.action": { effort: validEffort, action: value => value !== "checkpoint" && typeof value === "string" && Object.hasOwn(checkoutOptions, value), path: exactPath, name: optionalText, expected: validCheckoutIdentity },
  "checkout.run": { effort: validEffort, request: validCheckoutCommand, caller: validCheckoutCaller },
  "switch.check": switchFields,
  "switch.harness": switchFields,
  "harness.commands": harnessBlock,
  "harness.models": harnessBlock,
  "harness.profileModels": { kind: validHarnessKind },
  "harness.catalog": { kind: validHarnessKind },
  "block.diff": { effort: validBlockDiffEffort, block: validBlock, recorded: optionalBoolean },
  "archived.screen": { block: validBlock },
  screen: { block: validBlock, bytes: value => value === undefined || validBytes(value) },
  call: { method: value => value === "session.list" },
  block: { block: validBlock, method: value => value === "process" },
  poll: { effort: value => value === undefined || validEffort(value) },
  "linear-credential-changed": {},
  "verdict.select": { effort: validEffort, kind: value => value === "accept" || value === "reject", target: nonempty, text: finishText },
  "queue.defer.select": { effort: validEffort, target: nonempty, after: nonempty },
  "queue.list": { effort: validEffort, json: optionalBoolean },
  "kickoff.read": { effort: validEffort, json: optionalBoolean },
  "kickoff.ack": { effort: validEffort, text: finishText, codexThread: optionalText, ...reviewCaller },
  "verdict.accept": verdictFields,
  "verdict.reject": verdictFields,
  "queue.defer": {
    effort: validEffort, block: nonempty, after: nonempty, preserve: optionalBoolean, ...reviewCaller, ...workExpectation,
    expectedPredecessor: optional(nonempty), expectedPredecessorQueueId: value => value === null || optional(nonempty)(value),
  },
  "queue.start": queueFields,
  "queue.cancel": queueFields,
  "queue.move": { ...queueFields, position: validBytes, json: optionalBoolean },
  "settings.set": { ...settingTarget, value: finishText },
  "settings.patch": { ...settingTarget, fields: value => editFields(value, false) },
  "settings.unset": settingTarget,
  "project.config.update": {
    effort: validEffort, changes: value => editFields(value, true),
    setup_revision: optional(value => typeof value === "string" && /^[0-9a-f]{16}$/.test(value)),
  },
  "prompt.read": promptTarget,
  "prompt.write": { ...promptTarget, text: value => value === null || finishText(value) },
  "notes.append": { effort: validEffort, requestId: validOperationId, text: value => finishText(value) && value !== "" },
  "transcript.slice": { ...transcriptTarget, query: transcriptQuery },
  "transcript.image": { ...transcriptTarget,
    tool: v => typeof v === "string" && /^(?:[0-9]+:)?[A-Za-z0-9_-]{1,128}$/.test(v),
    index: v => transcriptNumber(v) && Number(v) <= 255 },
  "transcript.session": transcriptTarget,
  "diagnostics.incidents.read": { build: diagnosticBuild },
  "diagnostics.incidents.record": { build: diagnosticBuild, event: value => !!parseIncident(value) },
  "diagnostics.burst.confirmation": { metric: value => burstConfirmationMetric(value)?.source === "desktop" },
  "diagnostics.trace.begin": {
    boundary: value => value === "ipc" || value === "client",
    name: value => typeof value === "string" && value.length <= 128,
    parent: optional(traceParent),
  },
  "diagnostics.trace.end": { span: value => engineRequestId(value), failed: value => typeof value === "boolean" },
  "transcript.resolve": { block: validBlock },
  "setup.skills": { kind: value => value === "claude" || value === "codex" },
  "effort.diagnosis": { effort: validEffort },
  "settings.editor.set": { ...settingTarget, value: finishText },
  "settings.editor.patch": { ...settingTarget, fields: value => editFields(value, false) },
  "settings.editor.unset": settingTarget,
  "hosts.routes.set": { routes: hostRoutes },
  ...connectionValidators,
};

export const engineCapabilities = {
  version: ENGINE_PROTOCOL_VERSION,
  operations: Object.keys(validators) as EngineOperation[],
  traceContext: "w3c",
  boardBlockStatus: true,
  upkeepFinishedOnly: true,
  // `block.send` fails only before anything reached the recipient; any other doubt is an `unknown` result.
  sendRefusals: true,
  // A request may say it is the app's (`audience: "app"`): its refusals then name the app's choices, not CLI flags.
  audiences: ["app"],
};

export const engineRequestId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

export function validateEngineRequest(value: Record<string, unknown>): EngineRequest {
  if (value.version !== ENGINE_PROTOCOL_VERSION)
    throw new EngineError("unsupported_version", "Unsupported engine protocol version");
  if (!engineRequestId(value.id) || typeof value.op !== "string" || !engineRecord(value.params)
    || Object.keys(value).some(key => !["id", "op", "version", "params", "traceparent", "audience"].includes(key))
    || (value.audience !== undefined && value.audience !== "app"))
    throw new EngineError("invalid_request", "Expected an engine request ID, operation and parameter object");
  if (!Object.hasOwn(validators, value.op))
    throw new EngineError("unsupported_operation", "Unsupported engine operation");
  const fields: Record<string, Field> = validators[value.op as EngineOperation];
  const params = value.params;
  const projectSelection = value.op === "project.inspect" || value.op === "project.provider" || value.op === "project.lead.open";
  const hasOneReopenTarget = value.op !== "terminal.reopen" || (params.block === undefined) !== (params.target === undefined);
  const upkeep = value.op === "upkeep.preview" || value.op === "upkeep.apply";
  if (!matchesFields(params, fields) || !hasOneReopenTarget || (upkeep && !validFinishedUpkeep(params, value.op === "upkeep.apply")) || (projectSelection && (params.checkout === undefined) === (params.effort === undefined)))
    throw new EngineError("invalid_request", "Invalid engine operation parameters");
  return value as EngineRequest;
}
