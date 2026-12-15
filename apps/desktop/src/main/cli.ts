import { EngineError, type EngineParams } from "@effort/client-ts";
import { engineInvocation, startEngineRelay, type EngineLauncherOptions } from "@effort/client-ts/node/launcher";
import type { EngineResult } from "./engineContracts.ts";
import { execFile } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { bundledEngineEntry } from "./appPath.ts";

function engineOptions(): EngineLauncherOptions {
  const executable = process.env.REX_EFFORT_ENGINE_EXECUTABLE;
  if (executable) return { executable };
  const configured = process.env.REX_EFFORT_ENGINE_ENTRY;
  if (configured && !isAbsolute(configured)) throw Error("REX_EFFORT_ENGINE_ENTRY requires an absolute Node entry path.");
  const entry = configured || bundledEngineEntry();
  return entry ? { bundledNode: { entry } } : {};
}

export function installedEngineInvocation(args: string[]) {
  return engineInvocation(args, engineOptions());
}

export function engineRelay() {
  return startEngineRelay({ ...engineOptions(), stderr: "pipe" });
}

const run = promisify(execFile);

async function runInstalledEngine<T>(entry: "harness-read" | "desktop-read" | "desktop-hosts" | "desktop-workflow" | "desktop-config", args: string[], timeout = 30_000): Promise<T> {
  await loginPath();
  const launch = installedEngineInvocation([entry, ...args]);
  const { stdout } = await run(launch.file, launch.args, { env: launch.env, timeout, maxBuffer: 64 << 20 });
  return JSON.parse(stdout);
}

/** The supplied engine reads host data when the live owner predates the matching operation. */
export const legacyHarnessRead = <T>(op: "harness.commands" | "harness.models" | "harness.profileModels", params: object) =>
  runInstalledEngine<T>("harness-read", [op, JSON.stringify(params)]);

type DesktopRead = "project.lead.binding" | "archived.screen" | "setup.skills" | "portfolio" | "board" | "archived"
  | "handoff" | "diagnosis" | "settings" | "settings.global" | "profiles" | "project.config" | "notes" | "prompt.read";

export const legacyDesktopRead = <T>(op: DesktopRead, params: object) =>
  runInstalledEngine<T>("desktop-read", [op, JSON.stringify(params)]);

export const writeDesktopHosts = (hosts: Record<string, string>) => runInstalledEngine<{ ok: true }>("desktop-hosts", [JSON.stringify(hosts)]);

type InstalledWorkflow = "checkout.action" | "switch.check" | "switch.harness" | "project.inspect" | "project.provider" | "project.git"
  | "call" | "effort.create" | "effort.init" | "project.lead.open" | "provisioning.resume" | "burst.check" | "burst.create" | "operation.lookup";
const installedMutations = new Set<InstalledWorkflow>(["checkout.action", "switch.harness", "project.git",
  "effort.create", "effort.init", "project.lead.open", "burst.create"]);

export async function legacyWorkflow<K extends InstalledWorkflow>(op: K, params: EngineParams<K>, timeoutMs?: number): Promise<EngineResult<K>> {
  type Reply = { ok: true; result: EngineResult<K> } | { ok: false; code: "invalid_request" | "unsupported_operation" | "operation_failed"; message: string };
  let reply: Reply;
  try {
    reply = await runInstalledEngine<Reply>("desktop-workflow", [op, JSON.stringify(params)], timeoutMs);
    if (!reply || typeof reply.ok !== "boolean" || (reply.ok ? !("result" in reply)
      : typeof reply.message !== "string" || !["invalid_request", "unsupported_operation", "operation_failed"].includes(reply.code))) {
      throw Error("Invalid installed engine workflow response.");
    }
  } catch (cause) {
    if (!installedMutations.has(op)) throw cause;
    throw new EngineError("disconnected_after_dispatch", "The installed engine did not confirm the operation. Check its result before retrying.", { cause });
  }
  if (!reply.ok) throw new EngineError(reply.code, reply.message, { afterDispatch: reply.code === "operation_failed" });
  return reply.result;
}

