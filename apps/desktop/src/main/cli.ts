import { DIRECT_BURST_ENV, DIRECT_ENGINE_ENV } from "../../../../engine/node/src/shared/engineProtocol.ts";
import { leadFailureMessage } from "@effort/ui/lead-recovery";
import { execFile, spawn } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { appPath, effortRoot } from "./appPath.ts";

const effortEntry = (appPath: string) => join(effortRoot(appPath), "bin/rex-effort");
const nodeEnv = () => ({ ...process.env, ELECTRON_RUN_AS_NODE: "1" });

export function engineEntry() {
  const configured = process.env.REX_EFFORT_ENGINE_ENTRY;
  if (!configured) return join(effortRoot(appPath()), "engine", "node", "bin", "rex-effort-engine");
  if (!isAbsolute(configured)) throw Error("REX_EFFORT_ENGINE_ENTRY requires an absolute engine executable path.");
  return configured;
}

export function engineRelay() {
  return spawn(process.execPath, [engineEntry(), "serve", "--connect"], { env: nodeEnv(), stdio: ["pipe", "pipe", "inherit"] });
}

const run = promisify(execFile);

async function installedRead<T>(entry: "harness-read" | "desktop-read", op: string, params: object): Promise<T> {
  await loginPath();
  const { stdout } = await run(process.execPath, [engineEntry(), entry, op, JSON.stringify(params)], {
    env: nodeEnv(), timeout: 30_000, maxBuffer: 64 << 20,
  });
  return JSON.parse(stdout);
}

/** The supplied engine reads host data when the live owner predates the matching operation. */
export const legacyHarnessRead = <T>(op: "harness.commands" | "harness.models" | "harness.profileModels", params: object) =>
  installedRead<T>("harness-read", op, params);

export const legacyDesktopRead = <T>(op: "project.lead.binding" | "archived.screen", params: object) =>
  installedRead<T>("desktop-read", op, params);

let pathReady: Promise<void> | undefined;
// A GUI app starts with launchd's bare PATH; add the user's login shell PATH so `rex-effort` and `rex` resolve.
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
    if (cmd === "rex-effort") {
      return (await run(process.execPath, [effortEntry(appPath()), ...args], {
        env: { ...nodeEnv(), [DIRECT_BURST_ENV]: "1", [DIRECT_ENGINE_ENV]: "1" }, maxBuffer: 64 << 20,
      })).stdout;
    }
    return (await run(cmd, args, { maxBuffer: 64 << 20 })).stdout;
  } catch (e: any) {
    if (cmd === "rex-effort" && (args[0] === "project-lead" || (args[0] === "-e" && args[2] === "project-lead")))
      throw new Error(leadFailureMessage(String(e.stderr || "")));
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
