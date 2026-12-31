// One configured host as a Rune relay: engine wire frames on stdio, carried by the gateway's own
// HostConnection (authentication, reconnect, uncertain replies). Nothing listens and nothing is replayed.
// Usage: node host-relay.mjs <@effort/gateway directory> <host name> [desktop version]
// A provisioned home requires the additional selector: --committed <owner ID> <revision>.
import { lstatSync, realpathSync } from "node:fs";
import { projectCall, projectOperations, projectOwner, projectPath } from "./peer-project.mjs";
import { homedir } from "node:os";
import { join, posix, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

/** How long a refused password, or a removed connection, is left before both are read again. */
const REREAD_MS = 30_000;
const ARCHIVE_REPORT = "archived.report";

// Rune's operation → the bridge method and arguments the desktop uses for it, and the other method it cannot do without.
const OPERATIONS = {
  portfolio: ["portfolio", () => []],
  board: ["board", p => [p.effort]],
  "transcript.slice": ["transcriptSlice", p => [p.block, p.query ?? {}]],
  screen: ["capture", p => [p.block]],
  "block.diff": ["diff", p => [p.effort, p.block, p.recorded === true]],
  "block.send": ["send", p => [p.effort, p.block, p.text]],
  archived: ["archived", p => [p.effort]],
  // The effort's own rows, never the global ones.
  settings: ["settings", p => [p.effort]],
  "settings.set": ["configSet", p => [p.scope.effort, p.key, p.value], "settings"],
  "settings.unset": ["configUnset", p => [p.scope.effort, p.key], "settings"],
  "terminal.live": ["live", p => [p.block]],
  "terminal.approve": ["approve", p => [p.effort, p.block, p.approvalId, p.decision]],
  "verdict.accept": ["reviewAction", p => verdictArgs("verdict.accept", p)],
  "verdict.reject": ["reviewAction", p => verdictArgs("verdict.reject", p)],
  profiles: ["profiles", p => [p.effort]],
  "burst.check": ["burstCheck", ({ effort, ...options }) => [effort, options]],
  "burst.create": ["burst", ({ effort, ...options }) => [effort, options], "operationLookup"],
  "operation.lookup": ["operationLookup", p => [p.effort, p.requestId]],
  "upkeep.preview": ["upkeepPreview", p => [p.effort, p.action, p.skip ?? [], ...oneBlock(p)]],
  "upkeep.apply": ["upkeepApply", p => [p.effort, p.action, p.expected, p.skip ?? [], ...oneBlock(p)]],
  "harness.commands": ["commands", p => [p.block, p.harness]],
  "harness.models": ["models", p => [p.block, p.harness]],
};
const UPKEEP = ["upkeep.preview", "upkeep.apply"];
const SETTING_WRITES = ["settings.set", "settings.unset"];
// `null` is these operations' own answer: no receipt, no model list.
const NULLABLE = ["operation.lookup", "harness.models"];
// What a bridge too old to list its methods is still asked. Anything else is offered only where the bridge lists it.
const UNLISTED = ["portfolio", "board", "transcript.slice", "screen", "block.diff", "block.send", "archived", "settings"];

const oneBlock = p => p.block === undefined ? [] : [p.block];

/** Why these parameters are not sent, if the bridge call would ask for something other than they do. */
function misread(op, p) {
  if (UPKEEP.includes(op)) {
    // Dropping either field would widen the request from one worker to every finished one.
    if (p.finishedOnly !== undefined || (p.block !== undefined || p.exactBlock !== undefined)
        && (p.action !== "retire" || p.exactBlock !== true || !BLOCK.test(p.block))) return "An exact upkeep selection is required.";
  }
  if (SETTING_WRITES.includes(op) && (p.scope?.kind !== "effort" || typeof p.scope.effort !== "string" || !p.scope.effort))
    return "Change global settings on the host itself.";
}

// The owner's desktop names itself as the reviewer and rechecks this exact report against its own state.
const verdictArgs = (op, { effort, block, text, expectedRound, expectedCheckout, expectedDone }) =>
  [effort, { op, block, text, expectedRound, expectedCheckout, expectedDone }];
const VERDICTS = ["verdict.accept", "verdict.reject"];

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

// Private Rune relay capability. The owner already exposes the desktop method "folders".
const DESKTOP_FOLDERS = "desktop.folders";

function folderPath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.includes("\0")) return undefined;
  return posix.resolve(value);
}

