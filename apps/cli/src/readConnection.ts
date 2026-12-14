import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const home = homedir();
const configuredState = process.env.REX_EFFORT_STATE || "~/.local/state/rex-effort";
const state = configuredState === "~" ? home : configuredState.startsWith("~/") ? join(home, configuredState.slice(2)) : configuredState;
const readSocket = process.env.REX_EFFORT_READ_SOCKET || join(state, "read-engine", "serve.sock");

function observerCommand() {
  const bundled = new URL("../../../bin/rex-effort-engine", import.meta.url);
  const standalone = existsSync(new URL("../cli-artifact.json", import.meta.url));
  if (!standalone && existsSync(bundled))
    return { executable: process.execPath, args: [fileURLToPath(bundled), "read-serve"] };
  return { executable: "/usr/bin/env", args: ["rex-effort-engine", "read-serve"] };
}

function observerEnvironment() {
  return process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: "1" } : process.env;
}

/** The legacy serve command identifies the observer by the CLI's process ID. */
export function serveReadEngine() {
  if (typeof process.execve !== "function") throw Error("The read observer requires Node 24 on a Unix host.");
  const { executable, args } = observerCommand();
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(observerEnvironment())) if (value !== undefined) env[key] = value;
  process.execve(executable, [executable, ...args], env);
}

async function dial() {
  const socket = connect(readSocket);
  await once(socket, "connect");
  return socket;
}

/** Competing first clients may both launch. Only the process that binds the private socket starts a Rex listener. */
export async function connectReadEngine() {
  try {
    return await dial();
  } catch (error) {
    if (process.env.REX_EFFORT_READ_SOCKET || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const { executable, args } = observerCommand();
  const child = spawn(executable, args, { detached: true, stdio: "ignore", env: observerEnvironment() });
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
