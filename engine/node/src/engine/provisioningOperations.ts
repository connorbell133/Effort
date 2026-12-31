import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DamagedFileError } from "../shared/damagedFile.ts";
import { EngineError } from "../shared/engineProtocol.ts";
import { effortKey } from "../shared/effort.ts";
import type {
  EffortCreate, EffortInit, EffortProjectAssign, LocalProjectSelection, ProjectLeadOpen, ProvisionedEffort,
  ProvisioningId, ProvisioningOperation, ProvisioningReceipt, ProjectGitSetup, ProjectLeadBindingRequest,
} from "../shared/provisioning.ts";
import { acquireLock, configFiles, effortHome, initConfig, loadConfig, loadState, recordedSession, rex, sessions, type Bag } from "./core.ts";
import { resolveLeadBinding } from "../adapters/leadBinding.ts";
import { holdEffortName, inspectProject, inspectProjectProvider, newEffort, openProjectLead, projectSetupGit, resumeProvisionedLead } from "./launch.ts";
import { operationFingerprint, operationJournal } from "./operationJournal.ts";
import { assignEffortProject, AssignmentRefused, inspectEffortProject, savedAssignment } from "./projectAssignment.ts";
import { ProjectLeadError } from "./projectLeadError.ts";

type Intent =
  | { operation: "effort.create"; effort: string; project: string }
  | { operation: "effort.init"; effort: string; session: string; label: string }
  | { operation: "effort.project.assign"; effort: string; session: string; project: string }
  | { operation: "project.lead.open"; project: string };
type Outcome = { intent: Intent; dispatched: boolean; result?: ProvisioningReceipt };
const journal = operationJournal<"provisioning", Outcome>("provisioning", "provisioning-receipts");
type Saved = NonNullable<ReturnType<typeof journal.read>>;
type Work =
  | { op: "effort.create"; params: EffortCreate }
  | { op: "effort.init"; params: EffortInit }
  | { op: "effort.project.assign"; params: EffortProjectAssign }
  | { op: "project.lead.open"; params: ProjectLeadOpen };

const slug = (name: string) => name.replace(/[^A-Za-z0-9_.-]+/g, "-");
const unknown = (saved: Saved, message = "The host cannot confirm this provisioning request. Inspect the same effort or session before retrying."): ProvisioningReceipt =>
  ({ phase: "uncertain", operation: saved.outcome.intent.operation, requestId: saved.requestId, message });
const complete = (saved: Saved, effort: ProvisionedEffort): ProvisioningReceipt =>
  ({ phase: "complete", operation: saved.outcome.intent.operation, requestId: saved.requestId, effort });

function projectOf(params: LocalProjectSelection) {
  return inspectProject(params.effort ? loadConfig(params.effort, { allowPath: false }) : {}, params.host, params.checkout);
}

function intentOf(work: Work): Intent {
  if (work.op === "effort.project.assign")
    return { operation: work.op, effort: work.params.effort, session: work.params.session, project: work.params.project };
  if (work.op === "effort.init") {
    const found = sessions().filter(session => session.session_id === work.params.session);
    if (found.length !== 1 || typeof found[0]!.label !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/.test(found[0]!.label.trim()))
      throw new EngineError("invalid_request", "Choose a live Rex session with an effort name.");
    return { operation: work.op, session: work.params.session, effort: slug(found[0]!.label), label: found[0]!.label };
  }
  const project = work.op === "effort.create"
    ? projectOf({ host: work.params.host, checkout: work.params.checkout })
    : projectOf(work.params);
  if (project.key !== work.params.expectedProject)
    throw new EngineError("invalid_request", "Project ownership changed. Inspect the folder again.");
  return work.op === "effort.create"
    ? { operation: work.op, project: project.key, effort: slug(work.params.name) }
    : { operation: work.op, project: project.key };
}

