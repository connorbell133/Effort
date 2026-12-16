// Keyboard use of the sidebar's search (EFT-322): Enter opens the first row it shows, ArrowDown moves into the rows,
// and ArrowDown/ArrowUp move between them, ArrowUp from the first going back to the field. A row that can be a
// result (an effort, the Team lead, the Dashboard, a block) carries `data-sidebar-result`; section headers, which only
// fold, do not.

export const SIDEBAR_RESULT_ATTRIBUTE = "data-sidebar-result";

/** Where a key moves focus from row `index` of `count` (-1: the search field): a row index, "field", or null to leave it. */
export function stepSidebarResult(count: number, index: number, key: string): number | "field" | null {
  if (count === 0) return null;
  if (key === "ArrowDown") return index < 0 ? 0 : Math.min(index + 1, count - 1);
  if (key === "ArrowUp") return index <= 0 ? "field" : index - 1;
  if (key === "Home") return index < 0 ? null : 0;
  if (key === "End") return index < 0 ? null : count - 1;
  return null;
}

/** The result rows shown under `list`, in order (a folded or hidden row has no box). */
export function sidebarResultRows(list: HTMLElement | null): HTMLElement[] {
  if (!list) return [];
  return [...list.querySelectorAll<HTMLElement>(`[${SIDEBAR_RESULT_ATTRIBUTE}]`)].filter(
    (row) => row.getClientRects().length > 0 && !(row as HTMLButtonElement).disabled,
  );
}
