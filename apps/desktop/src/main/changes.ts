import { everything, type Change, type EffortSummary } from "@effort/ui/bridge";

/** The effort a Rex session belongs to: the portfolio's entry for its label, else the label itself (a plain session). */
export function effortOf(label: string, portfolio: EffortSummary[] | undefined): string {
  return portfolio?.find((e) => e.session === label)?.name ?? label;
}

/**
 * The changes of one debounce window, as few as tell every screen what to reload: {} (refetch everything) swallows the
 * rest while retaining explicit setup invalidation (which must bypass freshness checks); one effort's single block stays {effort, block}; an effort with several blocks becomes {effort} plus {block} for
 * each, so its board reloads once and each block's own views once. A {block} alone (a transcript write) names no effort,
 * so no board reloads for it.
 */
export function coalesce(changes: Change[]): Change[] {
  const out: Change[] = changes.some(c => c.dictation) ? [{ dictation: true }] : [];
  // Views of settings and project setup read again only on a config save, not on {} (a Rex event), so it is kept.
  if (changes.some(c => c.config)) out.push({ config: true });
  if (changes.some(everything)) return [...out, changes.some(c => c.setup) ? { setup: true } : {}];
  const efforts = new Map<string, Set<string | undefined>>();
  const blocks = new Set<string>();
  for (const c of changes) {
    if (c.effort) {
      if (!efforts.has(c.effort)) efforts.set(c.effort, new Set());
      efforts.get(c.effort)!.add(c.block);
    } else if (c.block) blocks.add(c.block);
  }
  if (changes.some((c) => c.portfolio)) out.push({ portfolio: true });
  for (const [effort, ids] of efforts) {
    const [only] = ids;
    if (ids.size === 1 && only) {
      out.push({ effort, block: only });
      blocks.delete(only);
    } else {
      out.push({ effort });
      for (const id of ids) if (id) blocks.add(id);
    }
  }
  for (const block of blocks) out.push({ block });
  return out;
}
