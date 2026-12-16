// The page behind an open modal (a dialog, a sheet) is inert: no focus, no clicks, nothing for a screen reader
// (EFT-349). Base UI traps Tab between guards around the popup and hides the rest with aria-hidden, but the rest stays
// focusable: focus that leaves the document (to the browser's own controls) and comes back, or a second Tab before the
// guard's queued focus lands, reaches the page behind. Popups render in portals beside #root, so making #root inert
// leaves every open popup (and the menus and toasts they open) usable.

let holds = 0;

/** Make the app's root inert until the returned release is called. Holds nest: the last release restores it. */
export function holdAppInert(doc: Document = document): () => void {
  const root = doc.getElementById("root");
  if (!root) return () => {};
  if (holds++ === 0) root.inert = true;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--holds === 0) root.inert = false;
  };
}
