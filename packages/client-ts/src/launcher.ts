import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";

export type EngineLauncherOptions = {
  executable?: string;
  bundledNode?: { entry: string; runtime?: string; electron?: boolean };
  env?: NodeJS.ProcessEnv;
};

export type EngineRelayOptions = EngineLauncherOptions & {
  mode?: "start-if-needed" | "connect-only";
  /** "pipe" lets the caller read why the relay failed, such as exit 75 for an engine lock held without a socket. */
  stderr?: "inherit" | "pipe";
};

export type EngineReadinessOptions = EngineRelayOptions & {
  timeoutMs?: number;
  signal?: AbortSignal;
};

/** Prepare a literal argv for a caller that owns the process and its stdio. */
export function engineInvocation(args: readonly string[], {
  executable, bundledNode, env = process.env,
}: EngineLauncherOptions = {}) {
  if (executable !== undefined || !bundledNode) {
    const file = executable ?? "rex-effort-engine";
    if (!file || file.includes("/") && !isAbsolute(file))
      throw Error("Use an absolute Effort engine executable path or a command name on PATH.");
    return { file, args: [...args], env };
  }
  if (!isAbsolute(bundledNode.entry)) throw Error("The bundled Node engine entry must be an absolute path.");
  const file = bundledNode.runtime ?? process.execPath;
  const electron = bundledNode.electron ?? (file === process.execPath && !!process.versions.electron);
  return { file, args: [bundledNode.entry, ...args], env: electron ? { ...env, ELECTRON_RUN_AS_NODE: "1" } : env };
}

/** Run the engine's stdio relay. The relay, rather than its caller, arbitrates owner startup. */
export function startEngineRelay({ mode = "start-if-needed", stderr = "inherit", ...options }: EngineRelayOptions = {}) {
  const { file, args, env } = engineInvocation(["serve", mode === "connect-only" ? "--connect-only" : "--connect"], options);
  return stderr === "pipe"
    ? spawn(file, args, { env, shell: false, stdio: ["pipe", "pipe", "pipe"] })
    : spawn(file, args, { env, shell: false, stdio: ["pipe", "pipe", "inherit"] });
}

/** Probe local startup using a disposable relay before attaching a separate client. */
export async function ensureEngineReady({ timeoutMs = 10_000, signal, ...options }: EngineReadinessOptions = {}): Promise<void> {
  signal?.throwIfAborted();
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)
    throw new RangeError("The Effort engine startup timeout must be a positive integer within the Node timer range.");

  const relay = startEngineRelay(options);
  const lines = createInterface({ input: relay.stdout, crlfDelay: Infinity });
  const closed = new Promise<void>(resolve => relay.once("close", () => resolve()));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(Error(`The Effort engine did not become ready within ${timeoutMs} ms.`)), timeoutMs);
      abort = () => reject(signal?.reason);
      signal?.addEventListener("abort", abort, { once: true });
      relay.on("error", reject);
      relay.once("close", (code, endedBy) => {
        reject(Error(`The Effort engine relay exited before readiness (${endedBy ?? `exit ${code}`}).`));
      });
      lines.on("error", reject);
      lines.on("line", line => {
        let greeting: { engine?: unknown; link?: unknown } | null;
        try { greeting = JSON.parse(line); } catch { return; }
        if (greeting?.engine === "typescript" && (greeting.link === "up" || greeting.link === "down")) resolve();
      });
    });
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
    lines.close();
    relay.stdin.destroy();
    relay.stdout.destroy();
    // Only the relay is our child. The owner must outlive it.
    relay.kill("SIGKILL");
    await closed;
  }
}
