import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { connectReadEngine, readSocket } from "../../desktop/src/main/readConnection.ts";
import { readEngine } from "../../desktop/src/main/readEngine.ts";

const usage = "rex-effort-read serve | sessions | blocks SESSION_ID | capture BLOCK_ID | watch | ping";

export async function readMain([cmd, id, ...extra]: string[]) {
  if (cmd === "--help" || cmd === "-h") return console.log(usage);
  if (
    !cmd ||
    !["serve", "sessions", "blocks", "capture", "watch", "ping"].includes(cmd) ||
    Boolean(id) !== ["blocks", "capture"].includes(cmd) ||
    extra.length
  )
    throw new Error(usage);
  if (cmd === "serve") {
    process.umask(0o077);
    const engine = readEngine(readSocket);
    await once(engine.server, "listening");
    console.error(`TypeScript read engine listening on ${readSocket}`);
    process.once("SIGINT", engine.stop);
    process.once("SIGTERM", engine.stop);
    return;
  }
  const socket = await connectReadEngine(fileURLToPath(import.meta.url));
  const lines = createInterface({ input: socket });
  socket.setTimeout(20_000, () => socket.destroy(new Error("read engine timed out")));
  let grace: NodeJS.Timeout | undefined;
  try {
    let asked = false;
    for await (const line of lines) {
      const msg = JSON.parse(line);
      if (msg.link) {
        if (msg.engine !== "typescript-read") throw new Error("expected a TypeScript read engine");
        if (cmd === "watch") {
          socket.setTimeout(0);
          console.log(line);
        } else if (msg.link !== "up" && cmd !== "ping") {
          if (asked) throw new Error("Rex link down");
          grace ??= setTimeout(() => socket.destroy(new Error("Rex link down")), 3000);
        } else if (!asked) {
          clearTimeout(grace);
          asked = true;
          socket.write(
            JSON.stringify({
              id: 1,
              op: cmd === "capture" ? "screen" : cmd,
              session: cmd === "blocks" ? id : undefined,
              block: cmd === "capture" ? id : undefined,
            }) + "\n",
          );
        }
      } else if (msg.event && cmd === "watch") console.log(line);
      else if (msg.id === 1) {
        if ("error" in msg) throw new Error(msg.error);
        console.log(cmd === "capture" ? msg.result : JSON.stringify(msg.result));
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
