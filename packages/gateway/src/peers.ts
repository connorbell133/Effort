// HTTP and SSE connections to named Effort hosts.
import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { legacyConnectionsAvailable } from "./routingSettings.ts";
import type { HostStatus, RoutedEvent, RoutedSummary } from "./wireTypes.ts";
import type { HostConfig } from "./hostAddress.ts";
import { argsToHost, eventFromHost, resultFromHost, summaryFromHost } from "./hostIds.ts";
import { effortHome } from "./paths.ts";
import { BadRequest } from "./badRequest.ts";
import { HostUnavailable } from "./engineAvailability.ts";
import { NotFoundError } from "./notFound.ts";
import { privateProjectMethods } from "./privateProjectPeer.ts";

type PasswordStore = { read(): Record<string, string>; save(all: Record<string, string>): Promise<void> };

/** Marks a request as another Effort's, not a browser's: the bridge answers it for its own host only (no chains, no loops). */
export const VIA_HEADER = "x-effort-via";

/**
 * Before a connection is saved: a host that answers and asks for a password must accept the one given. A host that
 * does not answer is saved as it is (it may be asleep); its row says so.
 */
export async function checkPassword(name: string, url: string, password: string | undefined, get: typeof fetch) {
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
  if (password === undefined) throw new Error(`${askedForPassword(name)} On it, \`rex-effort serve --password show\` prints it.`);
  if (Array.isArray(info.methods) && info.methods.length === 0) throw new Error(`${name} did not accept that password.`);
}