function evidence(saved: Saved): ProvisioningReceipt {
  if (saved.outcome.result?.phase === "complete" || saved.outcome.result?.phase === "failed") return saved.outcome.result;
  const { intent } = saved.outcome;
  if (intent.operation === "effort.project.assign") {
    // The association and its request ID are one atomic config write, so the config alone settles an interrupted request.
    const found = savedAssignment(intent.effort, saved.requestId);
    if (typeof found === "object") return complete(saved, found);
    if (found === "other" && saved.outcome.dispatched)
      return unknown(saved, "The effort's config no longer shows this assignment. Refresh the effort before choosing a project.");
    return { phase: "failed", operation: intent.operation, requestId: saved.requestId,
      message: "The host stopped before it saved this assignment, so this request changed nothing. Review the effort and try again." };
  }
  if (intent.operation === "effort.init") {
    // Registration can be recovered from exact durable ownership even if the host stopped
    // before journaling a retry's reused receipt. A label alone cannot establish ownership.
    const owners = readableConfigs().configs.filter(cfg => recordedSession(cfg) === intent.session);
    if (owners.length > 1) return unknown(saved, "Multiple effort configs claim the selected Rex session.");
    if (owners.length === 1) {
      const owner = owners[0]!;
      return complete(saved, { host: "local", name: basename(owner._path, ".json"), session: owner.session, path: owner._path,
        ...(owner._provisioning?.requestId !== saved.requestId && { disposition: "reused" }) });
    }
  }
  // loadConfig takes a path that does not exist for a session's name, and searches every config for it.
  const configs = "effort" in intent
    ? [join(effortHome, "efforts", intent.effort + ".json")].filter(file => existsSync(file)).map(file => loadConfig(file))
    : readableConfigs().configs;
  for (const config of configs) {
    let mark = config._provisioning;
    let reopened = false;
    if (intent.operation === "project.lead.open") {
      if (config.project_lead !== intent.project) continue;
      const lead = loadState(config).project_lead;
      if (!lead || lead.starting || lead.failed_start) continue;
      reopened = lead.reopened_request === saved.requestId;
      if (reopened) mark = { requestId: saved.requestId, session: lead.session, block: lead.block };
      if (lead.session !== mark?.session || lead.block !== mark?.block) continue;
    }
    if (mark?.requestId !== saved.requestId || typeof mark.session !== "string") continue;
    if (intent.operation === "effort.init" && mark.session !== intent.session) continue;
    return complete(saved, { host: "local", name: basename(config._path, ".json"), session: config.session, path: config._path,
      ...(mark.block && { orchestrator: mark.block }), ...(reopened && { disposition: "reused" }) });
  }
  return saved.outcome.result ?? unknown(saved);
}

async function existing(id: string, resume: boolean): Promise<ProvisioningReceipt | null> {
  const prior = journal.read(id);
  if (!prior) return null;
  const release = await journal.lock(id);
  if (!release) return { phase: "in_progress", operation: prior.outcome.intent.operation, requestId: id, message: "The host is still provisioning this request." };
  try {
    const saved = journal.read(id)!;
    if (!resume) return evidence(saved);
    const provisional = evidence(saved);
    if (provisional.phase === "complete" || provisional.phase === "failed") return provisional;
    if (saved.outcome.intent.operation === "project.lead.open") {
      try { await resumeProvisionedLead(saved.outcome.intent.project, id); }
      catch (error) { return unknown(saved, error instanceof Error ? error.message : String(error)); }
    }
    const result = evidence(saved);
    if (result.phase === "complete") journal.save({ ...saved, outcome: { ...saved.outcome, result } });
    return result;
  } finally { release(); }
}

/** Every effort config, with those that cannot be read apart. */
function readableConfigs(): { configs: Bag[]; damaged: Array<{ file: string; text: string; error: DamagedFileError }> } {
  const configs: Bag[] = [], damaged: Array<{ file: string; text: string; error: DamagedFileError }> = [];
  for (const file of configFiles()) {
    try { configs.push(loadConfig(file)); }
    catch (error) {
      if (!(error instanceof DamagedFileError)) throw error;
      damaged.push({ file, text: readFileSync(file, "utf8"), error });
    }
  }
  return { configs, damaged };
}

async function initialize(intent: Extract<Intent, { operation: "effort.init" }>, requestId: string, signal?: AbortSignal): Promise<ProvisionedEffort> {
  const releaseSession = await acquireLock(join(effortHome, "effort-registration", createHash("sha256").update(intent.session).digest("hex") + ".lock"), false, signal);
  try {
    const release = await holdEffortName(intent.label, signal);
    try {
      const live = sessions();
      const matches = live.filter(session => session.session_id === intent.session);
      if (matches.length !== 1 || matches[0]!.label !== intent.label)
        throw Error("The selected Rex session changed. Inspect it again.");
      signal?.throwIfAborted();
      const { configs, damaged } = readableConfigs();
      // A damaged config that names another session is no reason to refuse. One that may own this session or its name is,
      // and one that names no session may be this session's effort under an earlier label.
      const claimed = damaged.find(({ file, text }) => effortKey(basename(file, ".json")) === effortKey(intent.effort) ||
        text.includes(intent.session) || text.includes(JSON.stringify(intent.label)) || !/"session_id"\s*:\s*"session:[^"]+"/.test(text));
      if (claimed) throw new DamagedFileError(claimed.error.path, claimed.error.reason,
        `cannot tell whether an effort already runs in ${intent.label}: the effort config ${claimed.error.path} is damaged (${claimed.error.reason}). Repair or remove it, then try again.`);
      const uniqueLabel = live.filter(session => session.label === intent.label).length === 1;
      const owners = configs.filter(cfg => recordedSession(cfg) === intent.session ||
        (!recordedSession(cfg) && uniqueLabel && cfg.session === intent.label));
      if (owners.length > 1) throw Error("Multiple effort configs claim this Rex session. Resolve their ownership before registering it.");
      if (owners.length === 1) {
        const owner = owners[0]!;
        return { host: "local", name: basename(owner._path, ".json"), session: owner.session, path: owner._path, disposition: "reused" };
      }
      const key = effortKey(intent.effort);
      const collision = configs.find(cfg => effortKey(basename(cfg._path, ".json")) === key || effortKey(String(cfg.session ?? "")) === key);
      if (collision) throw Error(`Another effort named ${collision.session} already uses this name. Rename the selected Rex session before making it a separate effort.`);
      const path = initConfig(intent.label, intent.effort, { session_id: intent.session, _provisioning: { requestId, session: intent.session, block: null } });
      return { host: "local", name: intent.effort, session: intent.label, path };
    } finally { release!(); }
  } finally { releaseSession!(); }
}