function fields(value, names) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}

function folderResult(value, requested, password) {
  if (!fields(value, ["path", "parent", "home", "repo", "folders"])) return null;
  const { path, parent, home, repo, folders } = value;
  if (!path || folderPath(path) !== path || !home || folderPath(home) !== home
    || path !== (requested ?? home) || parent !== (path === "/" ? null : posix.dirname(path))
    || typeof repo !== "boolean" || !Array.isArray(folders)) return null;
  const found = new Set();
  const safe = text => !password || !text?.includes(password);
  if (![path, parent, home].every(safe)) return null;
  for (const child of folders) {
    if (!fields(child, ["name", "path", "repo"])
      || typeof child.name !== "string" || !child.name || child.name.startsWith(".")
      || child.name.includes("/") || child.name.includes("\0")
      || child.path !== posix.join(path, child.name) || typeof child.repo !== "boolean"
      || found.has(child.path) || !safe(child.path) || !safe(child.name)) return null;
    found.add(child.path);
  }
  return value;
}

// A delivered send is exactly HTTP 200 with a `null` body, on every release's bridge. The connection also
// answers null for a 202 ("not loaded yet") and drops the body, so anything else is refused here, as lost.
// A saved setting is answered the same way.
// An owner's own error to a write, or to a read that explains one, travels as the cause, apart from the connection's
// words for a lost reply. Neither is ever carried on to wherever a redirect points: another server's "no receipt"
// would offer a launch again.
const EXPLAINED = ["send", "approve", "reviewAction", "burst", "upkeepApply", "configSet", "configUnset", "burstCheck", "operationLookup", "upkeepPreview"];
const confirmingSends = get => async (url, init) => {
  const method = /\/bridge\/(\w+)$/.exec(String(url))?.[1];
  const response = await get(url, EXPLAINED.includes(method) ? { ...init, redirect: "error" } : init);
  if (response.status === 500 && EXPLAINED.includes(method)) {
    const said = (await response.clone().json().catch(() => null))?.error;
    if (typeof said === "string") throw Object.assign(Error("The owner answered with an error."), { said });
  }
  // Their `null` is an answer, so a 202's must not pass for it.
  if (response.status === 202 && ["operationLookup", "models"].includes(method)) throw Error("not loaded yet");
  if (!["send", "approve", "configSet", "configUnset"].includes(method) || !response.ok) return response;
  if (response.status === 200 && (await response.clone().text()).trim() === "null") return response;
  throw Error("unconfirmed write");
};

const BLOCK = /^block:[\w-]{1,64}$/;
/** `value` with the ids its owner wrote: the reverse of the gateway's `eventFromHost` (hostIds.ts), names excepted. */
function ownIds(value, host) {
  if (typeof value === "string") {
    const suffix = `@${host}`;
    if (value.endsWith(suffix) && BLOCK.test(value.slice(0, -suffix.length))) return value.slice(0, -suffix.length);
    const key = `[${JSON.stringify(host)},`;
    return value.startsWith(key) ? `["local",${value.slice(key.length)}` : value;
  }
  if (Array.isArray(value)) return value.map(item => ownIds(item, host));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [
    ownIds(key, host),
    key === "host" && item === host ? "local"
      : key === "effort" && typeof item === "string" && !("model" in value) && item.endsWith(`@${host}`) ? item.slice(0, -host.length - 1)
      : ownIds(item, host),
  ]));
}

