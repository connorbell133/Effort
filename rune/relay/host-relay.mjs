// One configured host as a Rune relay: engine wire frames on stdio, carried by the gateway's own
// HostConnection (authentication, reconnect, uncertain replies). Nothing listens and nothing is replayed.
// Usage: node host-relay.mjs <@effort/gateway directory> <host name> [desktop version]
// A provisioned home requires the additional selector: --committed <owner ID> <revision>.
import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

/** How long a refused password, or a removed connection, is left before both are read again. */
const REREAD_MS = 30_000;
const ARCHIVE_REPORT = "archived.report";

// Rune's operation → the bridge method and arguments the desktop uses for it.
const OPERATIONS = {
  portfolio: ["portfolio", () => []],
  board: ["board", p => [p.effort]],
  "transcript.slice": ["transcriptSlice", p => [p.block, p.query ?? {}]],
  screen: ["capture", p => [p.block]],
  "block.diff": ["diff", p => [p.effort, p.block, p.recorded === true]],
  "block.send": ["send", p => [p.effort, p.block, p.text]],
  archived: ["archived", p => [p.effort]],
  // Read only: the effort's own rows, never the global ones, and no settings write is mapped.
  settings: ["settings", p => [p.effort]],
};

// File destinations stay on the configured owner. Both desktop methods must be explicit
// capabilities before this private relay offers lookup or preview.
const LIVE_FILE_METHODS = { "file.find": "findFiles", "file.read": "readFile" };
const filePath = value => typeof value === "string" && value.length > 0 && value.length <= 4096 && !value.includes("\0");

function liveFileArgs(op, params) {
  const { effort, block, path, paths } = params ?? {};
  if (typeof effort !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(effort)
    || typeof block !== "string" || !/^block:[\w-]{1,64}$/.test(block)) return null;
  if (op === "file.find") {
    return Array.isArray(paths) && paths.length > 0 && paths.length <= 200 && paths.every(filePath)
      ? [effort, block, paths] : null;
  }
  return filePath(path) ? [effort, block, path] : null;
}

// A delivered send is exactly HTTP 200 with a `null` body, on every release's bridge. The connection also
// answers null for a 202 ("not loaded yet") and drops the body, so anything else is refused here, as lost.
const confirmingSends = get => async (url, init) => {
  const response = await get(url, init);
  if (!String(url).endsWith("/bridge/send") || !response.ok) return response;
  if (response.status === 200 && (await response.clone().text()).trim() === "null") return response;
  throw Error("unconfirmed send");
};

