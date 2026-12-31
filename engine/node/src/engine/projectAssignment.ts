// Assigning a registered effort to an existing project (EFT-400). The association is the effort config's own `project`
// field, the one `new` and a Team Lead launch write, so the Board, the portfolio and bursts read it as they always have.
// Nothing here reads a block's folder to choose a project: the caller names one and the owner checks it still exists.
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import { EngineError } from "../shared/engineProtocol.ts";
import type { EffortProject, EffortProjectAssign, EffortProjectProblem, ProvisionedEffort } from "../shared/provisioning.ts";
import { acquireLock, configFiles, effortHome, loadConfig, rawBlocks, readJson, recordedSession, sessions, withLock, writeJson, type Bag } from "./core.ts";
import { projectOf } from "./project.ts";
import { AmbiguousProject, heldProjectSettings, invalidateResolution, projectIdentity, savedLocalProjects } from "./projectConfig.ts";

export class AssignmentRefused extends Error {
  readonly code: EffortProjectProblem;
  constructor(code: EffortProjectProblem, message: string) {
    super(message);
    this.code = code;
  }
}

type Identity = { key: string; name: string; root: string };

function exactEffort(effort: string): Bag {
  try { return loadConfig(effort, { allowPath: false, exactName: true }); }
  catch { throw new EngineError("invalid_request", `${JSON.stringify(effort)} is not a registered effort on this host.`); }
}

/** Every other readable config. A damaged one is doctor's to report and never stops this effort's assignment. */
function otherConfigs(path: string): Bag[] {
  return configFiles().filter(file => file !== path).flatMap(file => {
    try { return [loadConfig(file)]; } catch { return []; }
  });
}

/** The Rex session this effort records, only while it is live and no other effort records it too. */
function ownedSession(cfg: Bag, others: Bag[], live: Bag[]): string {
  const session = recordedSession(cfg);
  if (!session) throw new AssignmentRefused("session_unrecorded", "This effort has no recorded Rex session yet. Open it once, then assign it.");
  if (others.some(other => recordedSession(other) === session))
    throw new AssignmentRefused("session_shared", "Another effort also claims this Rex session. Resolve their ownership before assigning a project.");
  if (live.filter(row => row.session_id === session).length !== 1)
    throw new AssignmentRefused("session_changed", "The effort's recorded Rex session is no longer running. A session recreated under the same name is not the same session.");
  return session;
}

/**
 * The project the Board already shows for this effort. An older effort without a saved project can still belong to one
 * through its orchestrator's folder; that read must succeed, or the effort would look unassigned when it is not.
 */
function currentProject(cfg: Bag, session: string): Identity | null {
  try {
    const blocks = projectOf(cfg) || !cfg.orchestrator ? []
      : rawBlocks(session, cfg).map(b => ({ ...b, role: b.name === cfg.orchestrator ? "orchestrator" : "" }));
    const project = projectIdentity(cfg, blocks);
    if (!project && (cfg.project || cfg.checkout || cfg.project_lead))
      throw new AssignmentRefused("project_unusable", "This effort already records a project the owner cannot read. Repair its config before assigning another.");
    return project;
  } catch (error) {
    if (error instanceof AmbiguousProject) throw new AssignmentRefused("project_unusable", error.message);
    throw error;
  }
}

