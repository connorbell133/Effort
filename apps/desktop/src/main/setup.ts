import { execFile } from "node:child_process";
import { setupAction } from "./setupTerminal.ts";
import { effortHome } from "../../../../engine/node/src/engine/core.ts";
import { homedir } from "node:os";
import type { SettingRow } from "@effort/client-ts";
import type { SetupItem, SetupSnapshot } from "../../../../engine/node/src/shared/setup.ts";
import { keychainStore, validateLinearKey } from "../../../../engine/node/src/node/linearCredential.ts";
import { claudeCommands, codexCommands } from "../../../../engine/node/src/adapters/commands.ts";
import { loginPath } from "./cli.ts";
import { effortRoot } from "./appPath.ts";

export interface Probe { code: number | null; out: string; missing?: boolean }
export type RunProbe = (cmd: string, args: string[]) => Promise<Probe>;
export const runProbe: RunProbe = (cmd, args) => new Promise(resolve => {
  execFile(cmd, args, { timeout: 5000, maxBuffer: 65536 }, (e: any, stdout, stderr) => resolve({ code: e ? typeof e.code === "number" ? e.code : null : 0, out: stdout || (cmd === "codex" ? stderr : "") || "", missing: e?.code === "ENOENT" }));
});
function json(value: string): any { try { return JSON.parse(value); } catch { return null; } }
export function githubAuthenticated(p: Probe, host: string): boolean {
  const accounts = json(p.out)?.hosts?.[host];
  return p.code === 0 && Array.isArray(accounts) && accounts.some(a => a.active === true && a.state === "success" && !a.error);
}
export async function toolItem(id: string, label: string, cmd: string, run: RunProbe): Promise<SetupItem> {
  const r = await run(cmd, cmd === "rex" ? ["version"] : ["--version"]);
  const version = r.out.split("\n")[0]?.match(/\b\d{1,6}\.\d{1,6}(?:\.\d{1,6})?(?:[-+][A-Za-z0-9.-]+)?\b/)?.[0];
  const ready = r.code === 0 && !!version;
  return { id, label, required: true, state: r.missing ? "missing" : ready ? "ready" : "unknown", evidence:ready ? `v${version}` : undefined, detail: r.missing ? `Install ${cmd}, then check again.` : ready ? "Executable and version verified." : "Could not verify the version; command failed, timed out or returned an unsupported response." };
}
export async function githubItems(run: RunProbe, host = process.env.GH_HOST || "github.com"): Promise<SetupItem[]> {
  const tool = await toolItem("github", "GitHub CLI", "gh", run);
  const auth = { id: "github-auth", label: "GitHub authentication", required: true, state: "unknown", detail: "Install gh, then run gh auth login. Repository permissions are not checked." } as SetupItem;
  if (tool.state === "ready") {
    const p = await run("gh", ["auth", "status", "--active", "--hostname", host, "--no-refresh", "--json", "hosts"]);
    const authenticated = githubAuthenticated(p, host);
    // JSON auth status can exit zero despite errors. Confirm API identity without reflecting it.
    const identity = authenticated ? await run("gh", ["api", "--hostname", host, "user", "--jq", ".id"]) : null;
    auth.state = authenticated && identity?.code === 0 && /^\d+\s*$/.test(identity.out) ? "ready" : "attention";
    if (auth.state === "ready") auth.evidence = "Active account · API identity verified";
    auth.detail = auth.state === "ready" ? "Active account authenticated. Repository permissions are not checked." : "Could not verify the active account. Run gh auth login, then check again.";
  }
  return [tool, auth];
}
interface HarnessSetup {
  default?: string;
  profiles?: Record<string, { agent?: string; plugin?: string }>;
  agents?: Record<string, { kind?: string; cmd?: string }>;
}

export function setupHarnessConfig(rows: readonly SettingRow[]): HarnessSetup {
  const values = new Map(rows.map(row => [row.key, row.value]));
  const read = (key: string) => {
    const value = values.get("burst." + key);
    return typeof value === "string" ? value : undefined;
  };
  const profile = read("default") ?? "";
  const agent = read("profiles." + profile + ".agent") || "claude";
  return {
    default: profile,
    profiles: { [profile]: { agent, plugin: read("profiles." + profile + ".plugin") } },
    agents: { [agent]: { kind: read("agents." + agent + ".kind"), cmd: read("agents." + agent + ".cmd") } },
  };
}

export function setupHarnessKind(conf: HarnessSetup) {
  const profile = conf.profiles?.[conf.default ?? ""] ?? {}, harness = conf.agents?.[profile.agent || "claude"] ?? {};
  const kind = harness.kind || profile.agent || "claude";
  return (kind === "claude" || kind === "codex") && new RegExp(`^${kind}(?:\\s|$)`).test(harness.cmd || "") ? kind : "custom";
}

