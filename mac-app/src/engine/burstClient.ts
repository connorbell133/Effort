import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import { join, resolve } from "node:path";
import { DIRECT_BURST_ENV } from "../shared/engineProtocol.ts";
import type { BurstCreateReceipt } from "../shared/effort.ts";
import { canUseLegacyPath, serveLink } from "../main/serve.ts";
import { effortHome, stateDir, type Bag } from "./core.ts";

/** The app-compatible CLI subset shares host approval and placement semantics. Other invocations run locally. */
export async function tryHostBurst(a: Bag, cfg: Bag): Promise<BurstCreateReceipt | undefined> {
  if (process.env[DIRECT_BURST_ENV] === "1") return; // A bridge fallback stays local even if its socket reconnects.
  const socket = join(stateDir, "serve.sock");
  if (!cfg._path || resolve(cfg._path) !== resolve(effortHome, "efforts", cfg.name + ".json") || !a.approved || (!a.after && !a.from_orchestrator) || process.env.REX_BLOCK || a.request_id
    || (a.after && (a.from_orchestrator || a.repo || a.dir || (a.base && a.base !== "HEAD"))) || !a.prompt || !existsSync(socket)
    || ["agent", "model", "level", "until", "branch", "brief", "replace", "move_to", "fork", "as", "in", "shared",
      "holds", "from_last_commit", "ask_writer"].some(key => a[key]) || a.owns?.length) return;
  const requestId = randomUUID();
  const { profile, repo, dir, base, name, parent, after, skill, without_skill, prompt } = a;
  let ready!: () => void;
  const up = new Promise<void>(resolve => { ready = resolve; });
  const connection = serveLink({
    start: () => createConnection(socket), engine: "typescript",
    onEvent() {}, onState: isUp => { if (isUp) ready(); },
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    connection.start();
    await Promise.race([up, new Promise<void>(resolve => { timer = setTimeout(resolve, 500); })]);
    if (!connection.up()) return;
    return await connection.requestEngine("burst.create", {
      effort: cfg.name, requestId, profile, repo, dir, base: after ? undefined : base, name, parent, after, task: prompt, skills: skill, without: without_skill,
    });
  } catch (error) {
    if (canUseLegacyPath(error)) return;
    throw Error((error instanceof Error ? error.message : String(error)) + ". Burst request " + requestId + ".");
  } finally {
    clearTimeout(timer);
    connection.stop();
  }
}
