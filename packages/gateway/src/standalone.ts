import { committedConnections, openCommittedConnection } from "./committedConnections.ts";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { createClient, EngineError } from "@effort/client-ts";
import packageInfo from "../package.json" with { type: "json" };
import { socketTransport } from "@effort/client-ts/node";
import { engineInvocation, startEngineRelay } from "@effort/client-ts/node/launcher";
import { browserSdkHandlers } from "./browserOperations.ts";
import { gatewayProvisioningJournal } from "./provisioningJournal.ts";
import { browserCall, browserLocalOnly, browserResult, canForwardBrowserCall, isBrowserMethod, isBrowserWrite, isGlobalBrowserEdit, type BrowserMethod } from "./browserRoutes.ts";
import { bridgeNames, createPassword, passwordFile, readPassword, removePassword, watchedPassword } from "./bridgeAuth.ts";
import { PENDING, publicHandlers, readWhileAway, type Handlers } from "./bridgePolicy.ts";
import { HostUnavailable, namedUnavailable, watchEngine, type EngineAvailability } from "./engineAvailability.ts";
import { serveBridge } from "./http.ts";
import { installGatewayLogin, removeGatewayLogin, requireMac } from "./launchAgent.ts";
import { checkPassword, HostConnection, hostPasswords, PeerReplyUncertain } from "./peers.ts";
import { effortHome, stateDir } from "./paths.ts";
import { routeHosts, type RoutedEvent } from "./router.ts";
import { legacyConnectionsAvailable, readRoutingSettings } from "./routingSettings.ts";

function config() {
  try { return readRoutingSettings(); } catch { return {}; }
}

function password(action: string) {
  if (!["show", "reset", "off"].includes(action)) throw Error("serve --password: show, reset or off");
  const fromEnv = !!process.env.REX_EFFORT_BRIDGE_PASSWORD?.trim();
  if (fromEnv && action !== "show")
    throw Error("The password comes from REX_EFFORT_BRIDGE_PASSWORD: change it where that is set.");
  const file = passwordFile();
  if (action === "off") {
    removePassword(file);
    console.error("No bridge password now: anyone who can reach this host's bridge can act on it. Names in bridgeNames are no longer answered.");
    return;
  }
  const existing = action === "show" ? readPassword(file) : null;
  console.log(existing ?? createPassword(file));
  console.error(existing ? (fromEnv ? "From REX_EFFORT_BRIDGE_PASSWORD." : `Kept in ${file}.`)
    : `A new password is set now: browsers and connections sign in with it. Kept in ${file}.`);
}

const unavailable = () => { throw Error("This operation requires the desktop host"); };

function knownBrowserMethod(name: string): BrowserMethod {
  if (!isBrowserMethod(name)) throw Error("Unsupported browser operation.");
  return name;
}

function httpSurface(router: ReturnType<typeof routeHosts<ReturnType<typeof browserSdkHandlers>["handlers"]>>, ready: () => boolean,
  availability: () => EngineAvailability, forwarded: boolean): Handlers {
  const all = forwarded ? router.own : router.handlers;
  const methods = publicHandlers(all) as Handlers;
  return Object.fromEntries(Object.entries(methods).flatMap(([name, handler]) => {
    if (!isBrowserMethod(name) || forwarded && !canForwardBrowserCall(name)) return [];
    const run = async (...raw: unknown[]) => {
      const { host } = browserCall(name, raw, forwarded ? [] : router.hostNames());
      if (forwarded && isGlobalBrowserEdit(name, raw)) throw Error("Change global settings on the host you are using.");
      if (!ready()) {
        if (name === "portfolio") return readWhileAway(forwarded ? PENDING : router.offlineReads.portfolio(), availability());
        if (name === "board") return readWhileAway(forwarded ? PENDING : router.offlineReads.board(raw[0] as string), availability());
      }
      const burst = name === "burst" && host !== "local" ? { ...(raw[1] as { requestId?: string }) } : undefined;
      if (burst) {
        burst.requestId ??= randomUUID();
        raw[1] = burst;
      }
      try {
        return await handler(...raw);
      } catch (error) {
        const unconfirmed = error instanceof PeerReplyUncertain || error instanceof EngineError
          && ["timeout_after_dispatch", "disconnected_after_dispatch"].includes(error.code);
        if (!unconfirmed || !isBrowserWrite(name)) throw namedUnavailable(error, availability());
        const message = "The host did not confirm this operation. Check the Board before retrying.";
        if (burst) return { phase: "uncertain", effort: raw[0], requestId: burst.requestId, message };
        // 503: a 500's text would read as this host's own refusal to another Effort.
        throw new HostUnavailable("unresponsive", { message, cause: error });
      }
    };
    return [[name, run] as const];
  }));
}

