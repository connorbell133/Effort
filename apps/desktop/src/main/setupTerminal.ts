import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SetupAction } from "../../../../engine/node/src/shared/setup.ts";

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
export function setupAction(id: unknown, kind: string, root: string, home: string, host: string): SetupAction {
  const effort = `${quote(join(root, "bin/rex-effort"))}`;
  const install = (binary: string, command: string, website: string) => `if command -v ${binary} >/dev/null 2>&1; then\n  ${binary} --version\nelif command -v brew >/dev/null 2>&1; then\n  ${command}\nelse\n  open ${quote(website)}\nfi`;
  switch (id) {
    // One statement per line, as in install(): zsh's url-quote-magic escapes a pasted `;` after a URL, so a one-line
    // `else open URL; fi` waits at `else>` forever.
    case "rex": return {label:"Set up Rex",command:`if command -v rex >/dev/null 2>&1; then\n  rex version\nelse\n  open 'https://www.superlogical.com/rex'\nfi`};
    case "rex-link": return {label:"Connect Rex",command:`open -a Rex\nenv REX_EFFORT_HOME=${quote(home)} ${effort} serve --install`};
    case "github": return {label:"Set up GitHub CLI",command:install("gh","brew install gh","https://cli.github.com")};
    case "github-auth": return {label:"Sign in to GitHub",command:`gh auth login --hostname ${quote(host)}`};
    case "codex-install":
    case "claude-install":
    case "harness": {
      const agent = id === "harness" ? kind : id === "codex-install" ? "codex" : "claude";
      if (agent === "claude") return {label:"Set up Claude",command:install("claude","brew install --cask claude-code","https://code.claude.com/docs/en/quickstart")};
      if (agent === "codex") return {label:"Set up Codex",command:install("codex","brew install --cask codex","https://developers.openai.com/codex/cli")};
      return {label:"Check harness settings",command:`env REX_EFFORT_HOME=${quote(home)} ${effort} settings --global --problems`};
    }
    case "codex-login": return {label:"Sign in to Codex",command:"codex login"};
    case "claude-login": return {label:"Sign in to Claude",command:"claude auth login"};
    case "codex-daemon": return {label:"Start Codex daemon",command:"codex app-server daemon start"};
    case "harness-auth":
      if (kind === "claude") return {label:"Sign in to Claude",command:"claude auth login"};
      if (kind === "codex") return {label:"Sign in to Codex",command:"codex login"};
      break;
    case "skills":
      if (kind === "claude") return {label:"Set up Effort plugin",command:`claude plugin marketplace add ${quote(root)}\nclaude plugin install re@rex-effort --scope user\nclaude plugin enable re@rex-effort --scope user`};
      if (kind === "codex") return {label:"Set up Effort skill",command:`mkdir -p "$HOME/.agents/skills"\nln -s ${quote(join(root,"skills/rex-effort"))} "$HOME/.agents/skills/rex-effort"`};
      break;
    case "linear": return {label:"Set up Linear",command:"open 'https://linear.app/settings/account/security'\nprintf '%s\\n' 'Create a personal API key in Linear, then paste it into Effort → Settings → Setup → Linear API key. Do not paste it into this terminal.'"};
  }
  throw Error("Unknown setup action");
}
export function setupTerminalScript(action: SetupAction): string {
  return `#!/bin/sh\n# This file contains setup commands only, never credentials.\nrm -f -- "$0"\nrmdir -- "$(dirname -- "$0")" 2>/dev/null || true\nprintf '%s\\n' ${quote(action.label)} '' ${quote(action.command)} '' 'Press Enter to run these commands, or Ctrl-C to cancel.'\nIFS= read -r reply || exit\n[ -z "$reply" ] || exit\n(\nset -e\n${action.command}\n)\nresult=$?\nprintf '\\n%s\\n' "Finished with exit code $result. Return to Effort and choose Check again." 'Press Enter to close.'\nIFS= read -r reply\n`;
}
/** Only fixed setup IDs reach this adapter; native Terminal is independent of Rex and any effort. */
export async function openSetupTerminal(action: SetupAction, openPath: (path: string) => Promise<string>) {
  const dir = await mkdtemp(join(tmpdir(),"effort-setup-"));
  const file = join(dir,"Effort setup.command");
  try {
    await writeFile(file,setupTerminalScript(action),{mode:0o700});
    if (await openPath(file)) throw Error();
  } catch {
    await rm(dir,{recursive:true,force:true});
    throw Error("Could not open Terminal. Copy the setup command and run it in your terminal.");
  }
}
