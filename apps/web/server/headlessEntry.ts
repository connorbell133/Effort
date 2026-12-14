import { fileURLToPath } from "node:url";
import { installGatewayLogin, removeGatewayLogin } from "../../../packages/gateway/node.ts";

async function main(args: string[]) {
  if (args.length === 1 && args[0] === "--install") {
    return console.log(installGatewayLogin({ entry: fileURLToPath(import.meta.url), args: [] }));
  }
  if (args.length === 1 && args[0] === "--uninstall") return console.log(removeGatewayLogin());
  if (args.length === 2 && args[0] === "--password") {
    return (await import("./headless.ts")).passwordCommand(args[1]);
  }
  if (args.length) throw Error("Unknown gateway arguments.");
  delete process.env.REX_BLOCK;
  delete process.env.REX_SESSION;
  return (await import("./headless.ts")).httpCommand();
}

await main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
