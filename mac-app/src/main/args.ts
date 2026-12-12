import { NEW_EFFORT_NAME, type BurstRequest, type SwitchTarget } from "../shared/effort.ts";

/** `rex-effort burst` flags for a request; the task last, after `--`, so a task starting with "-" stays a task. */
/** Run-only skill names or paths, each as --flag=VALUE so none can read as another flag. */
export function skillFlags(flag: "--skill" | "--without-skill", list: unknown): string[] {
  if (list === undefined) return [];
  if (!Array.isArray(list) || !list.every((s) => typeof s === "string" && s.trim() && !s.includes("\0") && s.length <= 1024))
    throw new Error("skills: a list of skill names or paths");
  return list.map((s) => `${flag}=${s}`);
}

export function burstCheckArgs(effort: string, req: Omit<BurstRequest, "task">): string[] {
  return burstArgs(effort, { ...req, task: "" }).slice(0, -2).concat("--check");
}

export function burstArgs(effort: string, req: BurstRequest): string[] {
  if (req.after && (req.repo || req.dir || req.base)) throw Error("A dependent burst uses the preceding burst's checkout.");
  const flags: [string, string | undefined][] = [
    ["--profile", req.profile],
    ["--repo", req.repo],
    ["--dir", req.dir],
    ["--base", req.base],
    ["--name", req.name],
    ["--parent", req.parent],
  ];
  return effortArgs(
    effort,
    "burst",
    ...(req.after ? [`--after=${req.after}`] : ["--from-orchestrator"]),
    // A burst started from the app is the human's own: its layout needs no further approval (the ask Checkout policy).
    "--approved",
    ...flags.flatMap(([f, v]) => (v ? [f, v] : [])),
    ...skillFlags("--skill", req.skills),
    ...skillFlags("--without-skill", req.without),
    "--",
    req.task,
  );
}

/**
 * An effort name as -e takes it from the bridge: a config or session name, never a path or a flag (-e also takes a
 * config file's path, which the HTTP bridge must not reach).
 */
export function effortArg(effort: unknown): string {
  if (typeof effort !== "string" || !/^[^/\\\-\0][^/\\\0]*$/.test(effort)) throw new Error("effort: a name, not a path");
  return effort;
}

export function effortArgs(effort: unknown, ...args: string[]): string[] {
  return ["-e", effortArg(effort), ...args];
}

export function upkeepArgs(effort: string, command: "sweep" | "retire" | "archive", dry: unknown, extra: string[] = []) {
  if (typeof dry !== "boolean") throw new Error("dry: a boolean");
  return effortArgs(effort, command, "--json", ...(dry ? [] : ["--yes"]), ...extra);
}

/** `rex send` args for a message: a full block id (never a label or a flag), the text after `--` so it is never a flag. */
export function sendArgs(blockId: unknown, text: unknown): ["send", ...string[]] {
  if (typeof blockId !== "string" || !/^block:[0-9a-f-]+$/i.test(blockId)) throw new Error("block: a block id");
  if (typeof text !== "string" || text.includes("\0")) throw new Error("send: some text");
  return ["send", "-b", blockId, "--", text];
}

/** A note's text: one string, the CLI gets it after `--` so it is never a flag. */
export const MAX_NOTE = 4000;
export function noteArgs(effort: unknown, text: unknown): string[] {
  if (typeof text !== "string" || !text.trim() || text.length > MAX_NOTE || text.includes("\0"))
    throw new Error(`note: some text, ${MAX_NOTE} characters at most`);
  return effortArgs(effort, "note", "--json", "--", text.trim());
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

/**
 * `rex-effort new` flags for a request; the CLI checks the name is not taken and the directory exists. The orchestrator's
 * harness, model and effort only as `targets` (the ready harnesses) list them: no agent means the CLI's default, claude.
 */
export function newEffortArgs(req: unknown, targets: readonly SwitchTarget[]): string[] {
  const { name, dir, agent, model, effort } = (req ?? {}) as Record<string, unknown>;
  if (typeof name !== "string" || !NEW_EFFORT_NAME.test(name) || name !== name.trim())
    throw new Error("name: letters, digits, spaces, _ . - (no slash), 64 at most");
  if (typeof dir !== "string" || !dir.startsWith("/") || dir.includes("\0")) throw new Error("dir: an absolute path");
  const flags: string[] = [];
  if (agent !== undefined) {
    const t = readyTarget(agent, targets);
    flags.push("--agent", t.agent);
    if (model !== undefined) flags.push("--model", listedModel(t, model));
    if (effort !== undefined) {
      if (typeof effort !== "string" || !/^\w{1,32}$/.test(effort) || !t.efforts.includes(effort)) throw new Error("effort: choose a listed level");
      flags.push("--effort-level", effort);
    }
  } else if (model !== undefined || effort !== undefined) throw new Error("model and effort need an agent");
  return ["new", "--json", "--repo", dir, ...flags, "--", name];
}

/** Remote project configuration is unsupported; reject before looking up a same-named local effort. */
export function projectConfigArgs(effort: string, host: unknown = "local", changes?: Record<string, string | null>): string[] {
  if (host !== "local") throw Error("Project configuration on remote hosts is not supported yet");
  return effortArgs(effort,"project-config","--json",...(changes === undefined ? [] : [`--update=${JSON.stringify(changes)}`]));
}
