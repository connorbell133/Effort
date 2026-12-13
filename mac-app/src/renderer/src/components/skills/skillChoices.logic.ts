// What the burst and switch dialogs say about skills, from the CLI's own check (`burst --check`, `switch --check`):
// the same judgement the run makes, so the app never offers a run the CLI would refuse.
import type { SkillCheck, SkillOffer, SkillStatus } from "../../../../../../engine/node/src/shared/effort";

const SCOPE: Record<SkillStatus["scope"], string> = {
  repo: "this repo",
  user: "your skills",
  "rex-effort": "rex-effort",
  config: "skill_paths",
  path: "a path",
  system: "system",
};
const home = (p: string, dir?: string) => (dir && p.startsWith(dir + "/") ? "~" + p.slice(dir.length) : p);

/** One line under a skill's name: where it is from and how this harness gets it, or that it cannot. */
export function skillLine(s: SkillStatus | SkillOffer, harness: string, homeDir?: string): string {
  const from = `${SCOPE[s.scope]} · ${home(s.source, homeDir)}`;
  if (s.delivery === "plugin") return `${from} · handed to ${harness} by rex-effort`;
  if (s.delivery === "native") return `${from} · ${harness} finds it${"seen" in s && s.seen ? ` at ${home(s.seen, homeDir)}` : ""}`;
  return `${from} · not available to ${harness}`;
}

export interface SkillPlan {
  blocked: SkillStatus[]; // unavailable and not left out: the run would be refused
  without: string[]; // names to pass as --without-skill
  ready: boolean;
}

/** omitted: names the user chose to leave out for this run (only ever ones the check selected). */
export function skillPlan(check: SkillCheck | null | undefined, omitted: readonly string[]): SkillPlan {
  if (!check) return { blocked: [], without: [], ready: true };
  const without = check.skills.filter((s) => omitted.includes(s.name)).map((s) => s.name);
  const blocked = check.skills.filter((s) => !s.available && !without.includes(s.name));
  return { blocked, without, ready: !blocked.length };
}

/** The confirm button: what the run does about skills, in words. */
export function runLabel(verb: string, plan: SkillPlan): string {
  if (!plan.ready) return `${verb} (${plan.blocked.length} unavailable skill${plan.blocked.length === 1 ? "" : "s"})`;
  return plan.without.length ? `${verb} without ${plan.without.join(", ")}` : verb;
}

/** Offers not yet added, by name; a name already selected (another folder) is shown with its path so the two differ. */
export function offers(check: SkillCheck | null | undefined, added: readonly string[]) {
  if (!check) return [];
  const names = new Set(check.skills.map((s) => s.name));
  return check.discoverable
    .filter((o) => !added.includes(o.path))
    .map((o) => ({ ...o, label: names.has(o.name) ? `${o.name} (${o.path})` : o.name }));
}
