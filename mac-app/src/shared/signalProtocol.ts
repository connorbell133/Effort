import type { LeadBinding, TerminalLead } from "./projectOpen.ts";

export const untils = ["idle", "done", "ask"] as const;
export type Until = (typeof untils)[number];

type Effort = { effort: string };
type Target = Effort & { target: string; timeout: number };
export type SendBinding = LeadBinding | TerminalLead;
export type LocalCaller = { block?: string; codexThread?: string; actor?: "app" | "engine" };
export type DeliveryResult = { status: "delivered" | "unknown" | "timeout"; message: string };
type SignalResult = { text: string; exitCode?: 124 };

export type SignalOperations = {
  "block.send": [Effort & { block: string; text: string; binding?: SendBinding }, DeliveryResult];
  "block.sendLocal": [Target & { text: string; queue: boolean; force: boolean; caller?: LocalCaller }, DeliveryResult];
  "signal.ask": [Effort & { text: string; block: string }, SignalResult];
  "signal.done": [Effort & { text?: string; block: string }, SignalResult];
  "signal.wait": [Target & { until: Until }, SignalResult];
};

export class UnknownDelivery extends Error {
  constructor(cause?: unknown) {
    super("The host could not confirm delivery. Check the block before sending the message again.", { cause });
    this.name = "UnknownDelivery";
  }
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const keysAre = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every(key => keys.includes(key));
const string = (value: unknown): value is string => typeof value === "string" && !value.includes("\0");
const optionalText = (value: unknown) => value === undefined || string(value);
const block = (value: unknown) => string(value) && /^block:[\w-]{1,64}$/.test(value);
const effort = (value: unknown) => string(value) && /^[^/\\-][^/\\]*$/.test(value);
const timeout = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value);
const boolean = (value: unknown) => typeof value === "boolean";
const binding = (value: unknown) => {
  if (value === undefined) return true;
  if (!object(value) || !effort(value.effort) || !block(value.block) || !string(value.project)) return false;
  if (value.kind === "opencode") return keysAre(value, ["effort", "block", "project", "kind"]);
  return (value.kind === "claude" || value.kind === "codex") && string(value.session)
    && keysAre(value, ["effort", "block", "project", "kind", "session", "terminal"])
    && (value.terminal === undefined || (value.kind === "codex" && value.terminal === true));
};
const caller = (value: unknown) => value === undefined || (object(value) && keysAre(value, ["block", "codexThread", "actor"])
  && (value.block === undefined || block(value.block)) && optionalText(value.codexThread)
  && (value.actor === undefined || value.actor === "app" || value.actor === "engine"));

export const signalValidators = {
  "block.send": { effort, block, text: string, binding },
  "block.sendLocal": { effort, target: string, timeout, text: string, queue: boolean, force: boolean, caller },
  "signal.ask": { effort, block, text: string },
  "signal.done": { effort, block, text: optionalText },
  "signal.wait": { effort, target: string, timeout, until: (value: unknown) => untils.some(option => option === value) },
};

export const isSignalOperation = (op: string): op is keyof SignalOperations => Object.hasOwn(signalValidators, op);
