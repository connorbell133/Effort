import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import type { ClientOptions } from "./index.js";

export * from "./launcher.js";

/** Connect to an existing socket. No process launch, path discovery or state access. */
export function socketTransport(path: string): ClientOptions["connect"] {
  return receiver => {
    const socket = createConnection({ path });
    const lines = createInterface({ input: socket, crlfDelay: Infinity });
    lines.on("line", receiver.line);
    lines.on("error", () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.once("close", receiver.closed);
    return {
      write(line) {
        if (!socket.writable) throw new Error("Socket closed");
        socket.write(line);
      },
      close() { socket.destroy(); },
    };
  };
}
