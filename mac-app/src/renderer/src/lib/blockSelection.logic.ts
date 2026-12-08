// Ported from t3code apps/web/src/threadSelectionStore.ts: the toggle and range rules as pure functions over block
// ids. A selection belongs to one effort (its blocks are closed with that effort's commands): picking a row of
// another effort starts over there.

export interface Selection {
  effort: string | null;
  ids: ReadonlySet<string>;
  anchor: string | null;
}

export const EMPTY: Selection = { effort: null, ids: new Set(), anchor: null };

const within = (s: Selection, effort: string): Selection => (s.effort === effort ? s : { ...EMPTY, effort });

/** Cmd-click: the open block looks selected, so a new selection starts from it. */
export function toggle(s: Selection, effort: string, id: string, openId: string | null = null): Selection {
  const cur = within(s, effort);
  const ids = new Set(cur.ids);
  if (ids.size === 0 && openId !== null && openId !== id) ids.add(openId).add(id);
  else if (ids.has(id)) ids.delete(id);
  else ids.add(id);
  return { effort, ids, anchor: ids.has(id) ? id : cur.anchor };
}

/** Shift-click: everything from the anchor (else the open block) to `id`, in the rows' order. */
export function rangeTo(s: Selection, effort: string, id: string, ordered: readonly string[], openId: string | null = null): Selection {
  const cur = within(s, effort);
  const anchor = cur.ids.size === 0 ? openId : cur.anchor;
  const ids = new Set(cur.ids);
  const [a, b] = [anchor === null ? -1 : ordered.indexOf(anchor), ordered.indexOf(id)];
  if (a === -1 || b === -1) return { effort, ids: ids.add(id), anchor: id };
  for (const k of ordered.slice(Math.min(a, b), Math.max(a, b) + 1)) ids.add(k);
  return { effort, ids, anchor };
}

/** Blocks that are gone (closed) leave the selection. */
export function keepOnly(s: Selection, live: ReadonlySet<string>): Selection {
  if ([...s.ids].every((id) => live.has(id))) return s;
  const ids = new Set([...s.ids].filter((id) => live.has(id)));
  return { ...s, ids, anchor: s.anchor && ids.has(s.anchor) ? s.anchor : null };
}
