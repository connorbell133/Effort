import { readFileSync } from "node:fs";
import { parse, splitLocalScope } from "./args.ts";
import { note } from "./localCommands.ts";
import { projectConfig, projectConfigUpdate } from "./projectConfig.ts";
import { isOfflineRepair, loadInvocationConfig, repairCommand } from "./repairCommands.ts";
import { observeCliCommand } from "./cliOutcome.ts";

export async function administrationCommand(command: string, args: string[]) {
  const { effort, raw } = splitLocalScope(args);
  await observeCliCommand(command, raw, async () => {
    const options = parse(command, raw);
    if (isOfflineRepair(command)) {
      const { output, exitCode } = await repairCommand(command, options, effort, () => readFileSync(0, "utf8"));
      console.log(output.kind === "json" ? JSON.stringify(output.value) : output.text);
      if (exitCode) process.exitCode = exitCode;
      return;
    }
    if (command === "project-lead" && options.repo !== undefined && effort) throw Error("Choose either --repo or -e");
    const cfg = loadInvocationConfig(command, options, effort);
    switch (command) {
      case "note":
        return console.log(note(cfg, options));
      case "project-config": {
        const result = options.update === undefined ? projectConfig(cfg) : projectConfigUpdate(cfg, JSON.parse(options.update));
        return console.log(JSON.stringify(result, null, 2));
      }
      case "new": case "open": case "project-lead": case "recorder-add":
        return (await import("./launch.ts")).launchCommand(command, options, cfg, !!effort);
      case "tui":
        return (await import("./boardTui.ts")).tuiCommand(cfg);
      default:
        throw Error("Unsupported local effort administration command: " + command);
    }
  });
}
