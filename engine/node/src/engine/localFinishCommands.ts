import { parse, splitLocalScope } from "./args.ts";
import { observeCliCommand } from "./cliOutcome.ts";
import { loadInvocationConfig } from "./repairCommands.ts";

type LocalFinish = "checks" | "pr" | "proof" | "record" | "recorded" | "record-blocked";
type LocalUpkeep = "archive" | "close" | "reopen" | "retire" | "sweep";

export async function localFinishCommand(command: LocalFinish | LocalUpkeep, args: string[]) {
  const { effort, raw } = splitLocalScope(args);
  await observeCliCommand(command, raw, async () => {
    const options = parse(command, raw);
    const cfg = loadInvocationConfig(command, options, effort);
    switch (command) {
      case "checks": case "pr": case "proof": case "record": case "recorded": case "record-blocked":
        return (await import("./finishCli.ts")).finishCommand(cfg, command, options, effort);
      case "reopen": {
        const result = await (await import("./reopen.ts")).reopen(cfg, options.agent);
        if (options.json) return console.log(JSON.stringify(result));
        return console.log(result.reopened ? `reopened ${options.agent} in ${result.block}` : `${options.agent} is still open in ${result.block}`);
      }
      case "archive": case "close": case "retire": case "sweep":
        return (await import("./upkeep.ts")).modelCommand(command, raw, cfg, options);
    }
  });
}
