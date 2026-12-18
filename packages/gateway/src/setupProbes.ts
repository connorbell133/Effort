import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { EngineLink } from "./engineAvailability.ts";

/** The renderer's setup row and snapshot (`@effort/ui/setup`), restated so the gateway does not import UI code. */
export type SetupState = "ready" | "missing" | "attention" | "unknown" | "optional";
export interface SetupItem {
  id: string;
  label: string;
  state: SetupState;
  detail: string;
  required: boolean;
  evidence?: string;
  action?: { label: string; command: string };
}
export interface SetupSnapshot {
  checkedAt: string;
  items: SetupItem[];
  canManageLinearKey: boolean;
  canOpenSetupTerminal: boolean;
  linearSource: "saved" | "environment" | "none" | "unavailable";
  engineRefreshPending: boolean;
}

/** The part of the SDK's setting row the harness check reads. */
export type SettingRow = { key: string; value?: unknown };

export interface Probe { code: number | null; out: string; missing?: boolean }
export type RunProbe = (cmd: string, args: string[]) => Promise<Probe>;
export const runProbe: RunProbe = (cmd, args) => new Promise(resolve => {
  execFile(cmd, args, { timeout: 5000, maxBuffer: 65536 }, (e: any, stdout, stderr) => resolve({ code: e ? typeof e.code === "number" ? e.code : null : 0, out: stdout || (cmd === "codex" ? stderr : "") || "", missing: e?.code === "ENOENT" }));
});

const run = promisify(execFile);
let pathReady: Promise<void> | undefined;
/**
 * A GUI app or login agent starts with launchd's bare PATH; add the user's login shell PATH so native Rex and
 * harness commands resolve. The inherited entries stay first, so a PATH set by whoever launched us still wins.
 */
