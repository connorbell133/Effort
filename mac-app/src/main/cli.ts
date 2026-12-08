import { execFile, spawn } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const effortEntry = (appPath: string) => join(appPath, "../bin/rex-effort");
const nodeEnv = () => ({ ...process.env, ELECTRON_RUN_AS_NODE: "1" });

export function effortProcess(appPath: string, args: string[]) {
  return spawn(process.execPath, [effortEntry(appPath), ...args], { env: nodeEnv(), stdio: ["pipe", "pipe", "inherit"] });
}

const run = promisify(execFile);

let pathReady: Promise<void> | undefined;
// A GUI app starts with launchd's bare PATH; add the user's login shell PATH so `rex-effort` and `rex` resolve.
// The inherited entries stay first, so a PATH set by whoever launched us (a terminal, a test) still wins.
export function loginPath() {
  return pathReady ??= run(process.env.SHELL || "/bin/zsh", ["-ilc", 'printf "\\n__PATH__%s" "$PATH"'], { timeout: 10_000 })
    .then(({ stdout }) => stdout.split("__PATH__").pop()?.trim() ?? "")
    .catch(() => `${process.env.HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin`)
    .then((login) => {
      const dirs = `${process.env.PATH ?? ""}:${login}`.split(":").filter(Boolean);
      process.env.PATH = [...new Set(dirs)].join(":");
    });
}

export async function cli(cmd: string, ...args: string[]): Promise<string> {
  await loginPath();
  try {
    if (cmd === "rex-effort") {
      const { app } = await import("electron");
      return (await run(process.execPath, [effortEntry(app.getAppPath()), ...args], {
        env: nodeEnv(), maxBuffer: 64 << 20,
      })).stdout;
    }
    return (await run(cmd, args, { maxBuffer: 64 << 20 })).stdout;
  } catch (e: any) {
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
