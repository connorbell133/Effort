// The composer's model picker, without React: the line a pick sends, what the chip shows, search, and the optimistic
// value a pick shows until the transcript records it.
import type { BlockModels, HarnessKind, HarnessModel } from "../../../../../../engine/node/src/shared/effort";
import { favoriteKey } from "../../../../../../engine/node/src/shared/favorites.ts";

export type Pick = { model: string } | { effort: string } | { fast: boolean };
type Current = BlockModels["current"];

/** A plain token: what a model id may be on the line (`claude-opus-4`, `gpt-test-small`, `opus[1m]`). */
const TOKEN = /^[\w.:[\]-]+$/;

/**
 * The one command line a pick sends to the block: `/model <id>`, `/effort <level>` (Codex: `/model <id> --reasoning=<level>`),
 * `/fast on|off`. Only what the
 * list offers: a model it lists (and a plain token), a level it lists, fast where the harness has it.
 */
export function pickCommand(m: BlockModels, pick: Pick): string {
  if ("model" in pick) {
    if (!TOKEN.test(pick.model) || !m.models.some((x) => x.id === pick.model)) throw new Error(`not a listed model: ${pick.model}`);
    return `/model ${pick.model}`;
  }
  if ("effort" in pick) {
    if (!m.efforts.includes(pick.effort) || !TOKEN.test(pick.effort)) throw new Error(`not a listed effort: ${pick.effort}`);
    const line = m.effortLine ?? "/effort {effort}";
    if (!line.includes("{model}")) return line.replace("{effort}", pick.effort);
    // a harness that sets effort with the model (Codex's /model line): the one it runs now
    const model = currentModel(m.models, m.current.model);
    if (!model || !TOKEN.test(model.id)) throw new Error("the model it runs is not known: pick a model first");
    return line.replace("{model}", model.id).replace("{effort}", pick.effort);
  }
  if (!m.fast) throw new Error(`${m.harness} has no fast mode`);
  return `/fast ${pick.fast ? "on" : "off"}`;
}

/** "model" or "effort" when the composer holds that command alone (the picker opens instead of sending it). */
export function bareCommand(text: string): "model" | "effort" | null {
  return (/^\/(model|effort)\s*$/.exec(text)?.[1] as "model" | "effort" | undefined) ?? null;
}

/** The listed model the block runs: by label (what transcripts name) or id; an alias before Default. */
export function currentModel(models: readonly HarnessModel[], model: string | null): HarnessModel | null {
  if (model === null) return null;
  const hits = models.filter((m) => m.label === model || m.id === model);
  return hits.find((m) => m.id !== "default") ?? hits[0] ?? null;
}

export function searchModels(models: readonly HarnessModel[], query: string): HarnessModel[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...models];
  return models.filter((m) => `${m.label} ${m.id} ${m.description}`.toLowerCase().includes(q));
}

/** A harness's models in the list: agent null for the block's own harness (a pick is a /model line). */
export interface ModelGroup {
  agent: string | null;
  kind: HarnessKind;
  models: readonly HarnessModel[];
}
export type ModelRow = HarnessModel & { key: string; agent: string | null; kind: HarnessKind };

export function pickerRows(groups: readonly ModelGroup[], query: string): ModelRow[] {
  return groups.flatMap(({ agent, kind, models }) =>
    searchModels(models, query).map(m => ({ ...m, key: `${agent ?? ""}/${m.id}`, agent, kind })),
  );
}

/**
 * The list's two parts: the favourites (every harness's, in list order) and the current model, then the rest, which
 * the list folds. A search, or no favourite among the rows, lists everything with nothing folded.
 */
export function favoriteSections(rows: readonly ModelRow[], favorites: readonly string[], currentKey: string | null, query: string) {
  const favs = new Set(favorites);
  const isFav = (r: ModelRow) => favs.has(favoriteKey(r.kind, r.id));
  if (query.trim() || !rows.some(isFav)) return { main: [...rows], rest: [] as ModelRow[] };
  const main = rows.filter((r) => isFav(r) || r.key === currentKey);
  return { main, rest: rows.filter((r) => !main.includes(r)) };
}

export const effortLabel = (level: string) => (level === "xhigh" ? "Extra high" : level.charAt(0).toUpperCase() + level.slice(1));

/** What the chip says: "Opus 4.1 · High", "Model" while nothing is known. */
export function triggerText(models: readonly HarnessModel[], c: Current): { model: string; effort: string | null } {
  return { model: currentModel(models, c.model)?.label ?? c.model ?? "Model", effort: c.effort === null ? null : effortLabel(c.effort) };
}

/** A pick not yet in the transcript: its value, and what the block reported when it was made. */
export type Pending = { [K in keyof Current]?: { value: Current[K]; base: Current[K] } };

/**
 * What the picker shows: each pending pick until the block's report moves off what it was at the pick (the transcript
 * recorded it, or something else changed it); then the report.
 */
export function shown(current: Current, pending: Pending): Current {
  const out = { ...current };
  for (const k of ["model", "effort", "fast"] as const) {
    const p = pending[k];
    if (p && current[k] === p.base) (out as Record<string, unknown>)[k] = p.value;
  }
  return out;
}

/** ⌘1…⌘9 (Ctrl elsewhere): the 0-based row it jumps to, else null. */
export function jumpIndex(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }, mac: boolean): number | null {
  if ((mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return null;
  return /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : null;
}
