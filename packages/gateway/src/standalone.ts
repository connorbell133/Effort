import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { canUseLegacyPath, createClient, EngineError, type Client } from "@effort/client-ts";
import packageInfo from "../package.json" with { type: "json" };
import { socketTransport } from "@effort/client-ts/node";
import type { BridgeEvent, BurstRequest } from "../../../engine/node/src/shared/effort.ts";
import { bridgeNames, createPassword, passwordFile, readPassword, removePassword, watchedPassword } from "./bridgeAuth.ts";
import { PENDING, publicHandlers, type Handlers } from "./bridgePolicy.ts";
import { serveBridge } from "./http.ts";
import { installGatewayLogin, removeGatewayLogin, requireMac } from "./launchAgent.ts";
import { checkPassword, HostConnection, hostPasswords } from "./peers.ts";
import { effortHome, stateDir } from "./paths.ts";
import { routeHosts } from "./router.ts";

interface Settings { hosts?: unknown; bridgeNames?: unknown }
function config(): Settings {
  try {
    const value: unknown = JSON.parse(readFileSync(join(effortHome(), "burst.json"), "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Settings : {};
  } catch { return {}; }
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
const notReady = () => { throw Error("The engine is not connected"); };

function namedHandlers(client: Client) {
  const requestId = (id: string) => {
    if (typeof id !== "string" || !/^[a-z0-9_-]{1,128}$/i.test(id)) throw Error("Invalid operation request ID.");
    return id;
  };
  function burstOptions(effort: string, options: Partial<BurstRequest> = {}) {
    const { profile, repo, dir, base, name, parent, after, skills, without } = options;
    if (after && (repo || dir || base)) throw Error("A burst after another block uses that block's checkout.");
    return { effort, profile, repo, dir, base, name, parent, after, skills, without };
  }
  const read = (operation: "archived" | "handoff" | "profiles" | "notes") => (effort: string) =>
    client.requestEngine(operation, { effort });
  return {
    portfolio: () => client.requestEngine("portfolio", {}),
    board: (effort: string) => client.requestEngine("board", { effort }),
    archived: read("archived"),
    handoff: read("handoff"),
    profiles: read("profiles"),
    notes: read("notes"),
    settings: (effort: string, global?: boolean) => global
      ? client.requestEngine("settings.global", {}) : client.requestEngine("settings", { effort }),
    capture: async (block: string) => {
      if (client.ready("archived.screen")) {
        try {
          const saved = await client.requestEngine("archived.screen", { block });
          if (saved !== null) return saved;
        } catch (error) {
          if (!canUseLegacyPath(error)) throw error;
        }
      }
      const live = await client.requestEngine("screen", { block });
      return live.split("\n").slice(-400).join("\n");
    },
    poll: async (effort?: string) => { await client.requestEngine("poll", { effort }); },
    operationLookup: (effort: string, id: string) => client.requestEngine("operation.lookup", { effort, requestId: requestId(id) }),
    burstCheck: (effort: string, options?: Partial<BurstRequest>) => client.requestEngine("burst.check", burstOptions(effort, options)),
    burst: async (effort: string, options: BurstRequest) => {
      const id = requestId(options.requestId ?? randomUUID());
      const params = { ...burstOptions(effort, options), task: options.task, requestId: id };
      try {
        return await client.requestEngine("burst.create", params);
      } catch (error) {
        if (error instanceof EngineError && error.code === "invalid_request") throw error;
        if (canUseLegacyPath(error)) return {
          phase: "failed" as const, effort, requestId: id,
          message: error instanceof Error ? error.message : "The engine does not accept this operation.",
        };
        return {
          phase: "uncertain" as const, effort, requestId: id,
          message: "The connection ended before the host confirmed the burst. Check the Board and Rex for this request.",
        };
      }
    },
    send: async (effort: string, block: string, text: string, binding?: unknown) => {
      const result = await client.requestEngine("block.send", { effort, block, text, binding }, undefined, { timeoutMs: 120_000 }) as {
        status: string;
        message?: string;
      };
      if (result.status !== "delivered") throw Error(result.message ?? "The engine did not confirm delivery.");
    },
  };
}

function httpSurface(router: ReturnType<typeof routeHosts<ReturnType<typeof namedHandlers>>>, ready: () => boolean, forwarded: boolean): Handlers {
  const all = forwarded ? router.own : router.handlers;
  const methods = publicHandlers(all) as Handlers;
  // The executable advertises only its implemented capabilities. The desktop's own bridge keeps these native actions.
  for (const action of ["hostSet", "addProject", "dictate", "file"]) delete methods[action];
  return {
    ...methods,
    portfolio: async () => ready() ? all.portfolio() : forwarded ? PENDING : router.offlineReads.portfolio(),
    board: async (effort: string) => ready() ? all.board(effort) : forwarded ? PENDING : router.offlineReads.board(effort),
  };
}

export async function main(args: string[], version: string) {
  const { values } = parseArgs({ args, options: {
    help: { type: "boolean", short: "h" }, password: { type: "string" },
    port: { type: "string" }, socket: { type: "string" }, "web-root": { type: "string" },
    install: { type: "boolean" }, uninstall: { type: "boolean" },
  } });
  if (values.help) {
    console.log("rex-effort-gateway [--socket PATH] [--port PORT] [--web-root PATH] [--install|--uninstall]\nrex-effort-gateway --password show|reset|off");
    return;
  }
  if (values.password !== undefined) return password(values.password);
  if (values.uninstall) return console.log(removeGatewayLogin());
  if (values.install) requireMac();
  const port = Number(values.port ?? process.env.REX_EFFORT_HTTP_PORT ?? "5199");
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw Error("Port must be an integer from 0 to 65535.");
  const assets = values["web-root"] ?? process.env.REX_EFFORT_WEB_ROOT;
  if (assets !== undefined && !existsSync(join(resolve(assets), "index.html"))) throw Error("The web root must contain index.html.");
  const socket = values.socket ?? process.env.REX_EFFORT_ENGINE_SOCKET ?? join(stateDir(), "serve.sock");
  if (values.install) {
    const args = ["--socket", resolve(socket), "--port", String(port)];
    if (assets !== undefined) args.push("--web-root", resolve(assets));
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
  const subscribers = new Set<(event: BridgeEvent) => void>();
  const emit = (event: BridgeEvent) => subscribers.forEach(listener => listener(event));
  const subscribe = (listener: (event: BridgeEvent) => void) => {
    subscribers.add(listener);
    return () => { subscribers.delete(listener); };
  };
  const client = createClient({
    connect: socketTransport(socket),
    onPatch: patch => emit({ patch } as unknown as BridgeEvent),
    onState: () => emit({ host: "local", setup: true, portfolio: true }),
    onEvent: event => {
      if (event.block) emit({ block: event.block });
      else emit({ host: "local" });
    },
  });
  const router = routeHosts(namedHandlers(client), {
    subscribe, version,
    hosts: () => config().hosts,
    saveHosts: async () => unavailable(),
    passwords: hostPasswords(),
    addProject: async () => unavailable(),
    dictate: async () => unavailable(),
    checkPassword: (name, url, cleartext) => checkPassword(name, url, cleartext, fetch),
    connect: (host, peer) => new HostConnection(host, { ...peer, version, stateDir: stateDir() }),
  });
  client.start();
  const server = serveBridge(httpSurface(router, client.up, false), router.subscribe, undefined, assets && resolve(assets), {
    info: { version, artifactVersion: packageInfo.version, boardRevisions: true },
    own: { handlers: httpSurface(router, client.up, true), subscribe },
    auth: () => ({ password: passwordNow(), names: allowedNames() }),
  });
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
      });
    });
  } finally {
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
    router.stop();
    client.stop();
  }
}
