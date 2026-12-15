import type { ObserverMessage, ObserverRequest } from "@effort/client-ts";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { connectReadEngine, serveReadEngine } from "./readConnection.ts";

const usage = "rex-effort-read serve | sessions | blocks SESSION_ID | capture BLOCK_ID | watch | ping";

function readRequest(command: string, target: string): ObserverRequest | undefined {
  if (command === "ping" || command === "sessions") return { id: 1, op: command };
  if (command === "blocks") return { id: 1, op: "blocks", session: target };
  if (command === "capture") return { id: 1, op: "screen", block: target };
}

export async function readMain([cmd, id, ...extra]: string[]) {
  if (cmd === "--help" || cmd === "-h") return console.log(usage);
  if (
    !cmd ||
    !["serve", "sessions", "blocks", "capture", "watch", "ping"].includes(cmd) ||
    Boolean(id) !== ["blocks", "capture"].includes(cmd) ||
    extra.length
  )
    throw new Error(usage);
  if (cmd === "serve") return serveReadEngine();
  const request = readRequest(cmd, id ?? "");
  const socket = await connectReadEngine();
  const lines = createInterface({ input: socket });
  socket.setTimeout(20_000, () => socket.destroy(new Error("read engine timed out")));
  let grace: NodeJS.Timeout | undefined;
  try {
    let asked = false;
    for await (const line of lines) {
      const msg = JSON.parse(line) as ObserverMessage;
      if (!msg || typeof msg !== "object") continue;
      if ("link" in msg && msg.link) {
        if (msg.engine !== "typescript-read") throw new Error("expected a TypeScript read engine");
        if (!request) {
          socket.setTimeout(0);
          console.log(line);
        } else if (msg.link !== "up" && request.op !== "ping") {
          if (asked) throw new Error("Rex link down");
          grace ??= setTimeout(() => socket.destroy(new Error("Rex link down")), 3000);
        } else if (!asked) {
          clearTimeout(grace);
          asked = true;
          socket.write(JSON.stringify(request) + "\n");
        }
      } else if ("event" in msg && !request) console.log(line);
      else if (request && "id" in msg && msg.id === request.id) {
        if ("error" in msg) throw new Error(msg.error);
        console.log(request.op === "screen" ? msg.result : JSON.stringify(msg.result));
        return;
      }
    }
    throw new Error("read engine disconnected");
  } finally {
    clearTimeout(grace);
    socket.destroy();
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  readMain(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
