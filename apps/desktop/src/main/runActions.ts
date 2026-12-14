import type { cli as runCli } from "./cli.ts";
import type { changed as notifyChange } from "./rexConnection.ts";

export function createRunAction(cli: typeof runCli, changed: typeof notifyChange) {
  return async function run(effort: string, fromBlockId: string, cwd: string, command: string) {
    const label = `run ${command.split("\n")[0]!.replace(/[/\s]+/g, " ").trim().slice(0, 40)}`;
    const out = JSON.parse(
      await cli("rex", "window", "new", "-s", fromBlockId, label, ...(cwd ? ["-c", cwd] : []), "--focus=false", "--json", "--", "zsh", "-ilc", `${command}\nexec zsh -il`),
    ) as { block_ids: string[] };
    changed({ effort });
    return out.block_ids[0]!;
  };
}
