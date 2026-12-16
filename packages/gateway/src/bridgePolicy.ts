import { namedUnavailable, unavailableRead, type EngineAvailability } from "./engineAvailability.ts";
import { isBridgeMethod, type BridgeMethod } from "./namedMethods.ts";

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
  /** Why this host's engine can't answer (engineAvailability.ts). Without it, a missing engine counts as starting. */
  availability?(): EngineAvailability;
  offlineReads?: OfflineReads;
}

type PublicReads = { setupStatus(...args: any[]): Promise<object> } & Pick<Handlers, "portfolio" | "board">;

/**
 * A read of this host's data while its engine is not ready: what other hosts answer, else 202 (PENDING) while the
 * engine starts, else the cause as HostUnavailable. A 202 promises a change event, so it must not outlive the start.
 */
export function readWhileAway(offline: unknown, availability: EngineAvailability): unknown {
  return offline === PENDING ? unavailableRead(availability, PENDING) : offline;
}

/** Every handler, with a failure that came from a missing engine named by its cause (HTTP answers it 503). */
export function namingUnavailable<T extends Handlers>(handlers: T, availability: () => EngineAvailability): T {
  return Object.fromEntries(Object.entries(handlers).map(([name, handler]) => [name, async (...args: unknown[]) => {
    try {
      return await handler(...args);
    } catch (error) {
      throw namedUnavailable(error, availability());
    }
  }])) as T;
}

export function httpHandlers<T extends PublicReads>(all: T, { ready, availability: given, offlineReads }: HttpHandlersOptions) {
  const availability = given ?? (() => ready() ? "ready" as const : "starting" as const);
  return namingUnavailable({
    ...publicHandlers(all),
    setupStatus: async (...args: Parameters<T["setupStatus"]>) =>
      ({ ...await all.setupStatus(...args), canManageLinearKey: false, canOpenSetupTerminal: false }),
    // A browser can use reachable hosts while the local engine is starting. Do not wait for a CLI run.
    portfolio: async () => ready() ? all.portfolio() : readWhileAway(offlineReads?.portfolio() ?? PENDING, availability()),
    board: async (effort: string) => ready() ? all.board(effort) : readWhileAway(offlineReads?.board(effort) ?? PENDING, availability()),
  } as Handlers, availability);
}
