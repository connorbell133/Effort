import { execPrivateEngine, privateEffortArgs, runPrivateEngine } from "./privateEngine.ts";
import type { CommandAdapter, ShellInvocation } from "./run.ts";

function localAdministration(invocation: ShellInvocation, command: string) {
  invocation.options();
  return runPrivateEngine(invocation, [command, ...privateEffortArgs(invocation)]);
}

export const localNote = (invocation: ShellInvocation) => localAdministration(invocation, "note");
export const localProjectConfig = (invocation: ShellInvocation) => localAdministration(invocation, "project-config");

export async function withSetup(invocation: ShellInvocation, next: CommandAdapter): Promise<number | void> {
  switch (invocation.command) {
    case "config": return localAdministration(invocation, "config");
    case "new": return localAdministration(invocation, "new");
    case "open": return localAdministration(invocation, "open");
    case "recorder-add": return localAdministration(invocation, "recorder-add");
    case "scorecard": return localAdministration(invocation, "scorecard");
    case "tui": {
      invocation.options();
      // The Board owns the foreground PTY, including signal and clipboard handling.
      return execPrivateEngine(["tui", ...privateEffortArgs(invocation)]);
    }
    default:
      return next(invocation);
  }
}

export function localSetup(invocation: ShellInvocation): Promise<number> {
  switch (invocation.command) {
    case "init": return localAdministration(invocation, "init");
    case "profiles": return localAdministration(invocation, "profiles");
    case "project-lead": return localAdministration(invocation, "project-lead");
    case "prompt": return localAdministration(invocation, "prompt");
    case "settings": return localAdministration(invocation, "settings");
    default: throw Error("Unsupported local effort setup command: " + invocation.command);
  }
}
