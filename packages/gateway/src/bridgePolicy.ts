import { isBridgeMethod, type BridgeMethod } from "../../../engine/node/src/shared/bridgeMethods.ts";
import type { Bridge } from "../../../engine/node/src/shared/effort.ts";

/** The named handlers used by IPC, the host router and the HTTP adapter. */
export type Handlers = Record<string, (...args: any[]) => Promise<unknown>>;
/** A read is waiting for the host to become available. HTTP reports 202 with a null body. */
export const PENDING = Symbol("pending");

const desktopOnly = ["saveLinearKey", "removeLinearKey", "openSetupTerminal"] as const satisfies readonly BridgeMethod[];
export const desktopSetupMethods: ReadonlySet<string> = new Set(desktopOnly);
type PublicMethod = Exclude<BridgeMethod, (typeof desktopOnly)[number]>;

export function publicHandlers<T extends object>(handlers: T): Pick<T, Extract<keyof T, PublicMethod>> {
  return Object.fromEntries(Object.entries(handlers).filter(([name]) => isBridgeMethod(name) && !desktopSetupMethods.has(name))) as Pick<T, Extract<keyof T, PublicMethod>>;
}

export interface OfflineReads {
  portfolio(): unknown;
  board(effort: string): unknown;
}

interface HttpHandlersOptions {
  ready(): boolean;
  offlineReads?: OfflineReads;
}

type PublicReads = Pick<Bridge, "setupStatus"> & Pick<Handlers, "portfolio" | "board">;

export function httpHandlers<T extends PublicReads>(all: T, { ready, offlineReads }: HttpHandlersOptions) {
  return {
    ...publicHandlers(all),
    setupStatus: async (...args: Parameters<PublicReads["setupStatus"]>) =>
      ({ ...await all.setupStatus(...args), canManageLinearKey: false, canOpenSetupTerminal: false }),
    // A browser can use reachable hosts while the local engine is starting. Do not wait for a CLI run.
    portfolio: async () => ready() ? all.portfolio() : offlineReads?.portfolio() ?? PENDING,
    board: async (effort: string) => ready() ? all.board(effort) : offlineReads?.board(effort) ?? PENDING,
  };
}
