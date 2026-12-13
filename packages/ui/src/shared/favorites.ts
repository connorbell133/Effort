// Model favourites: a global setting (burst.json `model_favorites`), so the Mac and the phone show the same ones. Each is
// "kind/model id", a harness kind and one of the ids its picker lists.
import type { SettingRow } from "./effort.ts";

const KIND = /^[a-z][a-z0-9-]{0,31}$/;
const MODEL = /^[\w][\w.:/[\]-]{0,199}$/; // as switchArgs takes a model id
const MAX = 200;

export const favoriteKey = (kind: string, model: string) => `${kind}/${model}`;

/** The favourites the settings rows hold: the well-formed entries only. */
export function favoritesFrom(rows: readonly SettingRow[]): string[] {
  const v = rows.find((r) => r.key === "burst.model_favorites")?.value;
  return Array.isArray(v) ? v.filter((f): f is string => typeof f === "string" && valid(f)).slice(0, MAX) : [];
}

const valid = (f: string) => {
  const i = f.indexOf("/");
  return i > 0 && KIND.test(f.slice(0, i)) && MODEL.test(f.slice(i + 1));
};

/** The list with kind/model added (on) or removed; throws on anything but a plain kind, a model id and a boolean. */
export function toggleFavorite(list: readonly string[], kind: unknown, model: unknown, on: unknown): string[] {
  if (typeof kind !== "string" || !KIND.test(kind)) throw new Error("favorite: a harness kind");
  if (typeof model !== "string" || !MODEL.test(model)) throw new Error("favorite: a model id");
  if (typeof on !== "boolean") throw new Error("favorite: on or off");
  const key = favoriteKey(kind, model);
  const rest = list.filter((f) => f !== key);
  if (on && rest.length >= MAX) throw new Error(`favorite: ${MAX} at most`);
  return on ? [...rest, key] : rest;
}
