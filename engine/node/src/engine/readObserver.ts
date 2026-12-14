import { once } from "node:events";
import { lstatSync, mkdirSync } from "node:fs";
import { execFile, spawn } from "node:child_process";
import { createServer, type Socket } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { serveLink } from "../node/engineClient.ts";
import { engineResources, projectBlocks, stateDir, type Bag } from "./core.ts";

const lua = join(engineResources, "rex_effort");
const run = promisify(execFile);
// Rex's Lua JSON encoder can represent an empty array as an empty table.
function rows<T>(value: T[] | undefined): T[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object" && !Object.keys(value).length) return [];
  throw new Error("expected a Rex list");
}

/** The public observer omits screen contents and effort state from terminal lists. */
export function liveBlocks(snapshot: Bag) {
  return projectBlocks(snapshot).map(({ id, name, folder, placed, state, cwd, ports }) => ({
    id,
    name,
    folder,
    placed,
    state,
    cwd,
    ports,
  }));
}

function target(kind: "session" | "block", value: unknown) {
  if (typeof value !== "string" || !value.startsWith(kind + ":") || !/^[\w-]{1,64}$/.test(value.slice(kind.length + 1)))
    throw new Error(`expected a full Rex ${kind} ID`);
  return value;
}

export function readEngine(path: string) {
  if (!isAbsolute(path) || Buffer.byteLength(path) > 103)
    throw new Error("use an absolute socket path of at most 103 bytes");
  const dir = dirname(path);
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const parent = lstatSync(dir);
  if (!parent.isDirectory() || parent.uid !== process.getuid!() || parent.mode & 0o077)
    throw new Error("the read socket needs a private directory owned by this user (0700)");
  const env = { ...process.env };
  delete env.REX_BLOCK;
  delete env.REX_SESSION;
  const rex = async (...args: string[]) =>
    JSON.parse(
      (
        await run("rex", ["--autostart=false", ...args], {
          env,
          timeout: 15_000,
          maxBuffer: 64 << 20,
        })
      ).stdout,
    );
  const clients = new Set<Socket>();
  const broadcast = (msg: object) => {
    const line = JSON.stringify(msg) + "\n";
    for (const socket of clients) {
      if (socket.writableLength > 1 << 20) socket.destroy();
      else socket.write(line);
    }
  };
  let listener: ReturnType<typeof spawn>;
  const listenArgs = ["--autostart=false", "do", "--all", join(lua, "link.lua"), "--args", '{"events_only":true}'];
  const events = serveLink({
    start: () => (listener = spawn("rex", listenArgs, { env, stdio: ["pipe", "pipe", "inherit"] })),
    onEvent: (event) => broadcast({ event }),
    onState: (up) => broadcast({ engine: "typescript-read", link: up ? "up" : "down" }),
  });
  async function answer(q: Record<string, unknown>) {
    if (q.op === "ping") return { engine: "typescript-read", pid: process.pid };
    if (!events.up()) throw new Error("Rex link down");
    switch (q.op) {
      case "sessions":
        return rows<{ session_id: string; label: string }>((await rex("session", "list", "--json")).sessions).map(
          ({ session_id, label }) => ({ session_id, label }),
        );
      case "blocks": {
        const sid = target("session", q.session);
        return liveBlocks(
          await rex(
            "do",
            "-s",
            sid,
            join(lua, "snap.lua"),
            "--json",
            "--args",
            JSON.stringify({ sid, metadata_only: true }),
          ),
        );
      }
      case "screen": {
        const block = target("block", q.block);
        const result = await rex(
          "do",
          "-b",
          block,
          join(lua, "link.lua"),
          "--json",
          "--args",
          JSON.stringify({ screen: block }),
        );
        if (typeof result.text !== "string") throw new Error("expected a Rex screen");
        return result.text;
      }
      default:
        throw new Error("unsupported read operation");
    }
  }
  const server = createServer((socket) => {
    clients.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => clients.delete(socket));
    socket.write(JSON.stringify({ engine: "typescript-read", link: events.up() ? "up" : "down" }) + "\n");
    const lines = createInterface({ input: socket });
    lines.on("error", () => socket.destroy());
    lines.on("line", async (line) => {
      let id: unknown;
      try {
        const q = JSON.parse(line);
        id = q?.id;
        if (!Number.isSafeInteger(id)) throw new Error("expected a request ID");
        const result = await answer(q);
        if (!socket.destroyed) socket.write(JSON.stringify({ id, result }) + "\n");
      } catch (error) {
        if (!socket.destroyed) socket.write(JSON.stringify({ id, error: (error as Error).message }) + "\n");
      }
    });
  });
  server.once("listening", events.start);
  server.listen(path);
  function stop() {
    events.stop();
    listener?.kill();
    for (const socket of clients) socket.destroy();
    server.close();
  }
  return { server, stop };
}

export async function serveReadObserver() {
  const path = process.env.REX_EFFORT_READ_SOCKET || join(stateDir, "read-engine", "serve.sock");
  process.umask(0o077);
  const observer = readEngine(path);
  await once(observer.server, "listening");
  console.error(`TypeScript read engine listening on ${path}`);
  process.once("SIGINT", observer.stop);
  process.once("SIGTERM", observer.stop);
}