function existingProjects(others: Bag[]): Identity[] {
  const found = new Map<string, Identity>();
  for (const cfg of [...savedLocalProjects().map(({ host, root }) => ({ project: { host, root } })), ...others]) {
    let project;
    try { project = projectIdentity(cfg); }
    catch (error) {
      if (error instanceof AmbiguousProject) continue;
      throw error;
    }
    if (project?.host === "local" && !found.has(project.key) && statSync(project.root, { throwIfNoEntry: false })?.isDirectory())
      found.set(project.key, { key: project.key, name: project.name, root: project.root });
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

/** Changes when the effort's session or anything that decides its project changes, and not for a rename or a setting. */
const revisionOf = (cfg: Bag, project: Identity | null) => createHash("sha256").update(JSON.stringify([
  recordedSession(cfg) ?? null, cfg.project ?? null, cfg.checkout ?? null, cfg.project_lead ?? null, cfg.orchestrator ?? null, project?.key ?? null,
])).digest("hex").slice(0, 16);

const named = ({ key, name }: Identity) => ({ key, name });

export function inspectEffortProject(effort: string): EffortProject {
  const cfg = exactEffort(effort);
  const others = otherConfigs(cfg._path);
  let project: Identity | null = null;
  let problem: EffortProject["problem"];
  try {
    project = currentProject(cfg, ownedSession(cfg, others, sessions()));
    if (project) problem = { code: "already_assigned", message: `This effort already belongs to ${project.name}.` };
  } catch (error) {
    if (!(error instanceof AssignmentRefused)) throw error;
    problem = { code: error.code, message: error.message };
  }
  return {
    host: "local", effort: cfg.name, label: String(cfg.session), session: recordedSession(cfg) ?? null,
    revision: revisionOf(cfg, project), project: project && named(project), projects: existingProjects(others),
    settings: heldProjectSettings(cfg), ...(problem && { problem }),
  };
}

/** `onDispatch` runs immediately before the one write, once every check has passed under both locks. */
export async function assignEffortProject(
  { effort, session, revision, project: key, requestId }: EffortProjectAssign, onDispatch: () => void, signal?: AbortSignal,
): Promise<ProvisionedEffort> {
  // The projects lock keeps the selected project's folders from moving to another project while this decides.
  const release = await acquireLock(join(effortHome, "projects.lock"), false, signal);
  try {
    invalidateResolution();
    const path = exactEffort(effort)._path as string;
    const others = otherConfigs(path);
    const live = sessions();
    const target = existingProjects(others).find(project => project.key === key);
    return withLock(path + ".lock", () => {
      const cfg = loadConfig(path);
      const recorded = ownedSession(cfg, others, live);
      if (recorded !== session)
        throw new AssignmentRefused("session_changed", "This effort now runs in another Rex session. Refresh it before assigning a project.");
      const done = (project: Identity, reused: boolean): ProvisionedEffort =>
        ({ host: "local", name: cfg.name, session: cfg.session, path, project: named(project), ...(reused && { disposition: "reused" }) });
      const current = currentProject(cfg, session);
      if (current?.key === key) return done(current, true);
      if (current) throw new AssignmentRefused("already_assigned", `This effort already belongs to ${current.name}. It was not moved.`);
      if (revisionOf(cfg, current) !== revision)
        throw new AssignmentRefused("revision_conflict", "This effort changed after it was shown. Review it and choose the project again.");
      if (!target) throw new AssignmentRefused("project_missing", "That project no longer exists on this host, or its folder is gone.");
      const project = { host: "local", root: target.root };
      if (projectIdentity({ ...cfg, project }, [])?.key !== key)
        throw new AssignmentRefused("project_missing", "That project's folder now belongs to another project. Refresh the list.");
      signal?.throwIfAborted();
      onDispatch();
      writeJson(path, { ...readJson(path), project, _project_assignment: { requestId, session, project: named(target) } });
      return done(target, false);
    });
  } finally {
    invalidateResolution();
    release!();
  }
}

/** What the effort's config proves about one request: the assignment it saved, another request's, or none. */
export function savedAssignment(effort: string, requestId: string): ProvisionedEffort | "other" | "none" {
  let cfg: Bag;
  try { cfg = loadConfig(effort, { allowPath: false, exactName: true }); } catch { return "other"; }
  const mark = cfg._project_assignment;
  if (!mark) return "none";
  if (mark.requestId !== requestId) return "other";
  return { host: "local", name: cfg.name, session: cfg.session, path: cfg._path, project: mark.project };
}