export function loginPath() {
  const home = process.env.HOME || homedir();
  return pathReady ??= run(process.env.SHELL || "/bin/zsh", ["-ilc", 'printf "\\000__PATH__%s\\000" "$PATH"'], { timeout: 10_000 })
    .then(({ stdout }) => stdout.match(/\0__PATH__([^\0]*)\0/)?.[1]?.split(":") ?? [])
    .catch(() => [join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"])
    .then((login) => {
      const dirs = [...(process.env.PATH ?? "").split(":"), ...login];
      if (process.platform === "darwin")
        dirs.push(join(home, "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS"));
      process.env.PATH = [...new Set(dirs.filter(d => isAbsolute(d) && !d.includes(":")))].join(":") || "/usr/bin:/bin";
    });
}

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

export interface HarnessSetup {
  default?: string;
  profiles?: Record<string, { agent?: string }>;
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
    profiles: { [profile]: { agent } },
    agents: { [agent]: { kind: read("agents." + agent + ".kind"), cmd: read("agents." + agent + ".cmd") } },
  };
}

export function setupHarnessKind(conf: HarnessSetup) {
  const profile = conf.profiles?.[conf.default ?? ""] ?? {}, harness = conf.agents?.[profile.agent || "claude"] ?? {};
  const kind = harness.kind || profile.agent || "claude";
  return (kind === "claude" || kind === "codex") && new RegExp(`^${kind}(?:\\s|$)`).test(harness.cmd || "") ? kind : "custom";
}

export type DiscoverSkills = (kind: "claude" | "codex") => Promise<boolean>;

/** The fixed local version and authentication probes, shared with the private native Setup helper. */
export async function harnessProbeItems(run: RunProbe, kind: "claude" | "codex", name: string): Promise<[SetupItem, SetupItem]> {
  const tool = await toolItem("harness", `Default harness (${name})`, kind, run);
  tool.required = false;
  const auth: SetupItem = {id:"harness-auth",label:`${kind} authentication`,state:"unknown",required:false,detail:`Run ${kind === "claude" ? "claude auth login" : "codex login"}, then check again.`};
  if (tool.state === "ready") {
    const r = await run(kind, kind === "claude" ? ["auth", "status", "--json"] : ["login", "status"]);
    const ready = kind === "claude" ? json(r.out)?.loggedIn === true : /^\s*logged in(?: using\b|\s*$)/im.test(r.out);
    auth.state = r.code === 0 && ready ? "ready" : "unknown";
    if (auth.state === "ready") auth.evidence = "CLI sign-in verified";
    if (auth.state === "ready") auth.detail = "Harness reports an authenticated account; no agent turn was run.";
  }
  return [tool, auth];
}

export async function harnessItems(run: RunProbe, c: HarnessSetup, discover: DiscoverSkills): Promise<SetupItem[]> {
  const p = c.profiles?.[c.default ?? ""] ?? {};
  const name = p.agent || "claude", h = c.agents?.[name] ?? {};
  const kind = h.kind || name;
  // Only standard commands have known read-only status contracts. Never execute custom wrappers.
  if ((kind !== "codex" && kind !== "claude") || !new RegExp(`^${kind}(?:\\s|$)`).test(h.cmd || ""))
    return [{id:"harness", label:"Default harness",state:"unknown",required:false,detail:"Custom command: verify installation, authentication and Effort skills in Settings → Agents."}];
  const [tool, auth] = await harnessProbeItems(run, kind, name);
  const available = await discover(kind);
  return [tool,auth,{id:"skills",label:kind === "claude" ? "Effort plugin" : "Effort skill",required:false,evidence:available ? "Effort commands discovered" : undefined,state:available?"ready":"missing",detail:available?"Effort commands discovered; hook execution was not tested.":kind === "claude"?"Install and enable re@rex-effort in Claude Code (see README).":"Link the rex-effort skill into ~/.agents/skills (see README)."}];
}

/** The Rex link row while this host's engine is not running. */
export const ENGINE_NOT_RUNNING = "The Effort engine on this host is not running, so its Rex link can't be checked. Open the Effort app on this host, or run `rex-effort serve --install`, then check again.";

/** Rex, its link to the engine, GitHub and the default harness: the checks every host shares. */
export async function toolSetupItems(link: boolean | EngineLink, settings: () => Promise<readonly SettingRow[]>, discover: DiscoverSkills,
  run: RunProbe = runProbe): Promise<{ items: SetupItem[]; kind: ReturnType<typeof setupHarnessKind> }> {
  await loginPath();
  const config = settings().then(setupHarnessConfig);
  const linked = link === true || link === "ready";
  // With no engine there is no link to check, and Rex is not the cause: say so instead of sending the person to Rex.
  const noEngine = link === "disconnected";
  const groups = await Promise.allSettled([
    toolItem("rex", "Rex installed", "rex", run).then(async tool => {
      const probe = !linked && !noEngine && tool.state === "ready" ? await run("rex",["session","list","--json"]) : null;
      return [tool, { id:"rex-link",label:"Rex server / Effort link",required:true,state:linked?"ready":"unknown",evidence:linked?"Live Effort link verified":undefined,detail:linked?"Effort link connected.":noEngine?ENGINE_NOT_RUNNING:probe?.code===0?"Rex server reachable; Effort link disconnected.":"Cannot verify server connection. Open Rex and check the Effort service; no restart was attempted." } as SetupItem];
    }),
    githubItems(run), config.then(value => harnessItems(run, value, discover)),
  ]);
  const items = groups.flatMap((g,i) => g.status === "fulfilled" ? g.value : [{id:["rex","github","harness"][i]!,label:["Rex","GitHub","Default harness"][i]!,state:"unknown" as const,required:i !== 2,detail:"Status check unavailable. Check again."}]);
  return { items, kind: setupHarnessKind(await config.catch((): HarnessSetup => ({}))) };
}

/**
 * The gateway's setup check: the shared tool checks, with Linear reported from the environment only. The saved
 * Keychain key and the setup terminal belong to the desktop app, so this snapshot never offers to manage them.
 */
export async function gatewaySetup(link: boolean | EngineLink, settings: () => Promise<readonly SettingRow[]>, discover: DiscoverSkills,
  run: RunProbe = runProbe): Promise<SetupSnapshot> {
  const { items } = await toolSetupItems(link, settings, discover, run);
  const inherited = !!process.env.LINEAR_API_KEY;
  items.push({ id: "linear", label: "Linear", required: false, state: "optional",
    detail: inherited ? "An inherited LINEAR_API_KEY is set. Validate or replace the key in the Effort desktop app."
      : "Optional for local briefs and non-Linear work. Save a key in the Effort desktop app, or set LINEAR_API_KEY." });
  return { checkedAt: new Date().toISOString(), items, linearSource: inherited ? "environment" : "none",
    canManageLinearKey: false, canOpenSetupTerminal: false, engineRefreshPending: false };
}