export function relay({ config, password, version = "", HostConnection, bare, input, output, exit, log = () => {}, options = {},
  connect = (route, peer) => new HostConnection(route, peer) }) {
  const write = frame => output.write(JSON.stringify(frame) + "\n");
  if (!config) {
    write({ connectionStatus: { state: "invalid" } });
    return setTimeout(exit, REREAD_MS);
  }
  const watched = new Map(); // block → effort, for live conversations asked for
  let greeted = false;
  let logged = "";
  let locked;
  let done = false;
  let reported;

  function reportStatus(force = false) {
    const status = connection.status;
    // The private relay frame carries only display data. Never pass gateway error text or
    // arbitrary version strings from an HTTP peer to the inspector.
    const safe = text => typeof text === "string" && (!password || !text.includes(password));
    const address = connection.url ?? config.url;
    const state = status.state === "outdated" && !version ? "up" : status.state;
    const frame = JSON.stringify({ connectionStatus: {
      state: ["up", "outdated"].includes(state) && !status.at ? "connecting" : state,
      url: safe(address) ? address : null,
      version: safe(status.version) && /^\d{1,10}\.\d{1,10}\.\d{1,10}(?:-(?:rc|beta|alpha)\.\d{1,10})?$/.test(status.version) ? status.version : null,
      efforts: status.at ? status.efforts : null,
    } });
    if (force || frame !== reported) output.write((reported = frame) + "\n");
  }

  const stop = () => {
    if (done) return;
    done = true;
    clearTimeout(locked);
    connection.stop();
    exit();
  };

  const connection = connect(config, {
    ...options,
    fetch: confirmingSends(options.fetch ?? fetch),
    version,
    password,
    preserveUncertainty: true,
    // Rune binds the host itself, so ids travel as the owner knows them.
    forwardArgs: (_method, args) => [...args],
    forwardResult: (_method, result) => result,
    emit(event) {
      if (done) return;
      reportStatus();
      const { state, at } = connection.status;
      // The status's own text can quote the peer's reply or a header, so only the state is logged.
      if (state !== logged) log(`${config.name}: ${(logged = state)}`);
      const up = state === "up" || state === "outdated";
      if (!greeted) {
        if (state === "locked") locked ??= setTimeout(stop, REREAD_MS);
        // Not before the host has answered a portfolio: Rune reads it once, as soon as it is greeted.
        if (up && at) {
          greeted = true;
          write({ version: 1, engine: "typescript", link: "up" });
        }
        return;
      }
      // Ending is how Rune learns the host is gone: its reads are dropped and its writes unconfirmed.
      if (!up) return stop();
      const id = value => bare(value, config.name);
      if (event.patch) {
        const effort = event.patch.effort ?? event.patch.summary?.name;
        // shortcut: a patch only says "read this Board again"; forward its fields if the reads cost too much.
        if (effort) write({ patch: { effort: id(effort) } });
        return;
      }
      if (event.effort) write({ patch: { effort: id(event.effort) } });
      const effort = event.block && watched.get(id(event.block));
      if (effort) write({ version: 1, event: { event: "transcript.changed", effort, block: id(event.block) } });
    },
  });

  const offersLiveFiles = () => connection.methods?.has("findFiles") && connection.methods.has("readFile");
  const offersReport = () => connection.methods?.has("archived") && connection.methods.has("readFile");

  async function answer({ id, op, params = {}, archiveTranscript = false }) {
    if (op === "ping") {
      // Only what this host's bridge lists, as the desktop checks before a call. A bridge too old to list is not limited.
      const offered = Object.keys(OPERATIONS).filter(name => connection.methods?.has(OPERATIONS[name][0]) ?? true);
      if (offersReport()) offered.push(ARCHIVE_REPORT);
      if (offersLiveFiles()) offered.push(...Object.keys(LIVE_FILE_METHODS));
      return write({ id, result: { runtime: "typescript", archiveTranscriptScope: true, protocol: { version: 1, operations: offered } } });
    }
    const refuse = (code, error) => write({ version: 1, id, code, error });
    if (Object.hasOwn(LIVE_FILE_METHODS, op)) {
      if (!offersLiveFiles()) return refuse("unsupported_operation", "This owner does not offer live File reads.");
      const args = liveFileArgs(op, params);
      if (!args) return refuse("invalid_request", "An exact conversation and file path are required.");
      try {
        const result = await connection.call(LIVE_FILE_METHODS[op], args);
        if (done || !offersLiveFiles() || result === null) return refuse("unavailable", "The file is unavailable.");
        return write({ version: 1, id, result });
      } catch {
        return refuse("unavailable", "The file is unavailable.");
      }
    }
    if (op === ARCHIVE_REPORT) {
      if (!offersReport()) return refuse("unsupported_operation", "This owner does not offer archived report reads.");
      const { effort, block, path } = params ?? {};
      if (typeof effort !== "string" || !effort || typeof block !== "string" || !/^block:[\w-]{1,64}$/.test(block)
        || typeof path !== "string" || !path || path.length > 4096 || path.includes("\0")) {
        return refuse("invalid_request", "An exact archived report selection is required.");
      }
      try {
        // The recorded path is opaque. Verify it against the current owning archive before
        // using the desktop reader, which resolves roots and authorizes real paths itself.
        const rows = await connection.call("archived", [effort]);
        const matching = Array.isArray(rows) ? rows.filter(row => row?.id === block) : [];
        if (done || !offersReport() || matching.length !== 1 || matching[0].report !== path) {
          return refuse("unavailable", "The archived report selection is unavailable.");
        }
        const result = await connection.call("readFile", [effort, block, path]);
        if (result == null) return refuse("unavailable", "The archived report is unavailable.");
        // The archived report viewer shows text; keep image bytes off the private pipe.
        const report = result.kind === "image" ? { kind: result.kind, path: result.path } : result;
        return write({ version: 1, id, result: report });
      } catch {
        return refuse("unavailable", "The archived report is unavailable.");
      }
    }
    if (!Object.hasOwn(OPERATIONS, op)) return refuse("unsupported_operation", `${config.name} is not asked for ${op}.`);
    const [method, args] = OPERATIONS[op];
    // Archive selection has no live watch and uses the existing exact owner overload.
    // This flag and its ping capability belong only to Rune's private peer relay frames.
    const archived = op === "transcript.slice" && archiveTranscript === true;
    if (op === "transcript.slice" && !archived) watched.set(params.block, params.effort);
    try {
      const result = await connection.call(method, archived
        ? [{ effort: params.effort, block: params.block }, params.query ?? {}]
        : args(params));
      if (op === "block.send") return write({ version: 1, id, result: { status: "delivered" } });
      if (result === null) return refuse("unavailable", `${config.name} is still starting.`);
      // The bridge answers the renderer's BlockDiff; the engine's operation wraps it.
      write({ version: 1, id, result: op === "block.diff" ? { status: "ready", diff: result } : result });
    } catch (error) {
      // Only a request the host rejected as invalid is known not to have run; a send that failed any other way may have.
      const code = error?.name === "BadRequest" ? "invalid_request" : "host_failed";
      log(`${config.name}: ${op} failed (${code})`);
      refuse(code, `${config.name} did not confirm ${op}.`);
    }
  }

  createInterface({ input })
    .on("line", line => {
      let frame;
      try {
        frame = JSON.parse(line);
      } catch {
        return;
      }
      // Check again re-reads the current observation, as the renderer's hosts handler does.
      // This does not interrupt the peer's connection, retry schedule or in-flight commands.
      if (frame?.connectionCheck === true) reportStatus(true);
      else void answer(frame ?? {});
    })
    .on("close", stop);
  reportStatus();
  void connection.start();
}

