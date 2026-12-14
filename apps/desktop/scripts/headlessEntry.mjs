import { fileURLToPath } from "node:url";
import { installGatewayLogin, removeGatewayLogin } from "@effort/gateway/node";

async function main(args) {
  if (args.length === 1 && args[0] === "--install") {
    return console.log(installGatewayLogin({ entry: fileURLToPath(import.meta.url), args: [] }));
  }
  if (args.length === 1 && args[0] === "--uninstall") return console.log(removeGatewayLogin());
  const password = args.length === 2 && args[0] === "--password";
  if (args.length && !password) throw Error("Unknown gateway arguments.");
  if (!password) {
    delete process.env.REX_BLOCK;
    delete process.env.REX_SESSION;
  }
  const headless = await import("../../web/server/headless.ts");
  return password ? headless.passwordCommand(args[1]) : headless.httpCommand();
}

await main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
