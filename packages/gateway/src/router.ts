import type { CommittedConnection } from "./committedConnections.ts";
import type { CreatedEffort, HostStatus, RoutedEvent, RoutedSummary } from "./wireTypes.ts";
import { BadRequest } from "./badRequest.ts";
import { checkHostUrl, parseHosts, type HostConfig } from "./hostAddress.ts";
import { callHost, hostOf, validHostName } from "./hostIds.ts";
import { PENDING, type Handlers } from "./bridgePolicy.ts";

function patchSummaries(rows: RoutedSummary[], summary: RoutedSummary): RoutedSummary[] {
  return rows.some(row => row.name === summary.name)
    ? rows.map(row => row.name === summary.name ? summary : row)
    : [...rows, summary];
}

/** Reads the effort's glossary before using the local speech model. */
export type { RoutedEvent } from "./wireTypes.ts";

export type GlossarySource = Pick<Handlers, "board" | "settings" | "diff">;

export interface HostPeer {
  readonly url: string;
  readonly password?: string;
  readonly status: HostStatus;
  readonly summaries: readonly RoutedSummary[];
  start(): void | Promise<void>;
  stop(): void;
  /** The peer uses the app-facing ids and translates to the peer transport’s own ids. */
  call(method: string, args: readonly unknown[]): Promise<unknown>;
}

export interface PeerOptions {
  emit(event: RoutedEvent): void;
  password?: string;
}

export interface RouterOptions {
  /** This host's own events. */
  subscribe: (cb: (event: RoutedEvent) => void) => () => void;
  /** burst.json `hosts`, read again whenever settings change. */
  hosts: () => unknown;
  /** Writes burst.json `hosts`. */
  saveHosts: (hosts: Record<string, string>) => Promise<void>;
  legacyConnectionsAvailable?: () => boolean;
  committed?: {
    list(): CommittedConnection[] | null;
    connect(selector: CommittedConnection, emit: PeerOptions["emit"]): HostPeer;
  };
  /** The hosts' bridge passwords, by connection name; none: no connection has one. */
  passwords?: { read(): Record<string, string>; save(all: Record<string, string>): Promise<void> };
  /** A project lead for a checkout on this host. */
  addProject: (path: string, agent?: string) => Promise<CreatedEffort>;
  /** Speech to text on this machine, its glossary read from the effort's own host. */
  dictate: (from: GlossarySource, effort: string, blockId: string | null, pcm: string) => Promise<unknown>;
  connect(config: HostConfig, options: PeerOptions): HostPeer;
  checkPassword(name: string, url: string, password?: string): Promise<void>;
  selectHost?(method: string, args: readonly unknown[], hosts: readonly string[]): string;
}

/**
 * `local` (this host's handlers) with every call sent to the host it names, and the three methods only a router has.
 * `own`: the same for a request that came from another Effort (VIA_HEADER): this host alone, so two hosts that list
 * each other never answer in circles.
 */