export async function main(args: string[], version: string) {
  const { values } = parseArgs({ args, options: {
    help: { type: "boolean", short: "h" }, password: { type: "string" },
    port: { type: "string" }, socket: { type: "string" }, "web-root": { type: "string" }, engine: { type: "string" },
    "engine-executable": { type: "string" },
    install: { type: "boolean" }, uninstall: { type: "boolean" },
  } });
  if (values.help) {
    console.log("rex-effort-gateway [--socket PATH] [--port PORT] [--web-root PATH] [--engine-executable PATH|--engine NODE_ENTRY] [--install|--uninstall]\nrex-effort-gateway --password show|reset|off");
    return;
  }
  if (values.password !== undefined) return password(values.password);
  if (values.uninstall) return console.log(removeGatewayLogin());
  if (values.install) requireMac();
  const port = Number(values.port ?? process.env.REX_EFFORT_HTTP_PORT ?? "5199");
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw Error("Port must be an integer from 0 to 65535.");
  const assets = values["web-root"] ?? process.env.REX_EFFORT_WEB_ROOT;
  if (assets !== undefined && !existsSync(join(resolve(assets), "index.html"))) throw Error("The web root must contain index.html.");
  const localSocket = resolve(stateDir(), "serve.sock");
  const configuredSocket = values.socket ?? process.env.REX_EFFORT_ENGINE_SOCKET;
  const socket = configuredSocket ?? localSocket;
  const engine = values.engine;
  if (engine !== undefined && values["engine-executable"] !== undefined)
    throw Error("Choose one of --engine-executable and --engine.");
  const ambientExecutable = engine === undefined && configuredSocket === undefined ? process.env.REX_EFFORT_ENGINE_EXECUTABLE : undefined;
  const executable = values["engine-executable"] ?? (ambientExecutable || undefined);
  if (engine && (!isAbsolute(engine) || resolve(socket) !== localSocket)) {
    throw Error("--engine needs an absolute Node entry path and its configured local socket.");
  }
  const launch = executable !== undefined ? { executable } : engine ? { bundledNode: { entry: engine } } : undefined;
  if (launch) engineInvocation([], launch); // Validate before listening or saving the login job.
  if (values.install) {
    const args = ["--socket", resolve(socket), "--port", String(port)];
    if (assets !== undefined) args.push("--web-root", resolve(assets));
    if (engine) args.push("--engine", engine);
    if (executable !== undefined) args.push("--engine-executable", executable);
    return console.log(installGatewayLogin({
      entry: fileURLToPath(new URL("../bin/rex-effort-gateway.mjs", import.meta.url)), args,
      effortHome: resolve(effortHome()), state: resolve(stateDir()),
    }));
  }
  const passwordNow = watchedPassword();
  let namesAt = 0;
  let names: string[] = [];
  const allowedNames = () => {
    if (Date.now() - namesAt > 2000) {
      names = bridgeNames(config().bridgeNames);
      namesAt = Date.now();
    }
    return names;
  };
  const subscribers = new Set<(event: RoutedEvent) => void>();
  const emit = (event: RoutedEvent) => subscribers.forEach(listener => listener(event));
  const subscribe = (listener: (event: RoutedEvent) => void) => {
    subscribers.add(listener);
    return () => { subscribers.delete(listener); };
  };
  const client = createClient({
    connect: socketTransport(socket),
    // Browser users act through the app's controls, so refusals are worded for them, not for the CLI.
    audience: "app",
    onPatch: patch => emit({ patch } as unknown as RoutedEvent),
    onState: () => emit({ host: "local", setup: true, portfolio: true }),
    onEvent: event => {
      // Settings or a project's setup were saved by some client: open Settings and Project setup pages read them again.
      if (event.event === "effort.config_changed") emit({ host: "local", config: true });
      else if (event.block) emit({ block: event.block });
      else emit({ host: "local" });
    },
  });
  client.subscribe({ onConnectionState: state => {
    if (state === "rex-down") emit({ host: "local", setup: true, portfolio: true });
  } });
  const workflows = browserSdkHandlers(client, () => emit({ host: "local", setup: true, portfolio: true }),
    gatewayProvisioningJournal(stateDir(), socket), undefined, block => emit({ block }));
  const peerRouting = {
    version, preserveUncertainty: true,
    forwardArgs: (method: string, args: readonly unknown[], name: string) => browserCall(knownBrowserMethod(method), args, [name]).args,
    forwardResult: browserResult,
  };
  const router = routeHosts(workflows.handlers, {
    subscribe, version,
    hosts: () => config().hosts,
    saveHosts: async () => unavailable(),
    legacyConnectionsAvailable,
    passwords: hostPasswords(),
    addProject: async () => unavailable(),
    dictate: async () => unavailable(),
    checkPassword: (name, url, cleartext) => checkPassword(name, url, cleartext, fetch),
    selectHost: (method, args, hosts) => isBrowserMethod(method) ? browserCall(method, args, hosts).host : "local",
    connect: (host, peer) => new HostConnection(host, { ...peer, ...peerRouting }),
    committed: {
      list: () => committedConnections(),
      connect: (selector, emit) => openCommittedConnection(selector, { emit, ...peerRouting }),
    },
  });
  // A browser is told when this host's engine is not running, not left waiting for it (engineAvailability.ts).
  const engineWatch = watchEngine({
    link: client.connectionState,
    subscribe: listener => client.subscribe({ onConnectionState: listener }),
    settled: () => emit({ host: "local", setup: true, portfolio: true }),
  });
  client.start();
  const server = serveBridge(httpSurface(router, client.up, engineWatch.availability, false), router.subscribe, undefined, assets && resolve(assets), {
    // settingsWrites: browser config writes go through the engine's scoped settings policy (browserOperations), so the
    // UI shows the keys it refuses, such as harness commands, as read-only instead of failing on save (EFT-280).
    // exactUpkeep: upkeepPreview and upkeepApply take the one block a retire is for; an older bridge ignores or refuses it.
    // localOnly: what browserCall answers for this host only, so the UI hides those actions on a connection (EFT-326).
    info: { version, artifactVersion: packageInfo.version, boardRevisions: true, exactUpkeep: true, settingsWrites: "scoped", localOnly: browserLocalOnly },
    own: { handlers: httpSurface(router, client.up, engineWatch.availability, true), subscribe },
    auth: () => ({ password: passwordNow(), names: allowedNames() }),
  });
  let relay: ReturnType<typeof startEngineRelay> | undefined;
  const interrupted = () => { server.close(); server.closeAllConnections(); };
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  try {
    await new Promise<void>((done, reject) => {
      server.once("error", reject);
      server.once("close", done);
      server.listen(port, "127.0.0.1", () => {
        const address = server.address();
        if (address && typeof address !== "string") console.error(`Effort bridge on http://127.0.0.1:${address.port}`);
        if (launch) {
          const env: NodeJS.ProcessEnv = { ...process.env, REX_EFFORT_ENGINE_SOCKET: resolve(socket) };
          delete env.REX_BLOCK;
          delete env.REX_SESSION;
          relay = startEngineRelay({ ...launch, env });
          // The gateway's SDK client negotiates readiness over the socket.
          relay.stdout.resume();
          relay.on("error", error => console.error("Effort engine relay: " + error.message));
        }
      });
    });
  } finally {
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
    engineWatch.stop();
    router.stop();
    client.stop();
    relay?.stdin.destroy();
    relay?.kill();
  }
}
