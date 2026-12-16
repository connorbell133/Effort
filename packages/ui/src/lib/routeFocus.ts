// Where focus goes after a route change (EFT-341). Opening a page from a row that the new page replaces (Home's
// project list, a dashboard's block rows) removes the focused element, and the browser then puts focus on <body>: the
// next Tab starts over from the top of the app. When that happens, focus moves to the new page's main region
// instead, so the next Tab goes into the page. When focus is still on something (a sidebar row, the search box), it
// stays where it is.

/**
 * The element a page's focus belongs on: its main region. Not its heading: a page swaps its header when its data
 * arrives (a dashboard's loading state for its Board), and focus on the old heading would be lost again. The region
 * is the same element through those states.
 */
export function pageFocusTarget(root: ParentNode): HTMLElement | null {
  return root.querySelector<HTMLElement>("main[data-slot=sidebar-inset]");
}

/** True when nothing holds focus: the focused element was removed, or focus was never placed. */
export function focusWasLost(doc: Pick<Document, "activeElement" | "body">): boolean {
  const active = doc.activeElement;
  return !active || active === doc.body || !active.isConnected;
}

/** After a route renders: put focus on the new page when the old page took it away. */
export function restorePageFocus(doc: Document): boolean {
  if (!focusWasLost(doc)) return false;
  // A dialog (Settings) places its own focus.
  if (doc.querySelector("[role=dialog][data-open], [role=alertdialog][data-open]")) return false;
  const target = pageFocusTarget(doc);
  if (!target) return false;
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
  return doc.activeElement === target;
}