export function routeHosts<T extends Handlers>(local: T, opts: RouterOptions) {
  const connections = new Map<string, HostPeer>();
  const committedBindings = new Map<string, CommittedConnection>();
  const subscribers = new Set<(event: RoutedEvent) => void>();
  const emit = (event: RoutedEvent) => subscribers.forEach((cb) => cb(event));
  const names = () => [...connections.keys()];
  let problems: string[] = [];
  let localRows: RoutedSummary[] | null = null;
  let haveLocalSnapshot = false;
  const localPatches = new Map<string, RoutedSummary>();
  let localRead: Promise<unknown> | null = null;
  const remoteRows = () => [...connections.values()].flatMap((c) => c.summaries);
  const offlinePortfolio = () => {
    const remote = remoteRows();
    return localRows || remote.length ? [...(localRows ?? []), ...remote] : PENDING;
  };

  function stop(name: string) {
    connections.get(name)?.stop();
    connections.delete(name);
    committedBindings.delete(name);
  }

  /** Reconcile just the exact owner/name/revision bindings that have changed. */
  function syncCommitted(selectors: CommittedConnection[]) {
    const wanted = new Map(selectors.map(selector => [selector.name, selector]));
    let changed = false;
    for (const name of connections.keys()) {
      const previous = committedBindings.get(name);
      const next = wanted.get(name);
      if (!previous || !next || previous.ownerId !== next.ownerId || previous.revision !== next.revision) {
        stop(name);
        changed = true;
      }
    }
    for (const selector of selectors) {
      if (connections.has(selector.name)) continue;
      try {
        const peer = opts.committed!.connect(selector, emit);
        connections.set(selector.name, peer);
        committedBindings.set(selector.name, selector);
        void peer.start();
        changed = true;
      } catch {
        problems.push("A committed connection changed. Check its current revision.");
      }
    }
    if (changed || problems.length) emit({ hosts: true, portfolio: true });
  }

  /** The legacy connections as burst.json has them now. */
  function sync() {
    problems = [];
    let committed;
    try {
      committed = opts.committed?.list();
    } catch {
      problems.push("Private connection state is unavailable.");
      syncCommitted([]);
      return;
    }
    if (committed) {
      syncCommitted(committed);
      return;
    }
    let wanted: HostConfig[] = [];
    try {
      wanted = parseHosts(opts.hosts(), problems);
    } catch (e) {
      problems.push((e as Error).message);
    }
    const passwords = opts.passwords?.read() ?? {};
    let changed = false;
    for (const [name, c] of connections)
      if (committedBindings.has(name) || !wanted.some((w) => w.name === name && w.url === c.url && passwords[name] === c.password)) {
        stop(name);
        changed = true;
      }
    for (const config of wanted)
      if (!connections.has(config.name)) {
        const c = opts.connect(config, { emit, password: passwords[config.name] });
        connections.set(config.name, c);
        void c.start();
        changed = true;
      }
    if (changed) emit({ hosts: true, portfolio: true });
  }

  const offLocal = opts.subscribe((event) => {
    if ("patch" in event) {
      if ("summary" in event.patch) {
        const { summary } = event.patch;
        localRows = patchSummaries(localRows ?? [], summary);
        if (!haveLocalSnapshot || localRead) localPatches.set(summary.name, summary);
      }
    } else if (event.setup || (event.config && opts.committed)) sync();
    emit(event);
  });

  const on = (host: string) => {
    const c = connections.get(host);
    if (!c) throw new Error(`no connection named ${host}`);
    return c;
  };
  const target = (method: string, args: readonly unknown[]) => (opts.selectHost ?? callHost)(method, args, names());
  const route = (method: string) => async (...args: unknown[]) => {
    const host = target(method, args);
    if (host === "local") return local[method]!(...args);
    // An older host ignores the block, and would act on every finished one.
    if (args[({ upkeepPreview: 3, upkeepApply: 4 } as Record<string, number>)[method] ?? -1] !== undefined)
      throw new BadRequest("Retiring one block is available only on that block's own host.");
    const connection = on(host);
    const value = await connection.call(method, args);
    if (method === "board" && connections.get(host) !== connection) return null;
    return value;
  };
  const routed = Object.fromEntries(Object.keys(local).map((method) => [method, route(method)])) as Handlers;

  const addProject = async (host: unknown, path: unknown, agent?: unknown): Promise<CreatedEffort> => {
    if (typeof path !== "string" || !path.startsWith("/")) throw new Error("addProject: the checkout's absolute path on that host");
    if (agent != null && agent !== "claude" && agent !== "codex") throw new Error("addProject: agent is claude or codex");
    if (host === "local" || host == null) return opts.addProject(path, agent ?? undefined);
    if (typeof host !== "string") throw new Error("addProject: a host");
    return on(host).call("addProject", [host, path, ...(agent ? [agent] : [])]) as Promise<CreatedEffort>;
  };

  const own = {
    ...local,
    hosts: async (): Promise<HostStatus[]> => [],
    hostSet: async (): Promise<HostStatus[]> => { throw new Error("Connections are set on the machine you are using, not through another host."); },
    addProject: (_host: unknown, path: unknown, agent?: unknown) => addProject("local", path, agent),
  };

  const portfolio = () => {
    if (localRead) return localRead;
    localRead = Promise.resolve().then(async () => {
      try {
        const mine = await local.portfolio!();
        if (!Array.isArray(mine)) {
          const retained = offlinePortfolio();
          return retained === PENDING ? mine : retained;
        }
        // Patches can arrive before the first full snapshot or while this read is in flight.
        localRows = Array.from(localPatches.values()).reduce(patchSummaries, mine as RoutedSummary[]);
        haveLocalSnapshot = true;
        return [...localRows, ...remoteRows()];
      } catch (error) {
        const retained = offlinePortfolio();
        if (retained !== PENDING) return retained;
        throw error;
      }
    }).finally(() => {
      if (haveLocalSnapshot) localPatches.clear();
      localRead = null;
    });
    return localRead;
  };

  const handlers = {
    ...routed,
    portfolio,
    poll: async (effort?: unknown) => {
      if (typeof effort === "string") return route("poll")(effort);
      // A nudge, answered as soon as this host is asked: what GitHub says arrives as events. Waiting on every other host
      // here held the request (and, in a browser, one of its few connections to this host) for up to a slow host's timeout.
      for (const c of connections.values()) if (!["down", "locked"].includes(c.status.state)) void c.call("poll", []).catch(() => null);
      await local.poll!();
    },
    // An upload's image is asked for by path alone: this host's first, then whichever host has it.
    file: async (path: unknown) => {
      try {
        return await local.file!(path);
      } catch (first) {
        for (const c of connections.values()) {
          if (["down", "locked"].includes(c.status.state)) continue;
          try {
            return await c.call("file", [path]);
          } catch {
            // not that host's either
          }
        }
        throw first;
      }
    },
    dictate: async (effort: unknown, blockId: unknown, pcm: unknown) => {
      const host = hostOf(effort, names());
      if (!host) return local.dictate!(effort, blockId, pcm);
      if (typeof effort !== "string" || typeof pcm !== "string" || (blockId !== null && typeof blockId !== "string")) throw new Error("dictate: effort, block, pcm");
      const from = { board: routed.board, settings: routed.settings, diff: routed.diff } as unknown as GlossarySource;
      return opts.dictate(from, effort, blockId, pcm);
    },
    hosts: async (): Promise<HostStatus[]> => [
      ...[...connections.values()].map((c) => c.status),
      ...problems.map((error): HostStatus => ({ name: "", url: "", state: "down", version: null, error, efforts: 0, at: null })),
    ],
    hostSet: async (name: unknown, url: unknown, password?: unknown): Promise<HostStatus[]> => {
      if (opts.legacyConnectionsAvailable?.() === false) throw Error("Connections belong to the private local owner.");
      if (!validHostName(name)) throw new Error('A connection\'s name: lowercase letters, digits and -, and not "local".');
      if (password != null && (typeof password !== "string" || !password.trim())) throw new Error("A connection's password is the host's bridge password, or none.");
      const next: Record<string, string> = Object.fromEntries(parseHosts(opts.hosts()).map((h) => [h.name, h.url]));
      const passwords = { ...opts.passwords?.read() };
      if (url === null || url === undefined) {
        delete next[name];
        delete passwords[name];
      } else {
        next[name] = checkHostUrl(url);
        if (typeof password === "string") passwords[name] = password.trim();
        else if (password === null) delete passwords[name];
        if (password !== undefined && !opts.passwords) throw new Error("This Effort keeps no passwords for connections.");
        await opts.checkPassword(name, next[name]!, passwords[name]);
      }
      if (opts.passwords) await opts.passwords.save(passwords);
      await opts.saveHosts(next);
      sync();
      return handlers.hosts();
    },
    addProject,
  };

  sync();
  return {
    hostNames: names,
    /** Keep a Run attempt on its original connection until it has a receipt. */
    bindRun(args: readonly unknown[], runLocal: () => Promise<unknown>) {
      const host = target("run", args);
      if (host === "local") return runLocal;
      const connection = on(host);
      return async () => {
        if (connections.get(host) !== connection) throw Error("The Run connection changed. Check the original host's Board.");
        return connection.call("runReceipt", args);
      };
    },
    handlers: handlers as T & typeof handlers,
    own: own as T & typeof own,
    /** The browser can keep using reachable hosts while this bridge's own engine is starting. */
    offlineReads: {
      portfolio: offlinePortfolio,
      board: (effort: string) => target("board", [effort]) !== "local" ? route("board")(effort) : PENDING,
    },
    subscribe: (cb: (event: RoutedEvent) => void) => {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
    stop: () => {
      offLocal();
      for (const c of connections.values()) c.stop();
      connections.clear();
      committedBindings.clear();
    },
  };
}
