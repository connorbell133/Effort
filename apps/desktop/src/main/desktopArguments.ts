import { validSkillList } from "./requestPolicy.ts";
import { NEW_EFFORT_NAME, type NewEffortRequest, type SwitchTarget } from "@effort/ui/bridge";

/** Skill names or paths selected for only this run. */
export function assertSkillList(list: unknown): asserts list is string[] | undefined {
  if (!validSkillList(list)) throw new Error("skills: a list of skill names or paths");
}
/** The bridge accepts effort names with no path components. */
export function effortArg(effort: unknown): string {
  if (typeof effort !== "string" || !/^[^/\\\-\0][^/\\\0]*$/.test(effort)) throw new Error("effort: a name, not a path");
  return effort;
}

/** Validate the text that will be submitted to the engine. */
const MAX_NOTE = 4000;
export function noteText(text: unknown): string {
  if (typeof text !== "string" || !text.trim() || text.length > MAX_NOTE || text.includes("\0"))
    throw new Error(`note: some text, ${MAX_NOTE} characters at most`);
  return text.trim();
}

/** Resolve the ready harness for either a new orchestrator or a switch. */
export function readyTarget(agent: unknown, targets: readonly SwitchTarget[]) {
  const target = targets.find((item) => item.agent === agent);
  if (!target || !/^[a-z0-9_][\w-]{0,127}$/i.test(target.agent)) throw new Error("agent: choose a ready harness");
  return target;
}

export function listedModel(target: SwitchTarget, model: unknown): string {
  if (typeof model !== "string" || !/^[\w][\w.:/[\]-]{0,199}$/.test(model) || !target.models.some((item) => item.id === model))
    throw new Error("model: choose a listed model");
  return model;
}

/** Validate an effort name and the selections supplied by the desktop picker. */
export function newEffortRequest(req: unknown, targets?: readonly SwitchTarget[]): NewEffortRequest {
  const { name, dir, agent, model, effort } = (req ?? {}) as Record<string, unknown>;
  if (typeof name !== "string" || !NEW_EFFORT_NAME.test(name) || name !== name.trim())
    throw new Error("name: letters, digits, spaces, _ . - (no slash), 64 at most");
  if (typeof dir !== "string" || !dir.startsWith("/") || dir.includes("\0")) throw new Error("dir: an absolute path");
  if (agent === undefined) {
    if (model !== undefined || effort !== undefined) throw new Error("model and effort need an agent");
    return { name, dir };
  }
  if (typeof agent !== "string" || !/^[a-z0-9_][\w-]{0,127}$/i.test(agent)) throw new Error("agent: choose a ready harness");
  if (model !== undefined && (typeof model !== "string" || !/^[\w][\w.:/[\]-]{0,199}$/.test(model)))
    throw new Error("model: choose a listed model");
  if (effort !== undefined && (typeof effort !== "string" || !/^\w{1,32}$/.test(effort)))
    throw new Error("effort: choose a listed level");
  if (targets) {
    const target = readyTarget(agent, targets);
    if (model !== undefined) listedModel(target, model);
    if (effort !== undefined && !target.efforts.includes(effort)) throw new Error("effort: choose a listed level");
  }
  return { name, dir, agent, model, effort };
}
