import { join, resolve } from "node:path";

/**
 * The desktop's profile: the userData folder that holds Chromium's Local Storage (settings, theme, drafts, burst
 * recovery, seen markers), the setup journal and the single-instance lock.
 *
 * Chromium keeps Local Storage in a LevelDB that one process can lock. A second desktop on the same folder can't open
 * it and keeps its storage in memory, so whatever it saves is gone when it quits. Two rules keep each profile to one
 * desktop: an unpackaged run (a checkout's `electron-vite dev` or `preview`) never shares the installed app's folder,
 * and a second desktop on a folder that is already open hands over to the first instead of running beside it.
 */
export function desktopUserData(options: { packaged: boolean; override?: string; appData: string; name: string }): string {
  if (options.override) return resolve(options.override);
  return join(options.appData, options.packaged ? options.name : `${options.name}-dev`);
}

/** Says why this desktop is not starting, on stderr: the folder is already open in another desktop. */
export function profileInUse(userData: string, windowless: boolean): string {
  return windowless
    ? `Effort: another desktop already has the profile ${userData} open, so this bridge service is not starting. Set REX_EFFORT_USER_DATA to a folder of its own.`
    : `Effort: another desktop already has the profile ${userData} open. Bringing its window forward instead of starting a second one on the same profile. Set REX_EFFORT_USER_DATA to run a separate desktop.`;
}
