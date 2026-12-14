import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { commandMetadata } from "./commandMetadata.ts";
import { runShell, type ShellInvocation } from "./shell/run.ts";
import { runSnapshot, snapshotOperation } from "./snapshots.ts";
import { runCheckout, usesCheckout } from "./checkout.ts";
import { withService } from "./shell/service.ts";

const installed = existsSync(new URL("../cli-artifact.json", import.meta.url));

const legacy = async (invocation: ShellInvocation) => {
  if (installed) throw Error("The " + invocation.command + " command requires the Effort compatibility installation.");
  return (await import("../../../engine/node/src/engine/cli.ts")).runEngineCommand(invocation, {
    live: async args => (await import("./read.ts")).readMain(args),
    serve: {
      entry: fileURLToPath(new URL("../../../bin/rex-effort", import.meta.url)),
      http: async () => (await import("../../web/server/headless.ts")).httpCommand(),
      password: async action => (await import("../../web/server/headless.ts")).passwordCommand(action),
    },
  });
};

async function dispatch(invocation: ShellInvocation) {
  if (invocation.command === "live") {
    const options = invocation.options();
    if (options) await (await import("./read.ts")).readMain(options.args as string[]);
    return;
  }
  const read = ["board", "inbox", "portfolio", "handoff"].includes(invocation.command);
  if ((!read && !usesCheckout(invocation.command)) || /[/\\]/.test(invocation.effort) || invocation.effort.endsWith(".json")) {
    return legacy(invocation);
  }
  const options = invocation.options();
  if (!options) return;
  const snapshot = snapshotOperation(invocation.command, options);
  if (read && (!snapshot || process.env.REX_EFFORT_DIRECT_ENGINE === "1")) return legacy(invocation);
  let engine: typeof import("./localEngine.ts");
  try {
    engine = await import("./localEngine.ts");
  } catch (error) {
    // Source compatibility while the CLI SDK artifact has not been installed.
    if ((error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND" &&
        error instanceof Error && error.message.includes("'@effort/client-ts'")) return legacy(invocation);
    throw error;
  }
  if (snapshot) {
    let handled: boolean;
    try {
      handled = await engine.withCliEngine(async client => {
        if (snapshot === "portfolio") return runSnapshot(invocation, options, client);
        const selected = await client.requestEngine("caller.resolve", engine.terminalCaller(invocation.effort));
        return !!selected && runSnapshot(invocation, options, client, selected.effort);
      }, { startIfNeeded: false, operation: snapshot });
    } catch (error) {
      if (!installed && engine.canUseLegacyPath(error)) return legacy(invocation);
      throw error;
    }
    if (!handled) return legacy(invocation);
    return;
  }
  let enteredWorkflow = false;
  try {
    return await engine.withCliEngine(async (client, waitFor) => {
      // An ambient Rex block makes caller resolution consult the live session and its blocks.
      await waitFor("checkout.run");
      const selected = await client.requestEngine("caller.resolve", engine.terminalCaller(invocation.effort));
      if (selected) await waitFor("checkout.run");
      enteredWorkflow = true;
      if (!selected) {
        if (installed) throw Error("Select a configured effort with -e.");
        return legacy(invocation);
      }
      return runCheckout(invocation, options, client, selected.effort, {
        cwd: process.cwd(), block: selected.block, actor: process.env.REX_EFFORT_BY,
      });
    });
  } catch (error) {
    // Only capability discovery and local startup can precede a compatible dispatch.
    const code = (error as NodeJS.ErrnoException).code;
    if (!enteredWorkflow && installed && code === "ENOENT")
      throw Error("Install rex-effort-engine on PATH or start the Effort engine before running this command.", { cause: error });
    if (!enteredWorkflow && !installed && ["unsupported_version", "unsupported_operation", "unavailable_before_dispatch", "ENOENT"].includes(code ?? "")) {
      return legacy(invocation);
    }
    throw error;
  }
}

export const main = (args: string[]) => runShell(args, commandMetadata, request => withService(request, dispatch));
