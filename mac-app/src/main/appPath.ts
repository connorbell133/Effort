import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Where mac-app is: `../bin/rex-effort` beside it is the CLI every handler runs. The desktop app sets it from Electron
// (its bundle lives in out/main, or in the packaged app.asar); run from source by Node, it is two folders up.
let path: string | undefined;
export const setAppPath = (to: string | undefined) => { path = to; };
export const appPath = () => path ?? fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");

/** This Effort's version (mac-app/package.json): what a host tells the ones connecting to it. */
export function appVersion(): string {
  try {
    return String(JSON.parse(readFileSync(join(appPath(), "package.json"), "utf8")).version ?? "unknown");
  } catch {
    return "unknown";
  }
}
