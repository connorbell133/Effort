import { homedir } from "node:os";
import { harnessFor, type Harness } from "../adapters/harness/index.ts";
import { recordedHistory } from "../adapters/transcriptHistory.ts";
import type { BlockLive } from "../shared/effort.ts";
import { stateDir } from "./core.ts";

type HarnessServer = NonNullable<Harness["server"]>;
const empty = (): BlockLive => ({ approvals: [], text: null });

/** Watches and answers on one persistent host connection. A caller only names a recorded block. */
export function createTerminalLive(changed: (block: string) => void, serverFor = (kind: string) => harnessFor(kind)?.server) {
  const servers = new WeakMap<HarnessServer, Map<string, string>>();

  async function find(block: string, effortState?: string) {
    const history = await recordedHistory(stateDir, block, effortState);
    const last = history?.current === block ? history.sessions.at(-1) : undefined;
    if (!last?.path || last.block !== block || !last.session) return;
    const server = serverFor(last.kind);
    if (server) return { server, session: last.session };
  }

  async function live(block: string): Promise<BlockLive> {
    const target = await find(block);
    if (!target) return empty();
    const { server, session } = target;
    let sessions = servers.get(server);
    if (!sessions) {
      const watched = new Map<string, string>();
      servers.set(server, watched);
      server.onChange(sessionId => {
        const blockId = watched.get(sessionId);
        if (blockId) changed(blockId);
      });
      sessions = watched;
    }
    sessions.set(session, block);
    return server.live(homedir(), session);
  }

  async function approve(block: string, effortState: string, id: number | string, decision: string): Promise<boolean> {
    const target = await find(block, effortState);
    if (!target || servers.get(target.server)?.get(target.session) !== block) return false;
    return target.server.approve(homedir(), target.session, id, decision);
  }

  return { live, approve };
}
