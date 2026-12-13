// Where a link may go: the app's own page stays in the window; http(s) and mailto open in the system browser;
// everything else goes nowhere.

/** The same page the window loaded: the dev server's origin, or the same file:// path (hash routes differ only after #). */
export function isAppUrl(url: string, appUrl: string): boolean {
  try {
    const u = new URL(url);
    const a = new URL(appUrl);
    return a.protocol === "file:" ? u.protocol === "file:" && u.pathname === a.pathname : u.origin === a.origin;
  } catch {
    return false;
  }
}

export function isExternalUrl(url: string): boolean {
  try {
    return ["http:", "https:", "mailto:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}
