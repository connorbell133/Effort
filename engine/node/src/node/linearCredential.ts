import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { effortHome } from "../adapters/effortPaths.ts";

export type StoredKey = { state: "saved"; key: string } | { state: "absent" | "unavailable" | "unsupported" };
export interface KeyStore { read(): Promise<StoredKey>; write(key: string): Promise<void>; remove(): Promise<void> }
export function credentialAccount(home = effortHome()): string {
  let path = resolve(home), tail: string[] = [];
  for (;;) {
    try { path = join(realpathSync(path), ...tail.reverse()); break; }
    catch { if (dirname(path) === path) break; tail.push(path.slice(dirname(path).length + 1)); path = dirname(path); }
  }
  return createHash("sha256").update(path).digest("hex");
}
// security's interactive commands can fail while the process exits zero; writes require exact readback.
export function security(args: string[], input = ""): Promise<{ code: number | null; out: string }> {
  return new Promise(resolve => {
    const p = spawn("/usr/bin/security", args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", size = 0, failed = false;
    const timer = setTimeout(() => { failed = true; p.kill("SIGKILL"); }, 5000);
    for (const stream of [p.stdout, p.stderr]) stream.on("data", b => {
      size += b.length;
      if (size > 65536) { failed = true; p.kill("SIGKILL"); }
      if (stream === p.stdout && size <= 65536) out += b.toString();
    });
    p.stdin.on("error", () => {});
    p.on("error", () => { failed = true; });
    p.on("close", code => { clearTimeout(timer); resolve({ code: failed ? null : code, out: failed ? "" : out }); });
    p.stdin.end(input);
  });
}
const unavailableStores = new Set<string>();
/** Retry denied/locked access only after an explicit user action, never on background engine ticks. */
export function retryLinearCredentialAccess() { unavailableStores.clear(); }
export function keychainStore(keychain?: string, account = credentialAccount(), platform = process.platform, run = security): KeyStore {
  const args = ["-s", "app.rex-effort.linear", "-a", account];
  const target = keychain ? [keychain] : [];
  const scope = JSON.stringify([account, keychain ?? "default"]);
  const read = async (): Promise<StoredKey> => {
    if (platform !== "darwin") return { state: "unsupported" };
    if (unavailableStores.has(scope)) return { state: "unavailable" };
    const result = await run(["find-generic-password", ...args, "-w", ...target]);
    if (result.code === 44) return { state: "absent" };
    if (result.code !== 0) { unavailableStores.add(scope); return { state: "unavailable" }; }
    return { state: "saved", key: result.out.replace(/\n$/, "") };
  };
  return {
    read,
    async write(key) {
      if (platform !== "darwin") throw Error("Keychain management is unavailable on this platform");
      // Only fixed identifiers and hex data enter the interactive parser; no shell or secret argv.
      const quote = (s: string) => '"' + s.replaceAll("\\", "\\\\").replaceAll('"', '\\"') + '"';
      await run(["-i"], `add-generic-password -U ${args.map(quote).join(" ")} -X ${Buffer.from(key).toString("hex")} ${target.map(quote).join(" ")}\n`);
      unavailableStores.delete(scope);
      const actual = await read();
      if (actual.state !== "saved" || actual.key !== key) throw Error("Keychain write could not be verified; saved key may be unchanged. Check again.");
    },
    async remove() {
      if (platform !== "darwin") throw Error("Keychain management is unavailable on this platform");
      unavailableStores.delete(scope);
      await run(["delete-generic-password", ...args, ...target]);
      if ((await read()).state !== "absent") throw Error("Keychain removal could not be verified. Check again.");
    },
  };
}
export async function resolveLinearKey(store: KeyStore = keychainStore(), env = process.env.LINEAR_API_KEY): Promise<string | undefined> {
  const saved = await store.read();
  if (saved.state === "saved") return saved.key;
  if (saved.state === "unavailable") throw Error("Linear Keychain access unavailable; unlock or allow access, then check again");
  return env || undefined;
}
export async function validateLinearKey(value: unknown, request = fetch): Promise<string> {
  if (typeof value !== "string" || !/^[\x21-\x7e]{8,4096}$/.test(value)) throw Error("Enter a Linear API key (8–4096 characters, no spaces)");
  try {
    const r = await request("https://api.linear.app/graphql", { method: "POST", headers: { Authorization: value, "Content-Type": "application/json" }, body: JSON.stringify({ query: "{viewer{id}}" }), redirect: "error", signal: AbortSignal.timeout(5000) });
    const data = await r.json();
    if (!r.ok || data.errors?.length || typeof data.data?.viewer?.id !== "string") throw Error();
    return value;
  } catch { throw Error("Linear key could not be validated; the saved key was not replaced. Check the key and connection."); }
}
export async function saveLinearKey(value: unknown, store: KeyStore = keychainStore()) {
  const key = await validateLinearKey(value);
  await store.write(key);
}
export async function manageLinearKey(value: unknown, remove: boolean) {
  // Same cross-process lock as global config; serialize replace/remove across desktop instances.
  const { acquireLock } = await import("../engine/core.ts");
  mkdirSync(effortHome(), { recursive: true });
  const release = await acquireLock(join(effortHome(), "linear-credential.lock"), true);
  if (!release) throw Error("Another credential change is in progress. Try again.");
  try { if (remove) await keychainStore().remove(); else await saveLinearKey(value); }
  finally { release(); }
}

/** Shared injection point keeps engine logic tests independent of the operating system credential store. */
export const linearCredential = { read: resolveLinearKey };
