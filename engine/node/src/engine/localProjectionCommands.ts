import { parse, splitLocalScope } from "./args.ts";
import { observeCliCommand } from "./cliOutcome.ts";
import { scope } from "./core.ts";
import { loadInvocationConfig } from "./repairCommands.ts";

type LocalProjection = "archived" | "blocks" | "board" | "checkouts" | "handoff" | "inbox" | "portfolio" | "tickets";

export async function localProjectionCommand(command: LocalProjection, args: string[]) {
  const { effort, raw } = splitLocalScope(args);
  await observeCliCommand(command, raw, async () => {
    const options = parse(command, raw);
    const cfg = loadInvocationConfig(command, options, effort);
    if (cfg.session) try { scope(cfg); } catch { /* Saved projections may outlive their Rex sessions. */ }
    if (command === "checkouts" && await (await import("./checkoutClient.ts")).tryCheckoutCommand(command, cfg, options)) return;
    return (await import("./upkeep.ts")).modelCommand(command, raw, cfg, options);
  });
}
