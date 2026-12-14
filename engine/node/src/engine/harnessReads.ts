import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { blockHarness } from "../adapters/commands.ts";
import { STATE_DIR } from "../adapters/effortPaths.ts";
import { harnessFor } from "../adapters/harness/index.ts";
import { recordedLog } from "../adapters/transcriptHistory.ts";
import { ENGINE_PROTOCOL_VERSION, validateEngineRequest, type EngineRequest, type EngineResult } from "../shared/engineProtocol.ts";
import type { BlockModels, HarnessKind } from "../shared/effort.ts";

const run = promisify(execFile);
type Discovery = Extract<EngineRequest, { op: "harness.commands" | "harness.models" | "harness.profileModels" | "harness.catalog" }>;

/** Only the host resolves the block, its command line and its recorded session. */
export async function discoverHarness(
  request: Discovery, processOf: (block: string) => Promise<unknown>,
): Promise<EngineResult<Discovery["op"]>> {
  const home = homedir();
  if (request.op === "harness.profileModels" || request.op === "harness.catalog") {
    const list = harnessFor(request.params.kind)?.models;
    const { models, efforts } = list ? await list({ home, cwd: home, args: "" }, null, null) : { models: [], efforts: [] };
    return request.op === "harness.profileModels" ? models : { models, efforts };
  }

  const { block, harness } = request.params;
  const processInfo = await processOf(block) as EngineResult<"block">;
  const fg = processInfo.foreground ?? processInfo.child ?? {};
  const kind = blockHarness(harness, fg);
  const adapter = harnessFor(kind);
  if (!adapter) return request.op === "harness.commands" ? [] : null;
  const args = typeof fg.pid === "number" && Number.isSafeInteger(fg.pid) && fg.pid > 0
    ? await run("ps", ["-ww", "-o", "args=", "-p", String(fg.pid)], { timeout: 3000 }).then(r => r.stdout, () => "")
    : "";
  const running = { home, cwd: String(fg.cwd ?? ""), args };
  if (request.op === "harness.commands") return adapter.commands(running);
  if (!adapter.models) {
    // A recognized harness still has a picker for switching to another kind.
    return { harness: kind as HarnessKind, models: [], efforts: [], fast: false,
      current: { model: null, effort: null, fast: null } } satisfies BlockModels;
  }
  const known = await recordedLog(STATE_DIR, block);
  return adapter.models(running, known?.path ?? null, known?.session ?? null);
}

/** One-shot compatibility path for a supplied engine talking to a pre-discovery owner. */
export async function discoverOffline([op, json, ...extra]: string[]) {
  if (!json || extra.length) throw Error("Expected a harness operation and its parameters");
  const request = validateEngineRequest({ version: ENGINE_PROTOCOL_VERSION, id: 1, op, params: JSON.parse(json) });
  if (request.op !== "harness.commands" && request.op !== "harness.models" && request.op !== "harness.profileModels" && request.op !== "harness.catalog")
    throw Error("Expected a harness read");
  return discoverHarness(request, async block => {
    const result = await run("rex", ["block", "call", "-s", block, "-b", block, "process", "{}"], { timeout: 10_000 });
    return JSON.parse(result.stdout);
  });
}
