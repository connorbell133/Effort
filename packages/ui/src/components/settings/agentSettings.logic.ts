// What the Agents settings page reads from `rex-effort settings --json`: the harnesses (burst.json `agents`), each
// field with where its value comes from, and what a scope may add, copy or remove. Pure, so it is tested without a DOM.
import type { SettingRow } from "../../shared/effort";
import { configNameProblem, listProblem, profileFieldProblem } from "../../shared/configRules.ts";
import { valued, type Agent, type Source, type Valued } from "../../shared/harnessSettings.ts";
export { agentsFrom, executable, type Agent, type Source, type Valued } from "../../shared/harnessSettings.ts";

/** Where an edit is written: burst.json (every effort) or the effort's own config. */
export type Scope = "global" | "effort";

/** A harness's fields in command-line order (`options` in engine/burst.ts), after its command; prompt passes the task. */
export const AGENT_FIELDS = ["cmd", "model", "effort", "plugin", "skills", "tools", "prompt"] as const;
export type AgentField = (typeof AGENT_FIELDS)[number];

/** A profile's rows by field (agent, model, …): their values and sources. */
export function profileFields(rows: readonly SettingRow[], name: string): Partial<Record<string, Valued>> {
  const pre = `burst.profiles.${name}.`;
  return Object.fromEntries(rows.filter((r) => r.key.startsWith(pre)).map((r) => [r.key.slice(pre.length), valued(r)]));
}

/** The finish modes a profile's `until` can name (burst.json `finish`). */
export function finishModes(rows: readonly SettingRow[]): string[] {
  return rows.flatMap((r) => (r.key.startsWith("burst.finish.") ? [r.key.slice("burst.finish.".length)] : []));
}

/**
 * Whether removing at `scope` takes the thing away: it is set there and nowhere built in (a built-in one cannot be
 * removed, only overridden). Sources are its fields'.
 */
export function removable(sources: readonly Source[], scope: Scope): boolean {
  return sources.length > 0 && !sources.includes("built-in") && sources.includes(scope);
}

/**
 * The dialogs `scope` itself sets, as the object written back to `agents.NAME.dialogs` there. Dialog text may hold dots,
 * so a dialog is never written by its own dotted key; burst.json's dicts merge, so the other layers' entries stay.
 * Implementation note: a text set in both layers shows only the winning one; writing the losing layer drops its copy.
 */
export function dialogsAt(agent: Agent, scope: Scope): Record<string, unknown> {
  return Object.fromEntries(agent.dialogs.filter((d) => d.source === scope).map((d) => [d.text, d.value]));
}

/** A harness or profile as one object, for a copy under a new name. */
export function copyOf(fields: Partial<Record<string, Valued>>, dialogs: Agent["dialogs"] = []): Record<string, unknown> {
  const out: Record<string, unknown> = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v!.value]));
  if (dialogs.length) out.dialogs = Object.fromEntries(dialogs.map((d) => [d.text, d.value]));
  return out;
}

/**
 * The harness and model fields a profile edit writes: only those that changed (EFT-293). A model of "" is the harness
 * default; it is written only when the model shown before was a real one, where "" is the override that hides an
 * inherited model (say the built-in ui profile's opus after a switch to codex). An untouched model is never written.
 */
export function profileHarnessChanges(
  before: { agent: string; model: string },
  next: { agent: string; model: string },
): Partial<Record<"agent" | "model", string>> {
  return {
    ...(next.agent !== before.agent ? { agent: next.agent } : {}),
    ...(next.model !== before.model ? { model: next.model } : {}),
  };
}

/** Why `name` cannot be a new harness or profile, or null. A dot would split the config key. */
export function nameProblem(name: string, taken: readonly string[], noun: "profile" | "harness" = "profile"): string | null {
  return configNameProblem(name, { noun, taken });
}

/** base-copy, then base-copy-2, … : the first name not taken, ignoring case as the name rule does. */
export function copyName(base: string, taken: readonly string[]): string {
  const lower = new Set(taken.map(name => name.toLowerCase()));
  for (let i = 1; ; i++) {
    const name = i === 1 ? `${base}-copy` : `${base}-copy-${i}`;
    if (!lower.has(name.toLowerCase())) return name;
  }
}

/** A text field's draft as the value to write: "" means unset; skills are a comma list; an empty "list" is []. */
export function parseDraft(field: string, text: string): unknown {
  const t = text.trim();
  if (!t && field !== "list") return undefined;
  if (field === "skills" || field === "list")
    return t
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  return t;
}

