// The project's settings as readable markdown fields, for `texts.project_context` in launches, burst briefs and
// handoffs. People read these in chats and on the dashboard (where escaped JSON wrapped mid-token on a phone), and
// agents read the same lines. The project key is internal (a JSON tuple of host and root) and is left out.
import type { ProjectConfig } from "../shared/effort.ts";

type Bag = Record<string, unknown>;

/** A markdown code span that holds any text: its fence is one backtick longer than the longest run inside. */
export function code(text: string): string {
  const flat = text.replace(/\s*\n\s*/g, " ");
  const longest = Math.max(0, ...(flat.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = flat.startsWith("`") || flat.endsWith("`") ? " " : "";
  return fence + pad + flat + pad + fence;
}

function value(v: unknown): string {
  if (Array.isArray(v)) return v.length ? v.map((item) => value(item)).join(", ") : "none";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (v && typeof v === "object") return code(JSON.stringify(v));
  return code(String(v));
}

const fields = (bag: Bag) =>
  Object.entries(bag)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k.replaceAll("_", " ")} ${value(v)}`)
    .join(", ");

export function projectContextText(p: ProjectConfig): string {
  const out = [`- project ${code(p.name)} on host ${code(p.host)}, root ${code(p.root)}`];
  for (const f of p.folders ?? []) {
    const extra = [
      ...(f.repo ? [`repo ${code(f.repo)}`] : []),
      ...(f.prefixes?.length ? [`prefixes ${f.prefixes.map(code).join(", ")}`] : []),
    ];
    out.push(`- folder ${code(f.path)}${extra.length ? ` (${extra.join("; ")})` : ""}`);
  }
  if (p.linear_projects?.length)
    out.push("- Linear projects " + p.linear_projects.map((l) => (l.name ? `${l.name} (${code(l.id)})` : code(l.id))).join(", "));
  if (p.jj_enabled) out.push("- jj diffs on");
  const burst = p.burst as Bag & { default?: string; profiles?: Record<string, Bag>; checkout_policy?: Bag };
  if (burst?.default) out.push(`- default profile ${code(burst.default)}`);
  for (const [name, profile] of Object.entries(burst?.profiles ?? {})) {
    const text = profile && typeof profile === "object" ? fields(profile) : value(profile);
    out.push(`- profile ${code(name)}${text ? ": " + text : ""}`);
  }
  if (burst?.checkout_policy && Object.keys(burst.checkout_policy).length)
    out.push("- checkout policy: " + fields(burst.checkout_policy));
  if (p.bootstrap?.copy?.length || p.bootstrap?.setup)
    out.push("- new checkouts: " + fields({ copy: p.bootstrap.copy?.length ? p.bootstrap.copy : undefined, setup: p.bootstrap.setup }));
  for (const c of p.conflicts ?? []) out.push(`- conflicting setting ${code(c.key)} between efforts ${c.efforts.join(", ")}`);
  return out.join("\n");
}
