import { createBlockSender } from "../main/blockSend.ts";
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
    beforeSend: async (effort, block) => {
      const cfg = loadConfig(effort, { allowPath: false });
      if (!(await snapshot(cfg, block)).some(row => row.id === block)) throw Error("The block is no longer in " + cfg.session + ".");
      return startWork(cfg, block);
    },
  });
  return {
    async app(params: SignalOperations["block.send"][0], abort: AbortSignal): Promise<DeliveryResult> {
      try {
        await appSend(params.effort, params.block, params.text, params.binding, abort);
        return { status: "delivered", message: "Message sent." };
      } catch (error) {
        if (error instanceof UnknownDelivery) return { status: "unknown", message: error.message };
        throw error;
      }
    },
    local(params: SignalOperations["block.sendLocal"][0], abort: AbortSignal): Promise<DeliveryResult> {
      const cfg = loadConfig(params.effort, { allowPath: false });
      return sendFromCli(cfg, params, { signal: abort, shell: hostRex, snapshot: () => snapshot(cfg) });
    },
  };
}

async function startWork(cfg: Bag, block: string) {
  if (!cfg._path) return;
  const release = (await acquireLock(workLockPath(cfg, block)))!;
  try {
    staleAcceptance(cfg, block);
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
