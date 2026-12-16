// The project's settings as readable markdown lines, the `{context}` of `texts.project_context` in launches, burst
// briefs and handoffs. People read these in chats and on the dashboard (where escaped JSON wrapped mid-token on a
// phone), and agents read the same lines. The wording is config: `texts.project_fields` in starter/burst.json. The
// project key is internal (a JSON tuple of host and root) and is left out.
import { hostname } from "node:os";
import type { ProjectConfig } from "../shared/effort.ts";

type Bag = Record<string, unknown>;
/** `texts.project_fields`: one template per line kind; a missing one leaves that line out. */
export type ProjectFieldTexts = Record<string, string | undefined>;

const fill = (text: string, values: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) => (key in values ? values[key]! : whole));

/** A markdown code span that holds any text: its fence is one backtick longer than the longest run inside. */
export function code(text: string): string {
  const flat = text.replace(/\s*\n\s*/g, " ");
  const longest = Math.max(0, ...(flat.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  const pad = flat.startsWith("`") || flat.endsWith("`") ? " " : "";
  return fence + pad + flat + pad + fence;
}

function value(v: unknown): string {
  if (Array.isArray(v) && v.length && v.every((item) => typeof item === "string")) return v.map(code).join(", ");
  return code(typeof v === "string" ? v : JSON.stringify(v));
}

/** A settings object as `key value` pairs, the key as stored with spaces for underscores. */
const fields = (bag: Bag) =>
  Object.entries(bag)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k.replaceAll("_", " ")} ${value(v)}`)
    .join(", ");

/**
 * This machine as people know it on the network ("opt-mac"), without the mDNS ".local" suffix. A project's own host
 * is stored as "local", which means "the engine reading this" and is right only on that machine: the gateway renames
 * it for each viewer in data (hostIds.ts), but cannot reach text written into a chat or handoff.
 */
export const machineName = (name = hostname()) => name.replace(/\.local\.?$/i, "") || name;

export function projectContextText(p: ProjectConfig, texts: ProjectFieldTexts, machine = machineName()): string {
  const out: string[] = [];
  const line = (kind: string, values: Record<string, string>) => {
    if (texts[kind]) out.push(fill(texts[kind], values));
  };
  const part = (kind: string, values: Record<string, string>) => (texts[kind] ? [fill(texts[kind], values)] : []);
  line("project", { name: code(p.name), host: code(p.host === "local" ? machine : p.host), root: code(p.root) });
  for (const f of p.folders ?? []) {
    const details = [
      ...(f.repo ? part("repo", { repo: code(f.repo) }) : []),
      ...(f.prefixes?.length ? part("prefixes", { prefixes: f.prefixes.map(code).join(", ") }) : []),
    ];
    line("folder", { path: code(f.path), details: details.length ? ` (${details.join("; ")})` : "" });
  }
  if (p.linear_projects?.length)
    line("linear_projects", {
      projects: p.linear_projects.map((l) => (l.name ? `${l.name} (${code(l.id)})` : code(l.id))).join(", "),
    });
  if (p.jj_enabled) line("jj", {});
  const burst = p.burst as Bag & { default?: string; profiles?: Record<string, Bag>; checkout_policy?: Bag };
  if (burst?.default) line("default", { profile: code(burst.default) });
  for (const [name, profile] of Object.entries(burst?.profiles ?? {}))
    line("profile", { profile: code(name), fields: profile && typeof profile === "object" ? fields(profile) : value(profile) });
  if (burst?.checkout_policy && Object.keys(burst.checkout_policy).length)
    line("checkout_policy", { fields: fields(burst.checkout_policy) });
  if (p.bootstrap?.copy?.length || p.bootstrap?.setup)
    line("bootstrap", { fields: fields({ copy: p.bootstrap.copy?.length ? p.bootstrap.copy : undefined, setup: p.bootstrap.setup }) });
  for (const c of p.conflicts ?? []) line("conflict", { key: code(c.key), efforts: c.efforts.join(", ") });
  return out.join("\n");
}
