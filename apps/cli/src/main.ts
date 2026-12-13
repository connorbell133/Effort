import { fileURLToPath } from "node:url";
import { main as run } from "../../../engine/node/src/engine/cli.ts";

export const main = (args: string[]) => run(args, {
  live: async args => (await import("./read.ts")).readMain(args),
  serve: {
    entry: fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url)),
    http: async () => (await import("../../web/server/headless.ts")).httpCommand(),
    password: async action => (await import("../../web/server/headless.ts")).passwordCommand(action),
  },
});
