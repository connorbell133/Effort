// Other hosts: each runs its own engine and HTTP bridge (`rex-effort serve --http`, or the desktop app), and this
// process is one more client of it. A connection keeps the host's portfolio and event stream; the router sends each
// bridge call to the host its ids name (shared/hostIds.ts) and answers the portfolio of every host as one list.
// Nothing of a host's efforts is stored here except its last portfolio, shown while it is not reachable.
import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Agent } from "undici";
import { advancedWorkflowTimeout } from "../../../../engine/node/src/shared/advancedWorkflow.ts";
import { patchSummaries, type BridgeEvent, type EffortSummary, type NewEffort } from "../../../../engine/node/src/shared/effort.ts";
import {
  argsToHost, callHost, eventFromHost, hostOf, type HostStatus, resultFromHost, summaryFromHost, validHostName,
} from "../../../../engine/node/src/shared/hostIds.ts";
import { allowedHost, type Handlers, PENDING } from "./http.ts";
import type { GlossarySource } from "./handlers.ts";
import { effortHome } from "../../../../engine/node/src/adapters/effortPaths.ts";

/** Marks a request as another Effort's, not a browser's: the bridge answers it for its own host only (no chains, no loops). */
export const VIA_HEADER = "x-effort-via";

export interface HostConfig {
  name: string;
  url: string;
}

/**
 * A connection's address: http(s) to a tailnet name (`tailscale serve`) or to this machine (an SSH tunnel, a second
 * engine), the only Hosts a bridge answers. No path, query or credentials.
 */
export function checkHostUrl(url: unknown): string {
  if (typeof url !== "string") throw new Error("A connection's address is a URL, as `tailscale serve status` prints it.");
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new Error(`${url} is not a URL.`);
  }
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password || u.search || u.hash || !["", "/"].includes(u.pathname))
    throw new Error("A connection's address is http(s) with no path, as `tailscale serve status` prints it.");
  if (u.protocol !== "https:" && !allowedHost(u.host)) throw new Error("A connection's address outside your tailnet (….ts.net) and localhost is https: the host's password travels with every request.");
  return u.origin;
}

/**
 * Before a connection is saved: a host that answers and asks for a password must accept the one given. A host that
 * does not answer is saved as it is (it may be asleep); its row says so.
 */
async function checkPassword(name: string, url: string, password: string | undefined, get: typeof fetch) {
  const headers = { [VIA_HEADER]: "1", ...(password !== undefined ? { authorization: `Bearer ${password}` } : {}) };
  let info: { auth?: boolean; methods?: string[] } | null;
  try {
    const res = await get(`${url}/bridge/info`, { headers, signal: AbortSignal.timeout(8000) });
    if (res.status === 403) throw new Locked(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "");
    info = res.ok ? ((await res.json()) as typeof info) : null;
  } catch (e) {
    if (e instanceof Locked) throw new Error(`${name} refused this address: ${e.message}`);
    return;
  }
  if (!info?.auth) {
    if (password !== undefined) throw new Error(`${name} has no bridge password set, so none is saved. To set one, run \`rex-effort serve --password show\` on it.`);
    return;
  }
  if (password === undefined) throw new Error(`${name} asks for its bridge password. On it, \`rex-effort serve --password show\` prints it.`);
  if (Array.isArray(info.methods) && info.methods.length === 0) throw new Error(`${name} did not accept that password.`);
}

