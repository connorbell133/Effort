import { createBlockSender } from "../adapters/blockSend.ts";
import { setTimeout as delay } from "node:timers/promises";
import { checkEffort } from "../adapters/effortPaths.ts";
import { resolveLeadBinding } from "../adapters/leadBinding.ts";
import { recordedLog } from "../adapters/transcriptHistory.ts";
import { UnknownDelivery, type DeliveryResult, type SignalOperations } from "../shared/signalProtocol.ts";
import {
  sessionRef, loadConfig, loadState, projectBlocks, stateDir, type Bag,
} from "./core.ts";
import { sendGuard } from "./blockControl.ts";
import { hostRex, lockDeliveryWork, promptHolds, sendFromCli } from "./signalDelivery.ts";

type Link = { request(op: string, params?: Bag): Promise<Bag> };

/** Runs a check made before any typing. Its failure says nothing was sent, which the renderer reads (leadDelivery.ts). */
async function beforeTyping<T>(check: () => Promise<T>, signal?: AbortSignal) {
  try { return await check(); }
  catch (error) {
    if (error instanceof Error && !signal?.aborted && !error.message.includes("Nothing was sent."))
      error.message = error.message.trim().replace(/\.?$/, ". Nothing was sent.");
    throw error;
  }
}

export function hostDelivery(link: Link) {
  const lifetime = new AbortController();
  const active = new Set<Promise<DeliveryResult>>();
  function track(send: (abort: AbortSignal) => Promise<DeliveryResult>, abort: AbortSignal) {
    const signal = AbortSignal.any([abort, lifetime.signal]);
    signal.throwIfAborted();
    const result = send(signal).finally(() => active.delete(result));
    active.add(result);
    return result;
  }
  async function snapshot(cfg: Bag, block?: string) {
    const { sid } = await link.request("snap", { args: { name: sessionRef(cfg) } });
    if (!sid) throw Error("no Rex session named " + cfg.session);
    return projectBlocks(await link.request("snap", { args: { sid, ...(block && { only: block, metadata_only: true }) } }), cfg);
  }
  const foreground = async (block: string) => {
    const process = await link.request("block", { block, method: "process" });
    return process.foreground ?? process.child ?? {};
  };
  const appSend = createBlockSender({
    foreground,
    projectLead: async effort => {
      const config = loadConfig(checkEffort(effort));
      return config._path ? { config, state: loadState(config) } : null;
    },
    leadBinding: async (effort, block, project) => {
      const cfg = loadConfig(checkEffort(effort));
      return cfg._path ? resolveLeadBinding(effort, block, project, cfg, loadState(cfg), () => foreground(block)) : null;
    },
    recordedLog: block => recordedLog(stateDir, block),
    rex: hostRex,
    guard: (effort, block, signal) => beforeTyping(async () => {
      const cfg = loadConfig(effort, { allowPath: false });
      const row = (await snapshot(cfg, block)).find(row => row.id === block);
      if (!row) throw Error("The block is no longer in " + cfg.session + ".");
      const holds = promptHolds(hostRex, cfg.typing_marker);
      // Just after a send the screen can still show the submitted line, so a draft must be there a moment later too.
      const drafted = async (id: string) => await holds(id) && (await delay(300, undefined, { signal }), await holds(id));
      await sendGuard(row, cfg.typing_marker, {}, drafted, undefined, signal);
    }, signal),
    changed: () => {},
    lockWork: (effort, block, signal) => beforeTyping(async () => {
      const cfg = loadConfig(effort, { allowPath: false });
      const work = cfg._path ? await lockDeliveryWork(cfg, block, signal) : undefined;
      try {
        if (!(await snapshot(cfg, block)).some(row => row.id === block)) throw Error("The block is no longer in " + cfg.session + ".");
        return work;
      } catch (error) {
        work?.release();
        throw error;
      }
    }, signal),
  });
  return {
    app(params: SignalOperations["block.send"][0], abort: AbortSignal): Promise<DeliveryResult> {
      return track(async signal => {
        try {
          await appSend(params.effort, params.block, params.text, params.binding, signal);
          return { status: "delivered", message: "Message sent." };
        } catch (error) {
          if (error instanceof UnknownDelivery) return { status: "unknown", message: error.message };
          throw error;
        }
      }, abort);
    },
    local(params: SignalOperations["block.sendLocal"][0], abort: AbortSignal): Promise<DeliveryResult> {
      const cfg = loadConfig(params.effort, { allowPath: false });
      return track(signal => sendFromCli(cfg, params, { signal, shell: hostRex, snapshot: () => snapshot(cfg) }), abort);
    },
    async stop() {
      lifetime.abort();
      return Promise.race([
        Promise.allSettled(active).then(() => true),
        delay(10_000, false, { ref: false }),
      ]);
    },
  };
}