/** Connections' passwords in one file only its owner can read, beside burst.json (never in it: settings are shown). */
export function hostPasswords(file = join(effortHome(), "host-passwords.json")): PasswordStore & {
  readStrict(): Record<string, string>;
} {
  const available = () => legacyConnectionsAvailable(dirname(file));
  function readStrict() {
    if (!available()) throw Error("Connections belong to the private local owner.");
    let value: unknown;
    try {
      value = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new Error("Could not read saved connection passwords.");
    }
    if (!value || typeof value !== "object" || Array.isArray(value)
        || Object.values(value).some(password => typeof password !== "string")) {
      throw new Error("Could not read saved connection passwords.");
    }
    return value as Record<string, string>;
  }

  return {
    readStrict,
    read() {
      if (!available()) return {};
      try {
        const all = JSON.parse(readFileSync(file, "utf8")) as unknown;
        return all && typeof all === "object" && !Array.isArray(all)
          ? Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
      } catch {
        return {};
      }
    },
    async save(all) {
      if (!available()) throw Error("Connections belong to the private local owner.");
      await mkdir(join(file, ".."), { recursive: true });
      await writeFile(`${file}.tmp`, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    },
  };
}

// Asked often and answered from the host's memory: a host that does not answer one within this is not answering.
const QUICK = new Set(["portfolio", "board", "transcriptSlice", "capture", "live", "session", "commands", "models", "favorites", "setupStatus", "poll", "archived"]);
const QUICK_MS = 20_000;
const SLOW_MS = 180_000; // a burst, a switch, a sweep: a CLI run on the host
const SILENT_MS = 70_000; // the stream pings every 25 s
const RETRY_MS = [1000, 2000, 5000, 10_000, 30_000];

export interface ConnectionOptions {
  emit: (event: RoutedEvent) => void;
  version: string;
  stateDir?: string; // where the last portfolio is kept; none: not kept
  fetch?: typeof fetch;
  retryMs?: readonly number[];
  fork?: { timeoutMs: number; dispatcher: object };
  /** A public client can restrict transport rewriting to the method's known identities. */
  forwardArgs?(method: string, args: readonly unknown[], host: string): unknown[];
  /** Report a missing or incomplete reply after HTTP dispatch. */
  preserveUncertainty?: boolean;
  /** Strings such as a standalone terminal screen can be forwarded unmodified. */
  forwardResult?(method: string, result: unknown, host: string): unknown;
  /** The host's bridge password, when one is saved for this connection. */
  password?: string;
}

/** The host refused the password, or asks for one this connection has not got. */
class Locked extends Error {}

// A locked connection's status says what the host answered, and nothing about where to fix it: each client's
// Connections page names its own control (a browser has none). A failed call has no page around it, so it also says
// where the password is kept.
const askedForPassword = (name: string) => `${name} asks for its bridge password.`;
const refusedPassword = (name: string) => `${name} did not accept the saved password.`;
const PASSWORD_HOME = "A connection's password is set in the Effort desktop app, in Settings → Connections.";

export class PeerReplyUncertain extends Error {}

class PeerRunUnavailable extends Error {
  readonly code = "peer_run_unavailable_before_dispatch";
}

class PeerProjectUnavailable extends Error {
  readonly code = "peer_project_unavailable_before_dispatch";
}

export class HostConnection {
  readonly name: string;
  readonly url: string;
  private state: HostStatus["state"] = "connecting";
  private version: string | null = null;
  private error: string | null = null;
  private at: string | null = null;
  private rows: RoutedSummary[] | null = null; // named for this app
  private methods: Set<string> | null = null;
  private settingsWrites: "scoped" | undefined; // as the host last said; kept while it is away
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
    return { name: this.name, url: this.url, state: this.state, version: this.version, error: this.error, efforts: this.rows?.length ?? 0, at: this.at, password: this.opts.password !== undefined,
      ...(this.settingsWrites ? { settingsWrites: this.settingsWrites } : {}) };
  }
  get advertisedMethods(): ReadonlySet<string> | null {
    return this.methods;
  }
  get password() {
    return this.opts.password;
  }
  /** What every request to the host carries: that it comes from another Effort, and the password when there is one. */
  private get headers(): Record<string, string> {
    return { [VIA_HEADER]: "1", ...(this.opts.password !== undefined ? { authorization: `Bearer ${this.opts.password}` } : {}) };
  }

  /** The host's portfolio as last read; while it is not reachable, no session is live, and one that was says `away`. */
  get summaries(): RoutedSummary[] {
    if (!this.rows) return [];
    return this.state === "up" || this.state === "outdated" ? this.rows : this.rows.map((row) => (row.live ? { ...row, live: false, away: true } : row));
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
        const saved = JSON.parse(await readFile(file, "utf8")) as { at?: string; summaries?: RoutedSummary[] };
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
      // A prior connection's private project advertisement must never authorize a new endpoint.
      for (const method of privateProjectMethods) this.methods?.delete(method);
      const info = await this.fetch(`${this.url}/bridge/info`, { headers, signal: AbortSignal.any([stream.signal, AbortSignal.timeout(QUICK_MS)]) });
      let legacyBoards = true;
      if (info.ok) {
        const { version, methods, auth, boardRevisions, settingsWrites } = (await info.json()) as {
          version?: string; methods?: string[]; auth?: boolean; boardRevisions?: boolean; settingsWrites?: unknown;
        };
        legacyBoards = boardRevisions !== true;
        // The host applies its own settings policy to what this app forwards, so the UI asks the host's (EFT-285).
        this.settingsWrites = settingsWrites === "scoped" ? "scoped" : undefined;
        this.version = typeof version === "string" ? version : null;
        // A host that asks for a password lists no methods until the request carries the right one.
        if (auth && Array.isArray(methods) && methods.length === 0)
          throw new Locked(this.opts.password === undefined ? askedForPassword(this.name) : refusedPassword(this.name));
        this.methods = Array.isArray(methods) ? new Set(methods) : null;
        const privateDiscovery = auth === true && !!this.opts.password && !info.redirected
          && (!info.url || new URL(info.url).origin === new URL(this.url).origin)
          && privateProjectMethods.every(method => this.methods?.has(method));
        if (!privateDiscovery)
          for (const method of privateProjectMethods) this.methods?.delete(method);
      } else {
        // A bridge from before /bridge/info: its method list is all it says about itself.
        const list = await this.fetch(`${this.url}/bridge`, { headers, signal: AbortSignal.any([stream.signal, AbortSignal.timeout(QUICK_MS)]) });
        if (!list.ok) throw new Error(`no Effort bridge at ${this.url} (HTTP ${list.status})`);
        this.methods = new Set((await list.json()) as string[]);
        // Only the authenticated modern owner discovery can advertise these private operations.
        for (const method of privateProjectMethods) this.methods.delete(method);
        this.version = null;
        this.settingsWrites = undefined;
      }
      const res = await this.fetch(`${this.url}/bridge/events`, { headers: { ...headers, accept: "text/event-stream" }, signal: stream.signal });
      if (this.stopped) return;
      if (res.status === 401) throw new Locked(refusedPassword(this.name));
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
    let event: RoutedEvent;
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
          const raw = (await this.request("portfolio", [])) as RoutedSummary[] | null;
          if (this.stopped) return;
          if (!Array.isArray(raw)) continue; // its engine is starting: its own change event follows
          this.rows = raw.map((row) => summaryFromHost(row, this.name));
          const now = new Date();
          // Clients tell one read from the next by this time, so two in one millisecond must differ.
          if (now.toISOString() === this.at) now.setMilliseconds(now.getMilliseconds() + 1);
          this.at = now.toISOString();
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
    const receiptRun = method === "runReceipt";
    const privateProject = privateProjectMethods.some(name => name === method);
    const projectLead = method === "privateProjectLeadOpen";
    if (privateProject && (!this.opts.password || !this.methods?.has(method)))
      throw new PeerProjectUnavailable("The authenticated peer does not advertise private project provisioning.");
    if (receiptRun && !this.methods?.has(method))
      throw new PeerRunUnavailable(this.name + " does not advertise Run receipts. Update Effort there or wait for the connection.");
    if (this.methods && !this.methods.has(method))
      throw new Error(`${this.name} runs Effort ${this.version ?? "from before 0.2"}, which has no ${method}. Update Effort there.`);
    let res: Response;
    const fork = method === "checkoutAction" && args[1] === "fork";
    const timeoutOptions = fork ? this.opts.fork : undefined;
    // The SDK's owner lead workflow has a longer receipt deadline than ordinary peer calls.
    // Import only for this method so standalone gateway consumers can use the ordinary transport.
    const timeoutMs = projectLead ? (await import("@effort/client-ts")).PROVISIONING_REPLY_TIMEOUT_MS + 5_000
      : QUICK.has(method) ? QUICK_MS : SLOW_MS;
    try {
      res = await this.fetch(`${this.url}/bridge/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...this.headers },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(timeoutOptions?.timeoutMs ?? timeoutMs),
        ...(receiptRun || privateProject ? { redirect: "error" as const } : {}),
        ...(timeoutOptions ? { dispatcher: timeoutOptions.dispatcher } : {}),
      });
    } catch (e) {
      const cause = (e as { cause?: { code?: string } }).cause;
      const message = `${this.name} did not answer ${method}: ${(e as Error).name === "TimeoutError" ? "timed out" : cause?.code || (e as Error).message}`;
      if (receiptRun) throw new PeerReplyUncertain(message + ". Check the Board before trying again.", { cause: e });
      if (privateProject || this.opts.preserveUncertainty) throw new PeerReplyUncertain(message, { cause: e });
      // No answer from the host is the host being away, answered 503 with its cause, not a failed request.
      throw new HostUnavailable((e as Error).name === "TimeoutError" ? "unresponsive" : "unreachable", { message, cause: e });
    }
    if (res.status === 401) {
      // Its password changed under an open connection: say so now, and let the connection find out the rest.
      this.stream?.abort(new Locked(refusedPassword(this.name)));
      const message = `${refusedPassword(this.name)} ${PASSWORD_HOME}`;
      if (receiptRun) throw new PeerRunUnavailable(message);
      throw new Error(message);
    }
    if (privateProject && (res.redirected || res.ok && res.status !== 200))
      throw new PeerReplyUncertain("The owner did not return a complete private project reply.");
    if (res.status === 202) return null;
    const out = (await res.json().catch(error => {
      if (res.ok && receiptRun) throw new PeerReplyUncertain(this.name + " did not return a Run receipt. Check the Board before trying again.", { cause: error });
      if (res.ok && (privateProject || this.opts.preserveUncertainty)) throw new PeerReplyUncertain(`${this.name} did not return a complete ${method} reply.`, { cause: error });
      return null;
    })) as { error?: string; code?: unknown } | null;
    if (!res.ok) {
      const message = out?.error ?? `${this.name}: ${method} answered HTTP ${res.status}`;
      if (receiptRun && res.status >= 500)
        throw new PeerReplyUncertain(message + " Check the Board before trying again.");
      if (projectLead && res.status >= 500)
        throw new PeerReplyUncertain("The owner did not confirm the project lead launch. Look up its original receipt.");
      // The host's own verdict on the request stays what it was, so this host answers it the same way, not 500.
      if (res.status === 400 && out?.code === "invalid_request") throw new BadRequest(message);
      if (res.status === 404 && out?.code === "not_found") throw new NotFoundError(message);
      throw new Error(message);
    }
    if (privateProject && (out === null ? method !== "privateProvisioningLookup" : typeof out !== "object" || Array.isArray(out)))
      throw new PeerReplyUncertain("The owner did not return the private project result.");
    return out;
  }

  /** One bridge call on the host: `args` and the answer are named for this app. */
  async call(method: string, args: readonly unknown[]): Promise<unknown> {
    if (this.state === "down" || this.state === "locked") {
      const reason = this.error ?? `${this.name} is not reachable`;
      const message = this.state === "locked" ? `${reason} ${PASSWORD_HOME}` : reason;
      if (method === "runReceipt") throw new PeerRunUnavailable(message);
      // A host that is down is away (503); one that wants its password answered, so its refusal stays as it is.
      if (this.state === "locked") throw new Error(message);
      throw new HostUnavailable("unreachable", { message });
    }
    const forwarded = (this.opts.forwardArgs ?? argsToHost)(method, args, this.name);
    const result = await this.request(method, forwarded);
    return (this.opts.forwardResult ?? resultFromHost)(method, result, this.name);
  }
}

