/**
 * The text an error toast shows for a caught value: the error's message alone. `String(error)` would start it with
 * "Error: ", which is noise on a toast already styled as an error. Electron also wraps a main-process failure as
 * "Error invoking remote method 'name': Error: message" across IPC, so that wrapper is dropped too.
 */
export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : String(error);
  return text.replace(/^(?:Error invoking remote method '[^']*': )?(?:[A-Za-z]*Error: )?/, "") || String(error);
}
