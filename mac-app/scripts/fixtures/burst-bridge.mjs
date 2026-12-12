// A child process gives each cold sample a fresh bridge and lets the OS assign a private loopback port.
import { fileURLToPath } from "node:url";
import { startBridge } from "../../src/main/bridgeServer.ts";

process.env.REX_EFFORT_BY = "app";
const bridge = startBridge();
const server = bridge.listen(0, fileURLToPath(new URL("../../out/renderer", import.meta.url)));
server.once("listening", () => process.send(server.address().port));
process.once("SIGTERM", () => {
  bridge.stop();
  server.close();
  process.exit(0);
});
