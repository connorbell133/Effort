import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { STATE_DIR } from "../../../../engine/node/src/adapters/effortPaths.ts";

export const readSocket = process.env.REX_EFFORT_READ_SOCKET || join(STATE_DIR, "read-engine", "serve.sock");

async function dial() {
  const socket = connect(readSocket);
  await once(socket, "connect");
  return socket;
}

/** Competing first clients may both launch. Only the process that binds the private socket starts a Rex listener. */
export async function connectReadEngine(entry: string) {
  try {
    return await dial();
  } catch (error) {
    if (process.env.REX_EFFORT_READ_SOCKET || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const child = spawn(process.execPath, [entry, "serve"], {
    detached: true,
    stdio: "ignore",
    env: process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" } : process.env,
  });
  let failure: Error | undefined;
  child.on("error", (error) => {
    failure = error;
  });
  child.unref();
  for (let i = 0; i < 80; i++) {
    await setTimeout(50);
    if (failure) throw failure;
    try {
      return await dial();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || child.exitCode !== null) throw error;
    }
  }
  throw new Error(`TypeScript engine did not open ${readSocket}`);
}
