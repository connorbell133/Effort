import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SetupAction } from "@effort/ui/setup";

import { quote } from "./setupActionDefinitions.ts";
export { setupAction } from "./setupActionDefinitions.ts";

export function setupTerminalScript(action: SetupAction): string {
  return `#!/bin/sh\n# This file contains setup commands only, never credentials.\nrm -f -- "$0"\nrmdir -- "$(dirname -- "$0")" 2>/dev/null || true\nprintf '%s\\n' ${quote(action.label)} '' ${quote(action.command)} '' 'Press Enter to run these commands, or Ctrl-C to cancel.'\nIFS= read -r reply || exit\n[ -z "$reply" ] || exit\n(\nset -e\n${action.command}\n)\nresult=$?\nprintf '\\n%s\\n' "Finished with exit code $result. Return to Effort and choose Check again." 'Press Enter to close.'\nIFS= read -r reply\n`;
}
/** Only fixed setup IDs reach this adapter; native Terminal is independent of Rex and any effort. */
export async function openSetupTerminal(action: SetupAction, openPath: (path: string) => Promise<string>) {
  const dir = await mkdtemp(join(tmpdir(),"effort-setup-"));
  const file = join(dir,"Effort setup.command");
  try {
    await writeFile(file,setupTerminalScript(action),{mode:0o700});
    if (await openPath(file)) throw Error();
  } catch {
    await rm(dir,{recursive:true,force:true});
    throw Error("Could not open Terminal. Copy the setup command and run it in your terminal.");
  }
}
