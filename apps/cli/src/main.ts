import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { main as run } from "../../../engine/node/src/engine/cli.ts";

async function gateway(args: string[], legacy: () => Promise<void>) {
  const entry = process.env.REX_EFFORT_GATEWAY_ENTRY;
  if (!entry) return legacy();
  const child = spawn(process.execPath, [entry, ...args], { stdio: "inherit" });
  const interrupt = () => child.kill("SIGINT");
  const terminate = () => child.kill("SIGTERM");
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try {
    const [code] = await once(child, "exit");
    if (code !== 0) process.exitCode = typeof code === "number" ? code : 1;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
}

export const main = (args: string[]) => run(args, {
  live: async args => (await import("./read.ts")).readMain(args),
  serve: {
    entry: fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url)),
    http: () => gateway([], async () => (await import("../../web/server/headless.ts")).httpCommand()),
    password: action => gateway(["--password", action ?? "show"],
      async () => (await import("../../web/server/headless.ts")).passwordCommand(action)),
  },
});
