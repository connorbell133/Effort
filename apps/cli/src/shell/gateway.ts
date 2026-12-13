import { spawn } from "node:child_process";
import { once } from "node:events";
import type { CommandAdapter, ShellInvocation } from "./run.ts";

export function withGateway(request: ShellInvocation, invoke: CommandAdapter): Promise<void | number> {
  const entry = process.env.REX_EFFORT_GATEWAY_ENTRY;
  if (!entry || request.command !== "serve") return invoke(request);

  const raw = request.raw;
  const password = raw.indexOf("--password");
  const http = raw.includes("--http") && !raw.includes("--install") && !raw.includes("--uninstall");
  if (password < 0 && !http) return invoke(request);

  const args = password >= 0 ? ["--password", raw[password + 1] ?? "show"] : [];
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
