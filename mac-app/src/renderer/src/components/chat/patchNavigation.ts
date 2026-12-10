// Pierre replaces its shadow-DOM rows when patch text changes.
const columnOf = (row: HTMLElement) => row.closest<HTMLElement>("[data-code]");
const columnSide = (column?: HTMLElement | null) => column?.hasAttribute("data-deletions") ? "before"
  : column?.hasAttribute("data-additions") ? "after" : "unified";
const neighbor = (element: Element | null) => element?.hasAttribute("data-line") ? element.textContent : null;

type Side = "before" | "after";

function lineNumber(row: HTMLElement, side: Side, column: ReturnType<typeof columnSide>) {
  // Unified context displays the after number and carries the before number on data-alt-line.
  return Number(side === "before" && column === "unified" ? row.dataset.altLine ?? row.dataset.line : row.dataset.line);
}

export function lineAddress(row: HTMLElement, previous?: { side: Side; text: string }) {
  const column = columnSide(columnOf(row));
  const kind = row.dataset.lineType;
  let side: Side = "after";
  if (column !== "unified") side = column;
  else if (kind === "change-deletion") side = "before";
  else if (kind !== "change-addition" && previous?.text === row.textContent) side = previous.side;
  return { number: lineNumber(row, side, column), side,
    text: row.textContent, hunk: row.dataset.patchHunk,
    previous: neighbor(row.previousElementSibling), next: neighbor(row.nextElementSibling) };
}

export type LineAddress = ReturnType<typeof lineAddress>;
export type ReadingPosition = { path: string; address?: LineAddress; offset: number };

function matchingLine(rows: HTMLElement[], address: LineAddress) {
  if (!rows.length) return;
  const column = columnSide(columnOf(rows[0]!));
  if (column !== "unified" && column !== address.side) return;
  const opposite = address.side === "after" ? "change-deletion" : "change-addition";
  const eligible = rows.filter(row => row.dataset.lineType !== opposite);
  const matches = eligible.filter(row => row.textContent === address.text);
  // Repeated statements are distinguished by surrounding code, then hunk and proximity.
  const context = (row: HTMLElement) =>
    2 * Number(address.previous !== null && neighbor(row.previousElementSibling) === address.previous) +
    2 * Number(address.next !== null && neighbor(row.nextElementSibling) === address.next) +
    Number(row.dataset.patchHunk === address.hunk);
  const distance = (row: HTMLElement) => Math.abs(lineNumber(row, address.side, column) - address.number);
  const nearest = (a: HTMLElement, b: HTMLElement) => distance(a) - distance(b);
  return matches.sort((a, b) => context(b) - context(a) || nearest(a, b))[0]
    ?? eligible.find(row => distance(row) === 0)
    ?? eligible.filter(row => row.dataset.patchHunk === address.hunk).sort(nearest)[0];
}

export function readingPosition(view: HTMLElement): ReadingPosition | null {
  const bounds = view.getBoundingClientRect();
  const x = bounds.left + Math.min(70, bounds.width / 2), y = bounds.top + 34;
  const hit = document.elementFromPoint(x, y);
  const section = hit?.closest<HTMLElement>("[data-patch-path]");
  if (!section || !view.contains(section)) return null;
  const row = hit?.shadowRoot?.elementFromPoint(x, y)?.closest<HTMLElement>("[data-line]");
  return { path: section.dataset.patchPath!, address: row ? lineAddress(row) : undefined,
    offset: (row ?? section).getBoundingClientRect().top - bounds.top };
}

export function restorePosition(view: HTMLElement, pos: ReadingPosition, host?: HTMLElement) {
  const section = view.querySelector<HTMLElement>(`[data-patch-path="${CSS.escape(pos.path)}"]`);
  if (!section || (host && !section.contains(host))) return;
  const shadow = section.querySelector(".diff-render-surface")?.shadowRoot;
  const columns = Array.from(shadow?.querySelectorAll<HTMLElement>("[data-code]") ?? []);
  const column = columns.find(col => columnSide(col) === pos.address?.side) ?? columns[0];
  const line = column && pos.address && matchingLine(Array.from(column.querySelectorAll("[data-line]")), pos.address);
  view.scrollTop += (line || section).getBoundingClientRect().top - view.getBoundingClientRect().top - pos.offset;
}

export function focusedLine(path: EventTarget[]) {
  return path.find((el): el is HTMLElement => el instanceof HTMLElement && el.hasAttribute("data-line"));
}

export function preparePatch(host: HTMLElement, address?: LineAddress) {
  for (const column of host.shadowRoot?.querySelectorAll<HTMLElement>("[data-code]") ?? []) {
    const side = columnSide(column);
    let hunk = 0;
    const rows: HTMLElement[] = [];
    for (const cell of column.querySelectorAll<HTMLElement>("[data-content] > [data-line], [data-content] > [data-separator]")) {
      if (cell.hasAttribute("data-separator")) { hunk++; continue; }
      rows.push(cell);
      cell.dataset.patchHunk = String(hunk);
      const kind = cell.dataset.lineType?.replace("change-", "") ?? "context";
      cell.setAttribute("role", "group");
      cell.setAttribute("aria-label", `${side === "unified" ? "" : side + ", "}${kind} line ${cell.dataset.line}, ${cell.textContent?.trimEnd()}`);
      cell.tabIndex = -1;
    }
    const entry = (address && matchingLine(rows, address)) || rows[0];
    if (entry) entry.tabIndex = 0;
  }
}

// A manual blur leaves the old row connected. Restore only focus lost with a replaced row.
export function patchBlur(event: React.FocusEvent) {
  const row = focusedLine(event.nativeEvent.composedPath());
  if (!row || event.relatedTarget) return;
  const host = (row.getRootNode() as ShadowRoot).host;
  const side = columnSide(columnOf(row));
  queueMicrotask(() => {
    if (row.isConnected || !host?.isConnected || document.activeElement !== document.body || !document.hasFocus()) return;
    const column = Array.from(host.shadowRoot?.querySelectorAll<HTMLElement>("[data-code]") ?? []).find(col => columnSide(col) === side);
    column?.querySelector<HTMLElement>('[data-line][tabindex="0"]')?.focus({ preventScroll: true });
  });
}

export function navigatePatch(event: React.KeyboardEvent) {
  const key = event.key;
  if (!["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(key)) return;
  const row = focusedLine(event.nativeEvent.composedPath());
  if (!row) return;
  const column = columnOf(row);
  if (!column) return;
  const rows = Array.from(column.querySelectorAll<HTMLElement>("[data-line]"));
  const index = rows.indexOf(row), next = key.endsWith("Down") ? 1 : -1;
  let target: HTMLElement | undefined = rows[index + next];
  if (key.startsWith("Page")) {
    const firstRows = rows.filter((el, i) => el.dataset.patchHunk !== rows[i - 1]?.dataset.patchHunk);
    const candidates = next === 1 ? firstRows : firstRows.reverse();
    target = candidates.find(el => (rows.indexOf(el) - index) * next > 0);
  }
  event.preventDefault();
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "nearest" });
  return target;
}
