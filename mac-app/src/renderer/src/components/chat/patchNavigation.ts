// Pierre renders code rows in a shadow root. Keep navigation tied to file-side line numbers across patches.
export type ReadingPosition = { path: string; line?: string; side?: string; offset: number };

export function readingPosition(view: HTMLElement): ReadingPosition | null {
  const bounds = view.getBoundingClientRect();
  const x = bounds.left + Math.min(70, bounds.width / 2), y = bounds.top + 34;
  const hit = document.elementFromPoint(x, y);
  const section = hit?.closest<HTMLElement>("[data-patch-path]");
  if (!section || !view.contains(section)) return null;
  const row = hit?.shadowRoot?.elementFromPoint(x, y)?.closest<HTMLElement>("[data-line]");
  return { path: section.dataset.patchPath!, line: row?.dataset.line, side: row?.dataset.lineType,
    offset: (row ?? section).getBoundingClientRect().top - bounds.top };
}

export function restorePosition(view: HTMLElement, pos: ReadingPosition, host?: HTMLElement) {
  const section = view.querySelector<HTMLElement>(`[data-patch-path="${CSS.escape(pos.path)}"]`);
  if (!section || (host && !section.contains(host))) return;
  const shadow = section.querySelector(".diff-render-surface")?.shadowRoot;
  const line = pos.line && shadow?.querySelector<HTMLElement>(`[data-line="${pos.line}"][data-line-type="${pos.side}"]`);
  view.scrollTop += (line || section).getBoundingClientRect().top - view.getBoundingClientRect().top - pos.offset;
}

type LineAddress = { line?: string; lineType?: string };
export function focusedLine(path: EventTarget[]) {
  return path.find((el): el is HTMLElement => el instanceof HTMLElement && el.hasAttribute("data-line"));
}

export function preparePatch(host: HTMLElement, address?: LineAddress) {
  const rows = host.shadowRoot?.querySelectorAll<HTMLElement>("[data-line]");
  if (!rows?.length) return;
  const entry = address && Array.from(rows).find(row => row.dataset.line === address.line && row.dataset.lineType === address.lineType);
  for (const row of rows) {
    const kind = row.dataset.lineType?.replace("change-", "") ?? "context";
    row.setAttribute("role", "group");
    row.tabIndex = row === (entry || rows[0]) ? 0 : -1;
    row.setAttribute("aria-label", `${kind} line ${row.dataset.line}, ${row.textContent?.trimEnd()}`);
  }
}

export function navigatePatch(event: React.KeyboardEvent, patch: string) {
  const key = event.key;
  if (!["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(key)) return;
  const row = focusedLine(event.nativeEvent.composedPath());
  if (!row) return;
  const column = row.closest("[data-code]");
  if (!column) return;
  const rows = Array.from(column.querySelectorAll<HTMLElement>("[data-line]"));
  const index = rows.indexOf(row), next = key.endsWith("Down") ? 1 : -1;
  let target: HTMLElement | undefined = rows[index + next];
  if (key.startsWith("Page")) {
    const starts = Array.from(patch.matchAll(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/gm));
    const firstRows = starts.map(([, old, added]) => rows.find(el =>
      el.dataset.line === (column.hasAttribute("data-deletions") || el.dataset.lineType === "change-deletion" ? old : added)));
    const candidates = next === 1 ? firstRows : firstRows.reverse();
    target = candidates.find(el => el && (rows.indexOf(el) - index) * next > 0);
  }
  event.preventDefault();
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "nearest" });
  return target;
}