/** Connections' passwords in one file only its owner can read, beside burst.json (never in it: settings are shown). */
export function hostPasswords(file = join(effortHome(), "host-passwords.json")): NonNullable<RouterOptions["passwords"]> {
  return {
    read() {
      try {
        const all = JSON.parse(readFileSync(file, "utf8")) as unknown;
        return all && typeof all === "object" && !Array.isArray(all)
          ? Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
      } catch {
        return {};
      }
    },
    async save(all) {
      await mkdir(join(file, ".."), { recursive: true });
      await writeFile(`${file}.tmp`, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    },
  };
}

/** burst.json `hosts` (name → URL) as connections; an entry that is not one is left out and named in `problems`. */
export function parseHosts(raw: unknown, problems: string[] = []): HostConfig[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const out: HostConfig[] = [];
  for (const [name, url] of Object.entries(raw)) {
    try {
      if (!validHostName(name)) throw new Error(`${name} is not a name (lowercase letters, digits and -, not "local").`);
      out.push({ name, url: checkHostUrl(url) });
    } catch (e) {
      problems.push(`burst.json hosts: ${(e as Error).message}`);
    }
  }
  return out;
}

// Asked often and answered from the host's memory: a host that does not answer one within this is not answering.
const QUICK = new Set(["portfolio", "board", "transcriptSlice", "capture", "live", "session", "commands", "models", "favorites", "setupStatus", "poll", "archived"]);
const QUICK_MS = 20_000;
const SLOW_MS = 180_000; // a burst, a switch, a sweep: a CLI run on the host
// Use the fork's host-owned deadline in place of Undici's default 300 s response-header timeout.
const forkDispatcher = new Agent({ headersTimeout: 0 });
const SILENT_MS = 70_000; // the stream pings every 25 s
const RETRY_MS = [1000, 2000, 5000, 10_000, 30_000];

interface ConnectionOptions {
  emit: (event: BridgeEvent) => void;
  version: string;
  stateDir?: string; // where the last portfolio is kept; none: not kept
  fetch?: typeof fetch;
  retryMs?: readonly number[];
  /** The host's bridge password, when one is saved for this connection. */
  password?: string;
}

/** The host refused the password, or asks for one this connection has not got. */
class Locked extends Error {}

export class HostConnection {
  readonly name: string;
  readonly url: string;
  private state: HostStatus["state"] = "connecting";
  private version: string | null = null;
  private error: string | null = null;
  private at: string | null = null;
  private rows: EffortSummary[] | null = null; // named for this app
  private methods: Set<string> | null = null;
  private stopped = false;
  private attempt = 0;
  private stream: AbortController | null = null;
  private timer: NodeJS.Timeout | undefined;
  private reading: Promise<void> | null = null;
  private again = false;
  private readonly opts: ConnectionOptions;

  constructor(config: HostConfig, opts: ConnectionOptions) {
    this.name = config.name;
    this.url = config.url;
    this.opts = opts;
  }

  get status(): HostStatus {
    return { name: this.name, url: this.url, state: this.state, version: this.version, error: this.error, efforts: this.rows?.length ?? 0, at: this.at, password: this.opts.password !== undefined };
  }
  get password() {
    return this.opts.password;
  }
  /** What every request to the host carries: that it comes from another Effort, and the password when there is one. */
  private get headers(): Record<string, string> {
    return { [VIA_HEADER]: "1", ...(this.opts.password !== undefined ? { authorization: `Bearer ${this.opts.password}` } : {}) };
  }

  /** The host's portfolio as last read; while it is not reachable, the same rows with no session live. */
  get summaries(): EffortSummary[] {
    if (!this.rows) return [];
    return this.state === "up" || this.state === "outdated" ? this.rows : this.rows.map((row) => ({ ...row, live: false }));
  }

  private get fetch() {
    return this.opts.fetch ?? fetch;
  }
  private get snapshot() {
    return this.opts.stateDir ? join(this.opts.stateDir, "hosts", `${this.name}.json`) : null;
  }

  async start() {
    const file = this.snapshot;
    if (file) {
      try {
        const saved = JSON.parse(await readFile(file, "utf8")) as { at?: string; summaries?: EffortSummary[] };
        if (!this.rows && Array.isArray(saved.summaries)) {
          this.rows = saved.summaries.map((row) => summaryFromHost(row, this.name));
          this.at = saved.at ?? null;
          this.opts.emit({ portfolio: true });
        }
      } catch {
        // none saved yet
      }
    }
    void this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.stream?.abort();
  }

  private set(state: HostStatus["state"], error: string | null) {
    const changed = state !== this.state || error !== this.error;
    this.state = state;
    this.error = error;
    if (changed) this.opts.emit({ hosts: true, portfolio: true }); // the Connections list and the rows' live state
  }

  private async connect() {
    if (this.stopped) return;
    const stream = (this.stream = new AbortController());
    let silent: NodeJS.Timeout | undefined;
    try {
      const headers = this.headers;
      const info = await this.fetch(`${this.url}/bridge/info`, { headers, signal: AbortSignal.any([stream.signal, AbortSignal.timeout(QUICK_MS)]) });
      let legacyBoards = true;
      if (info.ok) {
        const { version, methods, auth, boardRevisions } = (await info.json()) as {
          version?: string; methods?: string[]; auth?: boolean; boardRevisions?: boolean;
        };
        legacyBoards = boardRevisions !== true;
        this.version = typeof version === "string" ? version : null;
        // A host that asks for a password lists no methods until the request carries the right one.
        if (auth && Array.isArray(methods) && methods.length === 0)
          throw new Locked(this.opts.password === undefined ? `${this.name} asks for its bridge password. Add it under Edit connection.` : `${this.name} did not accept the saved password. Enter the current one under Edit connection.`);
        this.methods = Array.isArray(methods) ? new Set(methods) : null;
      } else {
        // A bridge from before /bridge/info: its method list is all it says about itself.
        const list = await this.fetch(`${this.url}/bridge`, { headers, signal: AbortSignal.any([stream.signal, AbortSignal.timeout(QUICK_MS)]) });
        if (!list.ok) throw new Error(`no Effort bridge at ${this.url} (HTTP ${list.status})`);
        this.methods = new Set((await list.json()) as string[]);
        this.version = null;
      }
      const res = await this.fetch(`${this.url}/bridge/events`, { headers: { ...headers, accept: "text/event-stream" }, signal: stream.signal });
      if (this.stopped) return;
      if (res.status === 401) throw new Locked(`${this.name} did not accept the saved password. Enter the current one under Edit connection.`);
      if (!res.ok || !res.body) throw new Error(`its event stream answered HTTP ${res.status}`);
      this.attempt = 0;
      this.set(this.version === this.opts.version ? "up" : "outdated", this.version === this.opts.version ? null
        : `It runs Effort ${this.version ?? "from before 0.2"}; this is ${this.opts.version}. Update the older one: some actions may fail.`);
      this.opts.emit({ host: this.name, portfolio: true, legacyBoards });
      void this.refresh();
      const quiet = () => {
        clearTimeout(silent);
        silent = setTimeout(() => stream.abort(new Error("its event stream went silent")), SILENT_MS);
      };
      quiet();
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        quiet();
        buffer += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end).trimEnd();
          buffer = buffer.slice(end + 1);
          if (line.startsWith("data:")) this.event(line.slice(5));
        }
      }
      throw new Error("its event stream closed");
    } catch (e) {
      clearTimeout(silent);
      if (this.stopped) return;
      const cause = (e as { cause?: { code?: string; message?: string } }).cause;
      const reason = stream.signal.aborted && stream.signal.reason instanceof Error ? stream.signal.reason.message : cause?.code || cause?.message || (e as Error).message;
      const locked = e instanceof Locked ? e : stream.signal.reason instanceof Locked ? stream.signal.reason : null;
      if (locked) this.set("locked", locked.message);
      else this.set("down", `${this.name} is not reachable: ${reason}`);
      const wait = this.opts.retryMs ?? RETRY_MS;
      this.timer = setTimeout(() => void this.connect(), wait[Math.min(this.attempt++, wait.length - 1)]);
    }
  }

  private event(data: string) {
    if (this.stopped) return;
    let event: BridgeEvent;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    if (!event || typeof event !== "object") return;
    if (!("patch" in event)) {
      if (event.dictation) return; // its own speech model: not this machine's
      const { setup: _setup, dictation: _dictation, hosts: _hosts, ...change } = event; // its own, not this machine's
      if (change.portfolio || (!change.effort && !change.block)) void this.refresh();
      if (!change.effort && !change.block && !change.portfolio) change.host = "local";
      this.opts.emit(eventFromHost(change, this.name));
      return;
    }
    const stamped = eventFromHost(event, this.name);
    if ("patch" in stamped && "summary" in stamped.patch) {
      const row = stamped.patch.summary;
      const rows = this.rows ?? [];
      this.rows = rows.some((r) => r.name === row.name) ? rows.map((r) => (r.name === row.name ? row : r)) : [...rows, row];
    }
    this.opts.emit(stamped);
  }

  /** Reads the host's portfolio again; one read at a time, and one more when asked meanwhile. */
  refresh(): Promise<void> {
    if (this.reading) {
      this.again = true;
      return this.reading;
    }
    this.reading = (async () => {
      do {
        this.again = false;
        try {
          const raw = (await this.request("portfolio", [])) as EffortSummary[] | null;
          if (this.stopped) return;
          if (!Array.isArray(raw)) continue; // its engine is starting: its own change event follows
          this.rows = raw.map((row) => summaryFromHost(row, this.name));
          this.at = new Date().toISOString();
          this.opts.emit({ portfolio: true });
          const file = this.snapshot;
          if (file) {
            await mkdir(join(file, ".."), { recursive: true });
            await writeFile(`${file}.tmp`, JSON.stringify({ at: this.at, summaries: raw }), { mode: 0o600 });
            await rename(`${file}.tmp`, file);
          }
        } catch {
          // not reachable: the stream's own failure says so
        }
      } while (this.again && !this.stopped);
    })().finally(() => (this.reading = null));
    return this.reading;
  }

  private async request(method: string, args: unknown[]): Promise<unknown> {
    if (this.methods && !this.methods.has(method))
      throw new Error(`${this.name} runs Effort ${this.version ?? "from before 0.2"}, which has no ${method}. Update Effort there.`);
    let res: Response;
    const fork = method === "checkoutAction" && args[1] === "fork";
    const timeoutOptions = fork ? advancedWorkflowTimeout("checkout.action", "fork") : null;
    try {
      res = await this.fetch(`${this.url}/bridge/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...this.headers },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(timeoutOptions?.timeoutMs ?? (QUICK.has(method) ? QUICK_MS : SLOW_MS)),
        ...(fork ? { dispatcher: forkDispatcher } : {}),
      });
    } catch (e) {
      const cause = (e as { cause?: { code?: string } }).cause;
      throw new Error(`${this.name} did not answer ${method}: ${(e as Error).name === "TimeoutError" ? "timed out" : cause?.code || (e as Error).message}`);
    }
    if (res.status === 401) {
      // Its password changed under an open connection: say so now, and let the connection find out the rest.
      this.stream?.abort(new Locked(`${this.name} did not accept the saved password. Enter the current one under Edit connection.`));
      throw new Error(`${this.name} did not accept the saved password. Enter the current one under Edit connection.`);
    }
    if (res.status === 202) return null;
    const out = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) throw new Error(out?.error ?? `${this.name}: ${method} answered HTTP ${res.status}`);
    return out;
  }

  /** One bridge call on the host: `args` and the answer are named for this app. */
  async call(method: string, args: readonly unknown[]): Promise<unknown> {
    if (this.state === "down" || this.state === "locked") throw new Error(this.error ?? `${this.name} is not reachable`);
    return resultFromHost(method, await this.request(method, argsToHost(method, args, this.name)), this.name);
  }
}

export interface RouterOptions {
  /** This host's own events. */
  subscribe: (cb: (event: BridgeEvent) => void) => () => void;
  /** burst.json `hosts`, read again whenever settings change. */
  hosts: () => unknown;
  /** Writes burst.json `hosts`. */
  saveHosts: (hosts: Record<string, string>) => Promise<void>;
  /** The hosts' bridge passwords, by connection name; none: no connection has one. */
  passwords?: { read(): Record<string, string>; save(all: Record<string, string>): Promise<void> };
  /** A project lead for a checkout on this host. */
  addProject: (path: string, agent?: string) => Promise<NewEffort>;
  /** Speech to text on this machine, its glossary read from the effort's own host. */
  dictate: (from: GlossarySource, effort: string, blockId: string | null, pcm: string) => Promise<unknown>;
  version: string;
  stateDir?: string;
  fetch?: typeof fetch;
  retryMs?: readonly number[];
}

/**
 * `local` (this host's handlers) with every call sent to the host it names, and the three methods only a router has.
 * `own`: the same for a request that came from another Effort (VIA_HEADER): this host alone, so two hosts that list
 * each other never answer in circles.
 */
export function routeHosts<T extends Handlers>(local: T, opts: RouterOptions) {
  const connections = new Map<string, HostConnection>();
  const subscribers = new Set<(event: BridgeEvent) => void>();
  const emit = (event: BridgeEvent) => subscribers.forEach((cb) => cb(event));
  const names = () => [...connections.keys()];
  let problems: string[] = [];
  let localRows: EffortSummary[] | null = null;
  let haveLocalSnapshot = false;
  const localPatches = new Map<string, EffortSummary>();
  let localRead: Promise<unknown> | null = null;
  const remoteRows = () => [...connections.values()].flatMap((c) => c.summaries);
  const offlinePortfolio = () => {
    const remote = remoteRows();
    return localRows || remote.length ? [...(localRows ?? []), ...remote] : PENDING;
  };

  /** The connections as burst.json has them now: new ones started, removed or moved ones stopped. */
  function sync() {
    problems = [];
    let wanted: HostConfig[] = [];
    try {
      wanted = parseHosts(opts.hosts(), problems);
    } catch (e) {
      problems.push((e as Error).message);
    }
    const passwords = opts.passwords?.read() ?? {};
    let changed = false;
    for (const [name, c] of connections)
      if (!wanted.some((w) => w.name === name && w.url === c.url && passwords[name] === c.password)) {
        c.stop();
        connections.delete(name);
        changed = true;
      }
    for (const config of wanted)
      if (!connections.has(config.name)) {
        const c = new HostConnection(config, { emit, version: opts.version, stateDir: opts.stateDir, fetch: opts.fetch, retryMs: opts.retryMs, password: passwords[config.name] });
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
    } else if (event.setup) sync(); // a `config set` anywhere on this host
    emit(event);
  });

  const on = (host: string) => {
    const c = connections.get(host);
    if (!c) throw new Error(`no connection named ${host}`);
    return c;
  };
  const route = (method: string) => async (...args: unknown[]) => {
    const host = callHost(method, args, names());
    if (host === "local") return local[method]!(...args);
    const connection = on(host);
    const value = await connection.call(method, args);
    if (method === "board" && connections.get(host) !== connection) return null;
    return value;
  };
  const routed = Object.fromEntries(Object.keys(local).map((method) => [method, route(method)])) as Handlers;

  const addProject = async (host: unknown, path: unknown, agent?: unknown): Promise<NewEffort> => {
    if (typeof path !== "string" || !path.startsWith("/")) throw new Error("addProject: the checkout's absolute path on that host");
    if (agent != null && agent !== "claude" && agent !== "codex") throw new Error("addProject: agent is claude or codex");
    if (host === "local" || host == null) return opts.addProject(path, agent ?? undefined);
    if (typeof host !== "string") throw new Error("addProject: a host");
    return on(host).call("addProject", [host, path, ...(agent ? [agent] : [])]) as Promise<NewEffort>;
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
        localRows = Array.from(localPatches.values()).reduce(patchSummaries, mine as EffortSummary[]);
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
      await Promise.all([local.poll!(), ...[...connections.values()].map((c) => (["down", "locked"].includes(c.status.state) ? null : c.call("poll", []).catch(() => null)))]);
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
        await checkPassword(name, next[name]!, passwords[name], opts.fetch ?? fetch);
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
    handlers: handlers as T & typeof handlers,
    own: own as T & typeof own,
    /** The browser can keep using reachable hosts while this bridge's own engine is starting. */
    offlineReads: {
      portfolio: offlinePortfolio,
      board: (effort: string) => hostOf(effort, names()) ? route("board")(effort) : PENDING,
    },
    subscribe: (cb: (event: BridgeEvent) => void) => {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
    stop: () => {
      offLocal();
      for (const c of connections.values()) c.stop();
      connections.clear();
    },
  };
}