async function provision(work: Work, signal?: AbortSignal): Promise<ProvisioningReceipt> {
  const { requestId } = work.params;
  const fingerprint = operationFingerprint({ operation: work.op, ...work.params });
  const release = await journal.lock(requestId);
  if (!release) return { phase: "in_progress", operation: work.op, requestId, message: "The host is still provisioning this request." };
  try {
    const prior = journal.read(requestId);
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        throw new EngineError("invalid_request", "This request ID already belongs to different provisioning parameters.");
      return evidence(prior);
    }
    signal?.throwIfAborted();
    const intent = intentOf(work);
    const outcome: Outcome = { intent, dispatched: false };
    const saved = journal.create(requestId, "effort" in intent ? intent.effort : "", fingerprint, outcome);
    journal.save(saved);
    const provisioning = {
      requestId,
      signal,
      dispatched: () => outcome.dispatched,
      onDispatch: () => {
        signal?.throwIfAborted();
        outcome.dispatched = true;
        journal.save(saved);
      },
    };
    try {
      let effort: ProvisionedEffort;
      if (work.op === "effort.create") {
        const { name, checkout, expectedProject, agent, model, level } = work.params;
        effort = await newEffort(name, { repo: checkout, expectedProject, selectedAgent: agent, agent, model, level, quiet: true, provisioning }) as ProvisionedEffort;
      } else if (work.op === "effort.init") {
        if (intent.operation !== "effort.init") throw Error("Missing session identity");
        effort = await initialize(intent, requestId, signal);
      } else if (work.op === "effort.project.assign") {
        effort = await assignEffortProject(work.params, provisioning.onDispatch, signal);
      } else {
        const { effort: name, host, checkout, agent, expectedProject } = work.params;
        effort = await openProjectLead(name ? loadConfig(name, { allowPath: false }) : {}, host, checkout, agent, expectedProject, provisioning) as ProvisionedEffort;
      }
      outcome.result = complete(saved, effort);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      outcome.result = {
        phase: outcome.dispatched ? "uncertain" : "failed",
        operation: work.op, requestId, message,
        ...(error instanceof ProjectLeadError && { problem: { ...error.projectLead } }),
        ...(error instanceof AssignmentRefused && { problem: { code: error.code, message } }),
      };
      if (work.op === "effort.project.assign" && outcome.dispatched) {
        // The write threw: read back whether the rename landed instead of leaving a local fact uncertain.
        outcome.result = undefined;
        const settled = evidence(saved);
        outcome.result = settled.phase === "failed" ? { ...settled, message } : settled;
      }
    }
    journal.save(saved);
    return evidence(saved);
  } finally { release(); }
}

function provider(params: LocalProjectSelection) {
  return inspectProjectProvider(params.effort ? loadConfig(params.effort, { allowPath: false }) : {}, params.host, params.checkout);
}

function leadBinding({ effort, block, project }: ProjectLeadBindingRequest) {
  const cfg = loadConfig(effort, { allowPath: false });
  if (!cfg._path) return null;
  return resolveLeadBinding(effort, block, project, cfg, loadState(cfg), async () => {
    const process = JSON.parse(rex("block", "call", "-s", block, "-b", block, "process", "{}"));
    return process.foreground ?? process.child ?? {};
  });
}

export function runWorkflowOperation(op: Work["op"] | "project.inspect" | "effort.project.inspect" | "project.provider" | "project.git" | "project.lead.binding" |
  "provisioning.lookup" | "provisioning.resume", params: Work["params"] | LocalProjectSelection | ProjectGitSetup | ProjectLeadBindingRequest |
  ProvisioningId, signal?: AbortSignal) {
  switch (op) {
    case "project.inspect": return projectOf(params as LocalProjectSelection);
    case "effort.project.inspect": return inspectEffortProject((params as { effort: string }).effort);
    case "project.provider": return provider(params as LocalProjectSelection);
    case "project.git": {
      const request = params as ProjectGitSetup;
      return projectSetupGit(loadConfig(request.effort, { allowPath: false }), request.host, undefined, request.expectedProject);
    }
    case "project.lead.binding": return leadBinding(params as ProjectLeadBindingRequest);
    case "provisioning.lookup": return existing((params as ProvisioningId).requestId, false);
    case "provisioning.resume": return existing((params as ProvisioningId).requestId, true);
    default: return provision({ op, params } as Work, signal);
  }
}
