import type { Socket } from "node:net";
import { createInterface } from "node:readline";

export function ownerLines(socket: Socket) {
  return createInterface({ input: socket });
}
