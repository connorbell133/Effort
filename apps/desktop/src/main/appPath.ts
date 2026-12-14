import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Electron supplies its app directory. A checkout uses the desktop package directory.
let path: string | undefined;
export const setAppPath = (to: string | undefined) => { path = to; };
export const appPath = () => path ?? fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");

/** The checkout or installation root that owns the CLI entry and bundled skills. */
export function effortRoot(directory = appPath()) {
  const adjacent = dirname(directory);
  return existsSync(join(adjacent, "bin/rex-effort")) ? adjacent : dirname(adjacent);
}

/** The stable Node entry lives beside a packaged app or at the checkout root. */
export function bundledEngineEntry(directory = appPath()) {
  const adjacent = dirname(directory);
  return [adjacent, dirname(adjacent)].map(root => join(root, "bin/rex-effort-engine")).find(entry => existsSync(entry));
}

/** The app's version advertised to other hosts. */
export function appVersion(): string {
  try {
    return String(JSON.parse(readFileSync(join(appPath(), "package.json"), "utf8")).version ?? "unknown");
  } catch {
    return "unknown";
  }
}
