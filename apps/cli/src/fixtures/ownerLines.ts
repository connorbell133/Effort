import type { Socket } from "node:net";
import { createInterface } from "node:readline";

/** Own the fixture reader through the socket's lifetime. A peer may reset on exit or reconnect. */
export function ownerLines(socket: Socket) {
  const lines = createInterface({ input: socket });
  const disconnected = (error: NodeJS.ErrnoException) => {
    if (error.code !== "ECONNRESET") throw error;
    lines.close();
    socket.destroy();
  };
  // readline forwards errors from its input as well as the Socket emitting them.
  // Handle only the expected transport reset, including a late error after readline closes.
  lines.on("error", disconnected);
  socket.on("error", disconnected);
  socket.once("close", () => lines.close());
  return lines;
}
