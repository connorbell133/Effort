import { spawn } from "node:child_process";
import { once } from "node:events";
import type { CommandAdapter, ShellInvocation } from "./run.ts";

export function withGateway(request: ShellInvocation, invoke: CommandAdapter): Promise<void | number> {
  const entry = process.env.REX_EFFORT_GATEWAY_ENTRY;
  if (!entry || request.command !== "serve") return invoke(request);

  const options = request.options();
  if (!options) return Promise.resolve();
  const { password, http, install, uninstall } = options;
  if (typeof password !== "string" && !http) return invoke(request);

  const args = typeof password === "string" ? ["--password", password] : [];
  if (!args.length && uninstall) args.push("--uninstall");
  else if (!args.length && install) args.push("--install");
  const engine = process.env.REX_EFFORT_GATEWAY_ENGINE_ENTRY;
  if (http && typeof password !== "string" && !uninstall && engine) args.push("--engine", engine);
  return request.withInterruption(async signal => {
    const child = spawn(process.execPath, [entry, ...args], { stdio: "inherit" });
    const stop = () => child.kill(signal.reason?.exitCode === 130 ? "SIGINT" : "SIGTERM");
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    try {
      const [code] = await once(child, "exit");
      return typeof code === "number" ? code : 1;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  });
}