export function relay({ config, password, selector, version = "", HostConnection, bare, input, output, exit, log = () => {}, options = {},
  connect = (route, peer) => new HostConnection(route, peer), committed = false, folderRouteCurrent = () => true }) {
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

  // The connection says the list changed both when its host does and once it has read it: `at` moves with the read.
  let listedAt;
  const listChanged = () => {
    const { at } = connection.status;
    if (at === listedAt) return;
    listedAt = at;
    write({ version: 1, event: { event: "portfolio.changed" } });
  };

  let ownerAdvertised = false;
  let authenticatedDiscovery = false;
  let exactUpkeep = false; // the bridge takes the one block an upkeep is for; an older one would ignore it
  const offers = name => {
    const [method, , also] = OPERATIONS[name];
    if (!connection.methods) return UNLISTED.includes(name);
    return connection.methods.has(method) && (!also || connection.methods.has(also));
  };
  function currentProjectOwner() {
    if (!authenticatedDiscovery || !offersFolders()) return;
    try {
      if (folderRouteCurrent()) return projectOwner(connection, selector);
    } catch { /* The owner configuration is no longer readable. */ }
  }
  const get = confirmingSends(options.fetch ?? fetch);
  const ownerOrigin = config.url ? new URL(config.url).origin : null;
  const boundFetch = async (url, init) => {
    const target = new URL(String(url));
    const project = projectPath(target.pathname);
    const discovery = target.pathname === "/bridge/info" || target.pathname === "/bridge";
    const authenticated = () => {
      const headers = new Headers(init?.headers);
      return headers.get("x-effort-via") === "1" && /^Bearer .+/.test(headers.get("authorization"));
    };
    if (project && (!authenticated() || !currentProjectOwner() || target.origin !== new URL(connection.url).origin))
      throw Error("The project owner changed.");
    if (project || target.pathname === "/bridge/folders") {
      if ((ownerOrigin && target.origin !== ownerOrigin) || !folderRouteCurrent())
        throw Error("The folder owner changed.");
      const response = await get(url, { ...init, redirect: "error" });
      if (response.redirected || (project && response.status !== 200))
        throw Object.assign(Error("Unconfirmed peer response."), { answered: !response.redirected && response.status === 500 });
      return response;
    }
    const response = await get(url, init);
    if (discovery) {
      // Preserve discovery for the other legacy operations. Only use folder advertisements
      // delivered without a redirect from the actual bound endpoint.
      ownerAdvertised = response.ok && !response.redirected
        && (!ownerOrigin || target.origin === ownerOrigin);
      // Installed gateway versions predating the private methods may still return a
      // legacy method list. Only direct authenticated modern discovery can grant access.
      const info = response.ok && target.pathname === "/bridge/info" ? await response.clone().json().catch(() => null) : null;
      exactUpkeep = info?.exactUpkeep === true;
      authenticatedDiscovery = ownerAdvertised && target.pathname === "/bridge/info"
        && authenticated() && target.origin === new URL(connection.url).origin
        && info?.auth === true;
    }
    return response;
  };
  const connection = connect(config, {
    ...options,
    fetch: boundFetch,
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
          listedAt = at;
          write({ version: 1, engine: "typescript", link: "up" });
        }
        return;
      }
      // Ending is how Rune learns the host is gone: its reads are dropped and its writes unconfirmed.
      if (!up) return stop();
      const id = value => bare(value, config.name);
      if (event.patch) {
        // Whole, revision included: a Board's patches keep it current, and one that only said "read this again"
        // would never settle for a plain session, whose every read publishes a patch.
        const { effort, summary, home } = event.patch;
        const patch = ownIds(event.patch, config.name);
        if (effort) patch.effort = id(effort);
        if (home) patch.home.name = id(home.name);
        if (summary) patch.summary.name = id(summary.name);
        write({ patch });
        return;
      }
      // The connection has just read this host's list again: a session came, went or was renamed there.
      if (event.portfolio) listChanged();
      if (event.config) write({ version: 1, event: { event: "effort.config_changed" } });
      if (event.effort) write({ patch: { effort: id(event.effort) } });
      const effort = event.block && watched.get(id(event.block));
      if (effort) write({ version: 1, event: { event: "transcript.changed", effort, block: id(event.block) } });
    },
  });

  // The existing owner read is private to the exact committed peer subprocess.
  const setupSupported = () => committed && connection.methods?.has("setupStatus") === true;
  function setupRows(snapshot) {
    const items = snapshot?.items;
    if (!Array.isArray(items) || items.length > 64) throw Error("invalid setup rows");
    const seen = new Set();
    return { items: items.map(item => {
      const bounded = (value, limit) => typeof value === "string" && value.length > 0 && value.length <= limit;
      if (!item || !bounded(item.id, 64) || !/^[a-z0-9-]+$/.test(item.id) || seen.has(item.id)
          || !bounded(item.label, 256) || !bounded(item.detail, 2048) || typeof item.required !== "boolean"
          || !["ready", "missing", "attention", "unknown", "optional"].includes(item.state)
          || (item.evidence !== undefined && !bounded(item.evidence, 512))) throw Error("invalid setup row");
      seen.add(item.id);
      const { id, label, state, detail, required, evidence } = item;
      return { id, label, state, detail, required, ...(evidence === undefined ? {} : { evidence }) };
    }) };
  }

  const offersLiveFiles = () => connection.methods?.has("findFiles") && connection.methods.has("readFile");

  function offersFolders() {
    return greeted && !done && ownerAdvertised
      && (connection.status.state === "up" || connection.status.state === "outdated")
      && connection.methods?.has("folders") === true;
  }

  async function readFolders(id, params) {
    const refuse = code => write({ version: 1, id, code, error: "The selected host did not return a folder listing." });
    if (!offersFolders()) return refuse("unsupported_operation");
    if (!fields(params, ["path"])) return refuse("invalid_request");
    const path = params.path === null ? null : folderPath(params.path);
    if (path === undefined) return refuse("invalid_request");
    try {
      if (!folderRouteCurrent()) return refuse("unavailable");
      const result = await connection.call("folders", [path]);
      if (done) return;
      if (!offersFolders() || !folderRouteCurrent()) return refuse("unavailable");
      const listing = folderResult(result, path, password);
      if (!listing) return refuse("invalid_reply");
      write({ version: 1, id, result: listing });
    } catch {
      if (!done) refuse("host_failed");
    }
  }

  const offersReport = () => connection.methods?.has("archived") && connection.methods.has("readFile");

  async function answer({ id, op, params = {}, archiveTranscript = false }) {
    if (op === "ping") {
      // Only what this host's bridge lists, as the desktop checks before a call: an older one would fail it after the press.
      const offered = Object.keys(OPERATIONS).filter(offers);
      if (offersFolders()) offered.push(DESKTOP_FOLDERS);
      if (offersReport()) offered.push(ARCHIVE_REPORT);
      if (offersLiveFiles()) offered.push(...Object.keys(LIVE_FILE_METHODS));
      const projectOwner = currentProjectOwner();
      if (projectOwner) offered.push(...projectOperations);
      return write({ id, result: { runtime: "typescript", projectOwner, archiveTranscriptScope: true, exactUpkeep: exactUpkeep && UPKEEP.every(offers), peerSetupStatus: setupSupported(), protocol: { version: 1, operations: offered } } });
    }
    if (op === DESKTOP_FOLDERS) return readFolders(id, params);
    if (projectOperations.includes(op)) {
      const answer = await projectCall(connection, currentProjectOwner, op, params, password);
      if (!done) write({ version: 1, id, ...answer });
      return;
    }
    const refuse = (code, error) => write({ version: 1, id, code, error });
    if (op === "peer.setup.read") {
      if (!setupSupported()) return refuse("unsupported_operation", "Setup checks are unavailable for this connection.");
      if (!params || typeof params !== "object" || Array.isArray(params) || Object.keys(params).length !== 0)
        return refuse("invalid_request", "Only the saved host's read-only Setup check is available.");
      try {
        const result = await connection.call("setupStatus", [false]);
        if (!done) write({ version: 1, id, result: setupRows(result) });
      } catch {
        if (!done) refuse("host_failed", "Could not check setup for this connection.");
      }
      return;
    }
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
    if (!UNLISTED.includes(op) && !offers(op)) return refuse("unsupported_operation", `${config.name} does not offer ${op}.`);
    const wrong = misread(op, params ?? {});
    if (wrong) return refuse("invalid_request", wrong);
    if (UPKEEP.includes(op) && params?.block !== undefined && !exactUpkeep)
      return refuse("unsupported_operation", `${config.name} does not offer closing one worker from another host. Update Effort there.`);
    // Archive selection has no live watch and uses the existing exact owner overload.
    // This flag and its ping capability belong only to Rune's private peer relay frames.
    const archived = op === "transcript.slice" && archiveTranscript === true;
    if (op === "transcript.slice" && !archived) watched.set(params.block, params.effort);
    try {
      const result = await connection.call(method, archived
        ? [{ effort: params.effort, block: params.block }, params.query ?? {}]
        : args(params));
      if (op === "block.send") return write({ version: 1, id, result: { status: "delivered" } });
      // The bridge answers null only once the harness took the answer; a closed request is its error.
      if (op === "terminal.approve") return write({ version: 1, id, result: { status: "done", value: { applied: true } } });
      if (SETTING_WRITES.includes(op)) {
        // The bridge confirms without the rows, and the engine answers with those of the key it changed.
        const rows = await connection.call("settings", [params.scope.effort]).catch(() => null);
        if (!Array.isArray(rows)) return refuse("unconfirmed", `${config.name} took the change, but its saved value was not read.`);
        return write({ version: 1, id, result: rows.filter(row => row?.key === params.key || String(row?.key).startsWith(`${params.key}.`)) });
      }
      if (result === null && !NULLABLE.includes(op)) return refuse("unavailable", `${config.name} is still starting.`);
      // The bridge's own request may have been lost there: only the receipt can say.
      if (op === "burst.create" && result.phase === "uncertain")
        throw Object.assign(Error("uncertain burst"), { cause: { said: typeof result.message === "string" ? result.message : undefined } });
      if (VERDICTS.includes(op) && typeof result !== "string") return refuse("host_failed", `${config.name} did not confirm ${op}.`);
      // The bridge answers the renderer's BlockDiff; the engine's operation wraps it.
      write({ version: 1, id, result: op === "block.diff" ? { status: "ready", diff: result } : result });
    } catch (error) {
      // Only a request the host rejected as invalid is known not to have run; a send that failed any other way may have.
      // A setting has no receipt and a lookup changes nothing: for both, no answer is told apart from the owner's own.
      const invalid = error?.name === "BadRequest";
      const said = (invalid ? error.message : error?.cause?.said)?.trim();
      const code = invalid ? "invalid_request"
        : !said && SETTING_WRITES.includes(op) ? "unconfirmed"
        : !said && op === "operation.lookup" ? "unavailable" : "host_failed";
      log(`${config.name}: ${op} failed (${code})`);
      // For display only: it does not say whether the owner acted. It can quote the user's text, so it is never logged.
      refuse(code, said && said.length <= 2000 && !(password && said.includes(password)) ? said : `${config.name} did not confirm ${op}.`);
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
        committed: true,
        selector: { ownerId, revision },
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
  const password = hostPasswords().read()[name];
  relay({
    config,
    password,
    ...io,
    HostConnection,
    folderRouteCurrent: () => legacyAllowed(legacyConnectionsAvailable)
      && parseHosts(readRoutingSettings().hosts).find(host => host.name === name)?.url === config?.url
      && hostPasswords().read()[name] === password,
  });
}

// Node names the module by its real path, and argv by the one it was started with.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
