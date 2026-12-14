import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import type { CommandAdapter, ShellInvocation } from "./run.ts";
import { engineExecutable } from "./engineExecutable.ts";
import { withGateway } from "./gateway.ts";

const installed = () => existsSync(new URL("../../cli-artifact.json", import.meta.url));

function runPrivateEngine(invocation: ShellInvocation, args: string[]): Promise<number> {
  return invocation.withInterruption(async signal => {
    const child = spawn(engineExecutable(), args, { stdio: "inherit", shell: false });
    const stop = () => child.kill(signal.reason?.exitCode === 130 ? "SIGINT" : "SIGTERM");
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    try {
      const [code, endedBy] = await once(child, "close");
      if (typeof code === "number") return code;
      return endedBy === "SIGINT" ? 130 : endedBy === "SIGTERM" ? 143 : 1;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  });
}

export function withService(request: ShellInvocation, next: CommandAdapter): Promise<number | void> {
  return withGateway(request, async invocation => {
    const { command, effort } = invocation;
    if (!["serve", "supervise", "transcript", "touched"].includes(command) || !installed()) return next(invocation);
    const options = invocation.options();
    if (!options) return;
    if (command === "transcript" || command === "touched") {
      // The private hooks accept ambient caller context only. Keep explicit scope on the compatibility path.
      if (effort) return next(invocation);
      return runPrivateEngine(invocation, [command, ...invocation.raw]);
    }
    if (command === "supervise") {
      const argv = options.command as string[];
      if (!argv.length) throw Error("usage: rex-effort supervise -- COMMAND [ARG ...]");
      const scope = effort ? ["--effort", effort] : [];
      // Preserve the terminal process and its job-control signals across the private supervisor handoff.
      if (!process.execve) throw Error("The installed supervisor requires Node.js 24 on macOS or Linux.");
      return process.execve("/usr/bin/env", ["env", engineExecutable(), "supervise", ...scope, "--", ...argv], process.env);
    }
    if (options.http || options.password !== undefined) {
      throw Error("Install rex-effort-gateway and set REX_EFFORT_GATEWAY_ENTRY for HTTP and password commands. The desktop bridge owns its login service.");
    }
    // Preserve the public parser and delegate the lifecycle to the installed owner executable.
    const mode = ["uninstall", "install", "connect", "daemon"].find(flag => options[flag]);
    return runPrivateEngine(invocation, ["serve", ...(mode ? ["--" + mode] : [])]);
  });
}