function legacyAllowed(available) {
  if (typeof available === "function") return available();
  // A newer relay can run with an older installed gateway. That gateway cannot recognize the
  // authority switch itself, so decline before it reads either legacy file.
  const configured = process.env.REX_EFFORT_HOME ?? "~/.rex-effort";
  const home = configured === "~" ? homedir()
    : configured.startsWith("~/") ? join(homedir(), configured.slice(2)) : configured;
  return !lstatSync(join(home, "host-connections.v1.json"), { throwIfNoEntry: false });
}

async function main([gateway, name, version, ...committed]) {
  const load = file => import(pathToFileURL(join(resolve(gateway), "dist", file)).href);
  const [gatewayNode, { parseHosts, bare }] = await Promise.all([load("node.js"), load("index.js")]);
  const { HostConnection, hostPasswords, readRoutingSettings, legacyConnectionsAvailable, openCommittedConnection } = gatewayNode;
  const io = {
    version, bare, input: process.stdin, output: process.stdout,
    exit: () => process.exit(0),
    log: message => console.error(message),
  };
  if (committed.length) {
    const [flag, ownerId, rawRevision] = committed;
    const revision = Number(rawRevision);
    try {
      if (flag !== "--committed" || committed.length !== 3 || !/^[1-9][0-9]*$/.test(rawRevision)
          || !Number.isSafeInteger(revision) || typeof openCommittedConnection !== "function") throw Error();
      relay({
        ...io,
        config: { name },
        connect: (_route, options) => openCommittedConnection({ ownerId, name, revision }, options),
      });
    } catch {
      // A mismatched selection or an older gateway must never fall back to legacy credentials.
      relay({ ...io, config: null });
    }
    return;
  }
  let config;
  try {
    if (!legacyAllowed(legacyConnectionsAvailable)) return relay({ ...io, config: null });
    config = parseHosts(readRoutingSettings().hosts).find(host => host.name === name);
  } catch {
    // A malformed settings file can make the parser quote its contents.
    console.error("Could not read saved connections.");
    return relay({ ...io, config: null });
  }
  relay({
    config,
    password: hostPasswords().read()[name],
    ...io,
    HostConnection,
  });
}

// Node names the module by its real path, and argv by the one it was started with.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
