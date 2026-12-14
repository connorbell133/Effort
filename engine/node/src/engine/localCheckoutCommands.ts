import { parse, splitLocalScope } from "./args.ts";
import { observeCliCommand } from "./cliOutcome.ts";
import { scope } from "./core.ts";
import { blockCommand } from "./localCommands.ts";
import { loadInvocationConfig } from "./repairCommands.ts";

export type LocalCheckoutCommand = "abandon" | "capture" | "catch-up" | "changed" | "checkpoint" | "detach" | "fork" |
  "hold" | "holds" | "key" | "merge-back" | "place" | "port" | "release" | "service" | "switch" | "writer";

/** Caller-local checkout and Rex paths retain explicit configuration and the caller's workdir. */
export async function localCheckoutCommand(command: LocalCheckoutCommand, args: string[]) {
  const { effort, raw } = splitLocalScope(args);
  await observeCliCommand(command, raw, async () => {
    const options = parse(command, raw);
    const cfg = loadInvocationConfig(command, options, effort);
    if (command === "writer" || command === "changed") {
      if (await (await import("./checkoutClient.ts")).tryCheckoutCommand(command, cfg, options)) return;
      const checkout = await import("./sharedCheckouts.ts");
      return console.log(await (command === "writer" ? checkout.writerCommand : checkout.changedCommand)(cfg, options));
    }
    if (cfg.session) try { scope(cfg); } catch { /* Offline commands can read state and archives. */ }
    switch (command) {
      case "abandon": case "catch-up": case "checkpoint": case "fork": case "merge-back":
        return (await import("./forks.ts")).forkCommand(command, options, cfg);
      case "switch":
        return (await import("./launch.ts")).launchCommand(command, options, cfg, !!effort);
      case "detach":
        return console.log((await (await import("./terminalPlacement.ts")).changePlacement(cfg, true)).join("\n") || "nothing to detach");
      case "hold": case "holds": case "release":
        if (await (await import("./checkoutClient.ts")).tryCheckoutCommand(command, cfg, options)) return;
        return console.log(await blockCommand(command, cfg, options));
      case "capture": case "key": case "place": case "port": case "service":
        return console.log(await blockCommand(command, cfg, options));
    }
  });
}

export async function localSignalCommand(command: "send" | "ask" | "done" | "wait", args: string[]) {
  const { effort, raw } = splitLocalScope(args);
  await observeCliCommand(command, raw, async () => {
    const options = parse(command, raw);
    const cfg = loadInvocationConfig(command, options, effort);
    return console.log(await (await import("./signalClient.ts")).signalCommand(command, options, cfg));
  });
}
