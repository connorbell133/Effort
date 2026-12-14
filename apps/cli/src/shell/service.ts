import { existsSync } from "node:fs";
import type { CommandAdapter, ShellInvocation } from "./run.ts";
import { withGateway } from "./gateway.ts";
import { execPrivateEngine, privateEffortArgs, runPrivateEngine } from "./privateEngine.ts";

const installed = () => existsSync(new URL("../../cli-artifact.json", import.meta.url));

export function withService(request: ShellInvocation, next: CommandAdapter): Promise<number | void> {
  return withGateway(request, async invocation => {
    const { command, effort } = invocation;
    if (!["serve", "supervise", "transcript", "touched"].includes(command)) return next(invocation);
    const options = invocation.options();
    if (!options) return;
    if (command === "transcript" || command === "touched") {
      return runPrivateEngine(invocation, [command, ...privateEffortArgs(invocation)]);
    }
    if (command === "supervise") {
      const argv = options.command as string[];
      if (!argv.length) throw Error("usage: rex-effort supervise -- COMMAND [ARG ...]");
      const scope = effort ? ["--effort", effort] : [];
      // Preserve the terminal process and its job-control signals across the private supervisor handoff.
      return execPrivateEngine(["supervise", ...scope, "--", ...argv]);
    }
    if (options.http || options.password !== undefined) {
      if (!installed()) return next(invocation);
      throw Error("Install rex-effort-gateway and set REX_EFFORT_GATEWAY_ENTRY for HTTP and password commands. The desktop bridge owns its login service.");
    }
    // Preserve the public parser and delegate the lifecycle to the installed owner executable.
    const mode = ["uninstall", "install", "connect", "daemon"].find(flag => options[flag]);
    if (mode === "daemon") return execPrivateEngine(["serve", "--daemon"]);
    return runPrivateEngine(invocation, ["serve", ...(mode ? ["--" + mode] : [])]);
  });
}
