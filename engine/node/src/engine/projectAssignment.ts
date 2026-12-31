// Assigning a registered effort to an existing project (EFT-400). The association is the effort config's own `project`
// field, the one `new` and a Team Lead launch write, so the Board, the portfolio and bursts read it as they always have.
// Nothing here reads a block's folder to choose a project: the caller names one and the owner checks it still exists.
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import { EngineError } from "../shared/engineProtocol.ts";
import type {
  EffortProject, EffortProjectAssign, EffortProjectChoice, EffortProjectEffect, EffortProjectProblem, ProvisionedEffort,
} from "../shared/provisioning.ts";
import { loadBurst, resolveBurst } from "./burst.ts";
import { policyOf } from "./checkoutPolicy.ts";
import { acquireLock, configFiles, effortHome, loadConfig, rawBlocks, readJson, recordedSession, sessions, withLock, writeJson, type Bag } from "./core.ts";
import { projectOf, projectPath } from "./project.ts";
import { AmbiguousProject, invalidateResolution, projectConfigWith, projectIdentity, projectOwnedValues, savedLocalProjects } from "./projectConfig.ts";

export class AssignmentRefused extends Error {
  readonly code: EffortProjectProblem;
  constructor(code: EffortProjectProblem, message: string) {
    super(message);
    this.code = code;
  }
}

type Identity = NonNullable<ReturnType<typeof projectIdentity>>;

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

/**
 * The projects with a saved root whose folder is still there: a saved setup, or another effort's saved project or
 * checkout. One known only through a block's folder is not offered, since nothing saved says it is a project.
 */
function existingProjects(others: Bag[]): Identity[] {
  const found = new Map<string, Identity>();
  for (const cfg of [...savedLocalProjects().map(({ host, root }) => ({ project: { host, root } })), ...others]) {
    let project;
    if (!projectPath(cfg)) continue;
    try { project = projectIdentity(cfg); }
    catch (error) {
      if (error instanceof AmbiguousProject) continue;
      throw error;
    }
    if (project?.host === "local" && !found.has(project.key) && statSync(project.root, { throwIfNoEntry: false })?.isDirectory())
      found.set(project.key, project);
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

/** The project each other effort belongs to as loadBurst sees it, a block's folder included. */
function memberships(others: Bag[]): Map<string, Bag[]> {
  const members = new Map<string, Bag[]>();
  for (const cfg of others) {
    let key;
    try { key = projectIdentity(cfg)?.key; }
    catch (error) {
      if (error instanceof AmbiguousProject) continue;
      throw error;
    }
    if (key) members.set(key, [...members.get(key) ?? [], cfg]);
  }
  return members;
}

const shown = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const listed = (conflicts: { key: string; efforts: string[] }[]) => conflicts.map(c => `${c.key} (${c.efforts.join(", ")})`).join("; ");

/** What joining does to the settings in effect, resolved by the code every launch and Board read uses. */
function effectOf(cfg: Bag, target: Identity, members: Bag[]): EffortProjectEffect {
  const joined = projectConfigWith(target, [...members, cfg]), alone = projectConfigWith(target, members);
  if (joined.conflicts.length) {
    const already = new Set(alone.conflicts.map(c => c.key)), added = joined.conflicts.filter(c => !already.has(c.key));
    throw new AssignmentRefused("settings_conflict", added.length
      ? `Joining ${target.name} would leave its efforts disagreeing on ${listed(added)}. Set the project's own value or make them the same first.`
      : `${target.name}'s efforts already disagree on ${listed(alone.conflicts)}. Set the project's own value first; this effort did not cause it.`);
  }
  const before = loadBurst({ burst: cfg.burst }, undefined, { initialize: false });
  const after = resolveBurst(cfg.burst, before._global, joined.burst);
  const was = projectOwnedValues(before), is = projectOwnedValues(after);
  const had = projectOwnedValues(alone.burst), has = projectOwnedValues(joined.burst);
  const differ = (a: Bag, b: Bag) => (key: string) => JSON.stringify(a[key]) !== JSON.stringify(b[key]);
  const policy = policyOf(before) as unknown as Bag, joinedPolicy = policyOf(after) as unknown as Bag;
  return {
    adopted: Object.keys(has).filter(differ(had, has)).sort(),
    changed: Object.keys(is).filter(differ(was, is)).sort()
      .map(key => ({ key, from: Object.hasOwn(was, key) ? shown(was[key]) : null, to: shown(is[key]) })),
    dropped: Object.keys(was).filter(key => !Object.hasOwn(is, key)).sort(),
    checkout: Object.keys(joinedPolicy).filter(differ(policy, joinedPolicy)).sort()
      .map(key => ({ key: "burst.checkout_policy." + key, from: shown(policy[key]), to: shown(joinedPolicy[key]) })),
  };
}

/**
 * One project as this effort may choose it. The revision changes when the effort's session, anything that decides its
 * project, or the effect of joining changes, and not for a rename or a setting that makes no difference.
 */
function choiceOf(cfg: Bag, target: Identity, members: Bag[]): EffortProjectChoice {
  let outcome: { effect: EffortProjectEffect } | { problem: NonNullable<EffortProjectChoice["problem"]> };
  try { outcome = { effect: effectOf(cfg, target, members) }; }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    outcome = { problem: error instanceof AssignmentRefused ? { code: error.code, message }
      : { code: "project_unusable", message: `The owner cannot read ${target.name}'s settings: ${message}` } };
  }
  const revision = createHash("sha256").update(JSON.stringify([
    recordedSession(cfg) ?? null, cfg.project ?? null, cfg.checkout ?? null, cfg.project_lead ?? null, cfg.orchestrator ?? null, target.key, outcome,
  ])).digest("hex").slice(0, 16);
  return { key: target.key, name: target.name, root: target.root, revision, ...outcome };
}

const named = ({ key, name }: Identity) => ({ key, name });

export function inspectEffortProject(effort: string): EffortProject {
  const cfg = exactEffort(effort);
  const others = otherConfigs(cfg._path);
  const base = { host: "local" as const, effort: cfg.name, label: String(cfg.session), session: recordedSession(cfg) ?? null };
  try {
    const project = currentProject(cfg, ownedSession(cfg, others, sessions()));
    if (project) return { ...base, project: named(project), projects: [],
      problem: { code: "already_assigned", message: `This effort already belongs to ${project.name}.` } };
  } catch (error) {
    if (!(error instanceof AssignmentRefused)) throw error;
    return { ...base, project: null, projects: [], problem: { code: error.code, message: error.message } };
  }
  const members = memberships(others);
  return { ...base, project: null, projects: existingProjects(others).map(target => choiceOf(cfg, target, members.get(target.key) ?? [])) };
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
    // Other efforts are read before this config is locked, so a Rex read or a rename never waits on two config locks.
    const target = existingProjects(others).find(project => project.key === key);
    const members = target ? memberships(others).get(key) ?? [] : [];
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
      if (!target) throw new AssignmentRefused("project_missing", "That project no longer exists on this host, or its folder is gone.");
      const choice = choiceOf(cfg, target, members);
      if (choice.problem) throw new AssignmentRefused(choice.problem.code, choice.problem.message);
      if (choice.revision !== revision)
        throw new AssignmentRefused("revision_conflict", "This effort or what joining the project does changed after it was shown. Review it and choose the project again.");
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