/**
 * Why a typed profile or checkout policy field can't be saved, by the engine's own rules (shared/configRules.ts): a
 * prompt that is a path, a folder that is not absolute, a list with a repeat (EFT-308). null when it can, or when the
 * field has no such rule. Empty comma items are dropped by parseDraft, not refused.
 */
export function draftProblem(field: string, text: string): string | null {
  const value = parseDraft(field, text);
  if (value === undefined) return null;
  if (field === "list") return listProblem(value as string[]);
  return profileFieldProblem(field, value);
}

/**
 * Max parallel checkouts as typed: null when it can be saved (empty resets it, digits are a count, 0 for no cap), else
 * what is wrong with it. The engine refuses the same values (validCheckoutCap); -1, 1.5 and 1e20 would read as no cap.
 * Each refusal names its own fault: -1 is a whole number, just below 0, so "not a whole number" would mislead.
 */
export function checkoutCapProblem(text: string): string | null {
  const t = text.trim();
  if (!t || (/^\d+$/.test(t) && Number.isSafeInteger(Number(t)))) return null;
  const shown = t.length > 24 ? t.slice(0, 24) + "…" : t;
  const fix = "Enter 1 or more, or 0 for no cap. Not saved.";
  // The plain decimals whose value is the fault; anything else (+3, 1e20, 0x10, 1.0, -0, abc) is not typed as digits.
  const decimal = /^-?(\d+\.?\d*|\.\d+)$/.test(t);
  if (decimal && Number(t) < 0) return `${shown} is below 0. ${fix}`;
  if (decimal && !Number.isInteger(Number(t))) return `${shown} is not a whole number. ${fix}`;
  if (/^\d+$/.test(t)) return `${shown} is too large. ${fix}`;
  return `${shown} has characters other than digits. ${fix}`;
}

/** The built-in flag fragments (`options` in engine/burst.ts); any other key but cmd, prompt, dialogs and kind is the user's own. */
export const BUILTIN_FLAGS = ["model", "effort", "plugin", "skills", "tools"] as const;
const NOT_FLAGS = ["cmd", "prompt", "dialogs", "kind", "models", "default_model"];

/** Which agent CLI a harness runs (`kinds` in engine/burst.ts), its `kind`. */
export const KINDS = ["claude", "codex", "opencode"] as const;
export type Kind = (typeof KINDS)[number];
export const isKind = (v: unknown): v is Kind => (KINDS as readonly unknown[]).includes(v);

/**
 * A new harness of `kind`: the built-in harness of that kind's command, flag templates and dialogs (the first one, as
 * burst.json lists them), only its built-in values, so an override of yours is not copied. Just the kind when none is
 * built in.
 */
export function prefillFor(agents: readonly Agent[], kind: Kind): Record<string, unknown> {
  const a = agents.find((x) => x.fields.kind?.value === kind && x.fields.kind.source === "built-in");
  if (!a) return { kind };
  const fields = Object.fromEntries(Object.entries(a.fields).filter(([, v]) => v!.source === "built-in"));
  return { ...copyOf(fields, a.dialogs.filter((d) => d.source === "built-in")), kind };
}

/** A harness's flags in command-line order: the built-in ones, then its own. */
export function flagKeys(agent: Agent): string[] {
  const own = Object.keys(agent.fields).filter((k) => !NOT_FLAGS.includes(k) && !(BUILTIN_FLAGS as readonly string[]).includes(k));
  return [...BUILTIN_FLAGS, ...own];
}

/**
 * What − writes for a flag: a flag of the user's own set only in this scope goes away (undefined = unset); anything
 * a lower layer still supplies (a built-in flag, or one set in burst.json seen from an effort) is switched off with "".
 * null: already off, nothing to do.
 */
export function flagRemoval(key: string, valued: Valued | undefined, scope: Scope): "" | undefined | null {
  if (!valued || valued.value === "") return null;
  const own = !(BUILTIN_FLAGS as readonly string[]).includes(key);
  return own && valued.source === scope ? undefined : "";
}

/** Why `name` cannot be a new flag on this harness, or null. */
export function flagNameProblem(name: string, agent: Agent): string | null {
  if (!name) return "Name it.";
  if (!/^[A-Za-z0-9_-]+$/.test(name)) return "Letters, digits, - and _ only.";
  if (NOT_FLAGS.includes(name) || flagKeys(agent).includes(name)) return `${name} is taken.`;
  return null;
}

/** A flag's profile field: a template naming {key} takes a value, any other is on or off. */
export const takesValue = (key: string, template: unknown) => typeof template === "string" && template.includes(`{${key}}`);