export async function harnessItems(run: RunProbe, c: HarnessSetup, home = homedir()): Promise<SetupItem[]> {
  const p = c.profiles?.[c.default ?? ""] ?? {};
  const name = p.agent || "claude", h = c.agents?.[name] ?? {};
  const kind = h.kind || name;
  // Only standard commands have known read-only status contracts. Never execute custom wrappers.
  if (!["codex", "claude"].includes(kind) || !new RegExp(`^${kind}(?:\\s|$)`).test(h.cmd || ""))
    return [{id:"harness", label:"Default harness",state:"unknown",required:false,detail:"Custom command: verify installation, authentication and Effort skills in Settings → Agents."}];
  const tool = await toolItem("harness", `Default harness (${name})`, kind, run);
  tool.required = false;
  const auth: SetupItem = {id:"harness-auth",label:`${kind} authentication`,state:"unknown",required:false,detail:`Run ${kind === "claude" ? "claude auth login" : "codex login"}, then check again.`};
  if (tool.state === "ready") {
    const r = await run(kind, kind === "claude" ? ["auth", "status", "--json"] : ["login", "status"]);
    const ready = kind === "claude" ? json(r.out)?.loggedIn === true : /logged in/i.test(r.out);
    auth.state = r.code === 0 && ready ? "ready" : "unknown";
    if (auth.state === "ready") auth.evidence = "CLI sign-in verified";
    if (auth.state === "ready") auth.detail = "Harness reports an authenticated account; no agent turn was run.";
  }
  const commands = kind === "claude" ? await claudeCommands({home,cwd:"",pluginDirs:p.plugin ? [p.plugin] : []}) : await codexCommands(home);
  const available = kind === "claude" ? commands.some(c=>c.name === "re:effort-status") : commands.some(c=>c.name === "rex-effort");
  return [tool,auth,{id:"skills",label:kind === "claude" ? "Effort plugin" : "Effort skill",required:false,evidence:available ? "Effort commands discovered" : undefined,state:available?"ready":"missing",detail:available?"Effort commands discovered; hook execution was not tested.":kind === "claude"?"Install and enable re@rex-effort in Claude Code (see README).":"Link the rex-effort skill into ~/.agents/skills (see README)."}];
}
export async function collectSetup(
  link: boolean, pending: boolean, settings: () => Promise<SettingRow[]>, run: RunProbe = runProbe,
): Promise<SetupSnapshot> {
  await loginPath();
  const config = settings().then(setupHarnessConfig);
  const groups = await Promise.allSettled([
    toolItem("rex", "Rex installed", "rex", run).then(async tool => {
      const probe = !link && tool.state === "ready" ? await run("rex",["session","list","--json"]) : null;
      return [tool, { id:"rex-link",label:"Rex server / Effort link",required:true,state:link?"ready":"unknown",evidence:link?"Live Effort link verified":undefined,detail:link?"Effort link connected.":probe?.code===0?"Rex server reachable; Effort link disconnected.":"Cannot verify server connection. Open Rex and check the Effort service; no restart was attempted." } as SetupItem];
    }),
    githubItems(run), config.then(value => harnessItems(run, value)),
  ]);
  const items = groups.flatMap((g,i) => g.status === "fulfilled" ? g.value : [{id:["rex","github","harness"][i]!,label:["Rex","GitHub","Default harness"][i]!,state:"unknown" as const,required:i !== 2,detail:"Status check unavailable. Check again."}]);
  const stored = await keychainStore().read();
  const source = stored.state === "saved" ? "saved" : stored.state === "unavailable" ? "unavailable" : process.env.LINEAR_API_KEY ? "environment" : "none";
  let state: SetupItem["state"] = "optional";
  let detail = "Optional for local briefs and non-Linear work. No key configured.";
  if (source === "unavailable") {state="unknown";detail="Keychain access unavailable. Unlock or allow access, then check again.";}
  else if (source !== "none") {
    try {await validateLinearKey(stored.state === "saved" ? stored.key : process.env.LINEAR_API_KEY); state="ready"; detail=`${source === "saved" ? "Saved Keychain" : "Inherited environment"} key validated. Project access is not checked.`;}
    catch {state="attention";detail="Linear identity check failed. Check the key and connection; previous saved key is unchanged.";}
  }
  items.push({id:"linear",label:"Linear",required:false,state,detail,evidence:state === "ready" ? "API identity verified" : undefined});
  const kind = setupHarnessKind(await config.catch((): HarnessSetup => ({})));
  for (const item of items) item.action = setupAction(item.id,kind,effortRoot(),effortHome,process.env.GH_HOST || "github.com");
  return {checkedAt:new Date().toISOString(),items,linearSource:source,canManageLinearKey:process.platform === "darwin",canOpenSetupTerminal:process.platform === "darwin",engineRefreshPending:pending};
}
