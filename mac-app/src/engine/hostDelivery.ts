import { createBlockSender } from "../main/blockSend.ts";
import { setTimeout as delay } from "node:timers/promises";
import { checkEffort } from "../main/effortPaths.ts";
import { resolveLeadBinding } from "../main/leadBinding.ts";
import { recordedLog } from "../main/transcriptHistory.ts";
import { UnknownDelivery, type DeliveryResult, type SignalOperations } from "../shared/signalProtocol.ts";
import {
  acquireLock, loadConfig, loadState, projectBlocks, staleAcceptance, stateDir, workLockPath, type Bag,
} from "./core.ts";
import { hostRex, sendFromCli } from "./signalDelivery.ts";

type Link = { request(op: string, params?: Bag): Promise<Bag> };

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
    const { sid } = await link.request("snap", { args: { name: cfg.session } });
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
    changed: () => {},
    beforeSend: async (effort, block, signal) => {
      const cfg = loadConfig(effort, { allowPath: false });
      if (!(await snapshot(cfg, block)).some(row => row.id === block)) throw Error("The block is no longer in " + cfg.session + ".");
      return startWork(cfg, block, signal);
    },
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

async function startWork(cfg: Bag, block: string, signal?: AbortSignal) {
  if (!cfg._path) return;
  const release = (await acquireLock(workLockPath(cfg, block), false, signal))!;
  try {
    signal?.throwIfAborted();
    staleAcceptance(cfg, block);
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