type DesktopConfig = "settings.set" | "settings.patch" | "settings.unset" | "project.config.update" | "notes.append" | "prompt.write";

export async function legacyDesktopConfig<K extends DesktopConfig, T>(op: K, params: EngineParams<K>): Promise<T> {
  type Reply = { ok: true; result: T } | { ok: false; code: "invalid_request" | "operation_failed"; message: string };
  let reply: Reply;
  try {
    reply = await runInstalledEngine<Reply>("desktop-config", [op, JSON.stringify(params)]);
    if (!reply || typeof reply.ok !== "boolean" || (reply.ok ? !("result" in reply)
      : typeof reply.message !== "string" || !["invalid_request", "operation_failed"].includes(reply.code))) {
      throw Error("Invalid engine settings response.");
    }
  } catch (cause) {
    throw new EngineError("disconnected_after_dispatch", "The engine could not confirm the settings change.", { cause });
  }
  if (!reply.ok) throw new EngineError(reply.code, reply.message, { afterDispatch: reply.code === "operation_failed" });
  return reply.result;
}

let pathReady: Promise<void> | undefined;
// A GUI app starts with launchd's bare PATH; add the user's login shell PATH so native Rex and harness commands resolve.
// The inherited entries stay first, so a PATH set by whoever launched us (a terminal, a test) still wins.
export function loginPath() {
  const home = process.env.HOME || homedir();
  return pathReady ??= run(process.env.SHELL || "/bin/zsh", ["-ilc", 'printf "\\000__PATH__%s\\000" "$PATH"'], { timeout: 10_000 })
    .then(({ stdout }) => stdout.match(/\0__PATH__([^\0]*)\0/)?.[1]?.split(":") ?? [])
    .catch(() => [join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"])
    .then((login) => {
      const dirs = [...(process.env.PATH ?? "").split(":"), ...login];
      if (process.platform === "darwin")
        dirs.push(join(home, "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS"));
      process.env.PATH = [...new Set(dirs.filter(d => isAbsolute(d) && !d.includes(":")))].join(":") || "/usr/bin:/bin";
    });
}

export async function cli(cmd: string, ...args: string[]): Promise<string> {
  await loginPath();
  try {
    return (await run(cmd, args, { maxBuffer: 64 << 20 })).stdout;
  } catch (e: any) {
    if (cmd === "rex" && e.code === "ENOENT")
      throw new Error("Effort could not start the Rex CLI. Install and open Rex, or add its directory to your login shell's PATH, then restart Effort.");
    throw new Error(`${cmd} ${args.join(" ")}: ${(e.stderr || e.message || "").trim()}`);
  }
}

/** The first line `path --version` prints, or null when it fails or does not answer within ms: a harness command can be
 * on PATH and still never start (a quarantined binary, a stale shim). */
export function versionOf(path: string, ms = 5000): Promise<string | null> {
  return new Promise((done) => {
    const child = execFile(path, ["--version"], (err, out) => done(err ? null : (out.trim().split("\n")[0] ?? "")));
    setTimeout(() => {
      child.kill("SIGKILL");
      done(null);
    }, ms).unref();
  });
}

export async function which(commands: string[]) {
  await loginPath();
  const dirs = (process.env.PATH ?? "").split(":").filter(Boolean);
  const find = async (cmd: string) => {
    for (const p of cmd.includes("/") ? [cmd] : dirs.map((d) => join(d, cmd)))
      if (await access(p, constants.X_OK).then(() => true, () => false)) return p;
    return null;
  };
  const found = async (cmd: string) => {
    const path = await find(cmd);
    return { path, version: path && (await versionOf(path)) };
  };
  return Object.fromEntries(await Promise.all(commands.map(async (c) => [c, await found(c)] as const)));
}

/** Rex also lists connections that have not identified their client type. */
export function connectedAppIds(clients: { client_id: string; info?: { kind?: string }; connection_state: string }[]) {
  return clients.filter((c) => c.info?.kind === "app" && c.connection_state === "connected").map((c) => c.client_id);
}
