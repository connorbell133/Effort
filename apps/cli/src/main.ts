import { fileURLToPath } from "node:url";
import { runCli } from "./dispatch.ts";
import type { ShellInvocation } from "./shell/run.ts";

// Checkout and compatibility bundles only. The independent CLI never ships this adapter.
const legacy = async (invocation: ShellInvocation, callerOwnedFinish = false) => {
  return (await import("../../../engine/node/src/engine/cli.ts")).runEngineCommand({ ...invocation, callerOwnedFinish }, {
    live: async args => (await import("./read.ts")).readMain(args),
    serve: {
      entry: fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url)),
      http: async () => (await import("../../web/server/headless.ts")).httpCommand(),
      password: async action => (await import("../../web/server/headless.ts")).passwordCommand(action),
    },
  });
};

export const main = (args: string[]) => runCli(args, legacy);
