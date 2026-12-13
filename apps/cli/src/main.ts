import { fileURLToPath } from "node:url";
import { commandMetadata } from "./commandMetadata.ts";
import { runShell } from "./shell/run.ts";
import { withGateway } from "./shell/gateway.ts";

export const main = (args: string[]) => runShell(args, commandMetadata, request =>
  withGateway(request, async invocation => (await import("../../../engine/node/src/engine/cli.ts")).runEngineCommand(invocation, {
    live: async args => (await import("./read.ts")).readMain(args),
    serve: {
      entry: fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url)),
      http: async () => (await import("../../web/server/headless.ts")).httpCommand(),
      password: async action => (await import("../../web/server/headless.ts")).passwordCommand(action),
    },
  })));
