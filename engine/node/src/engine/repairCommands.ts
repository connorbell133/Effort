import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { command, loadBurst, profiles, promptInfo, resolveProfile, settings, shellJoin, writePrompt } from "./burst.ts";
import { defaults, effortHome, initConfig, loadConfig, scope, sessionId, sessionLabel, type Bag } from "./core.ts";
import { config } from "./localCommands.ts";
import { installedEngineExecutable } from "../node/installedEngine.ts";
import { withProjectResolution } from "./projectConfig.ts";

const commands = ["config", "doctor", "init", "profiles", "prompt", "scorecard", "settings"] as const;
type RepairCommand = (typeof commands)[number];
type Output = { kind: "text"; text: string } | { kind: "json"; value: unknown };
type Reply = { output: Output; exitCode?: 1 };
const text = (value: string): Output => ({ kind: "text", text: value });
const json = (value: unknown): Output => ({ kind: "json", value });

export const isOfflineRepair = (name: string): name is RepairCommand => commands.some(command => command === name);

/** Explicit paths and the no-Rex defaults retain their existing CLI scope. */
export function loadInvocationConfig(cmd: string, a: Bag, effort: string): Bag {
  const global = { ...structuredClone(defaults), session: "", name: "" };
  const independent = ["portfolio", "new", "supervise"].includes(cmd) || (cmd === "project-lead" && a.repo !== undefined) || (a.glob && cmd === "settings");
  let cfg: Bag = global;
  if (!independent) {
    try {
      cfg = loadConfig(effort);
    } catch (err) {
      const unavailable =
        ((err as NodeJS.ErrnoException).code === "ENOENT" &&
          (err as NodeJS.ErrnoException).syscall?.startsWith("spawnSync rex")) ||
        (err instanceof Error && /^(rex:|not in a Rex session)/.test(err.message));
      if (!unavailable || effort || !(["profiles", "settings", "burst"].includes(cmd) || (cmd === "config" && a.glob)))
        throw err;
    }
  }
  return cfg;
}

/** Host diagnosis is read-only with respect to the engine owner. */
export async function installedDiagnosis(effort: string): Promise<{ session: string; problems: string[] }> {
  installedEngineExecutable();
  return withProjectResolution(async () => {
    const cfg = loadInvocationConfig("doctor", {}, effort);
    if (cfg.session) try { scope(cfg); } catch { /* Reports still work when scope cannot be observed. */ }
    const { doctor } = await import("./model.ts");
    return { session: cfg.session, problems: doctor(cfg) };
  });
}

async function readPrivateDiagnosis(effort: string): Promise<{ session: string; problems: string[] }> {
  const executable = installedEngineExecutable();
  const incompatible = () => Object.assign(Error("The installed Effort engine does not support local diagnosis. Reinstall Effort."), { exitCode: 78 });
  let stdout: string;
  try {
    ({ stdout } = await promisify(execFile)(process.execPath, [executable, "doctor", effort], {
      encoding: "utf8", maxBuffer: 4 << 20,
    }));
  } catch (error) {
    const failure = error as { code?: unknown; stderr?: string; message?: string };
    const problem = failure.stderr?.trimEnd() || failure.message;
    if (/^Unknown engine command: doctor\b/.test(problem ?? "")) throw incompatible();
    throw Object.assign(Error(problem), { exitCode: typeof failure.code === "number" ? failure.code : 1 });
  }
  try {
    const result = JSON.parse(stdout);
    if (typeof result?.session === "string" && Array.isArray(result.problems) &&
        result.problems.every((problem: unknown) => typeof problem === "string")) return result;
  } catch { /* A private executable that answered in a different format cannot be used. */ }
  throw incompatible();
}

function settingsOutput(cfg: Bag, a: Bag): Output {
  const rows = settings(a.glob ? { ...defaults, session: "", name: "" } : cfg).filter(
    r => (!a.filter || r.key.includes(a.filter)) && (!a.problems || r.problem),
  );
  if (a.json) return json(rows);
  const lines: string[] = [];
  for (const [i, row] of rows.entries()) {
    if (!i || row.area !== rows[i - 1]!.area) lines.push("\n" + row.area);
    const value = typeof row.value === "string" ? row.value : JSON.stringify(row.value)!;
    lines.push("  " + row.key.padEnd(44) + " " + row.source.padEnd(9) + " " + value.slice(0, 90) +
      (row.problem ? "\n  " + " ".repeat(44) + " !! " + row.problem : ""));
  }
  lines.push(rows.length + " settings, " + rows.filter(row => row.problem).length +
    " with a problem. Change one: rex-effort config set KEY VALUE (--global for every effort)");
  return text(lines.join("\n"));
}

function profilesOutput(cfg: Bag, a: Bag): Output {
  if (a.json) return json(profiles(cfg));
  const conf = loadBurst(cfg);
  const lines = Object.keys(conf.profiles).map(name => {
    const profile = resolveProfile(conf, name);
    return (conf.default === name ? "* " : "  ") + name.padEnd(12) + " until " + profile.until.padEnd(9) + " " +
      profile.place.padEnd(9) + " " + shellJoin(command(conf, profile)) +
      (profile.skills.length ? "  skills: " + profile.skills.join(", ") : "");
  });
  lines.push("harnesses: " + Object.keys(conf.agents).join(", "), "finish modes: " + Object.keys(conf.finish).join(", "),
    "global: " + join(effortHome, "burst.json"));
  return text(lines.join("\n"));
}

/** Local repair and inspection reuse the engine's file locks and account-scoped consent. */
export async function repairCommand(cmd: RepairCommand, a: Bag, effort: string, stdin: () => string): Promise<Reply> {
  if (cmd === "scorecard") return { output: await (await import("./scorecardCli.ts")).scorecardCommand(a, effort, stdin) };
  if (cmd === "init")
    return { output: text(initConfig(sessionLabel(sessionId(effort.endsWith(".json") || effort.includes("/") ? "" : effort)))) };
  if (cmd === "doctor") {
    const { session, problems } = await readPrivateDiagnosis(effort);
    if (a.json) return { output: json({ problems }) };
    return { output: text(problems.join("\n") || session + ": nothing broken"), ...(problems.length ? { exitCode: 1 } : {}) };
  }
  const cfg = loadInvocationConfig(cmd, a, effort);
  if (cmd === "config") return { output: text(config(cfg, a)) };
  if (cmd === "settings") return { output: settingsOutput(cfg, a) };
  if (cmd === "profiles") return { output: profilesOutput(cfg, a) };
  const conf = loadBurst(cfg);
  if (a.text !== undefined || a.unset) return { output: text(writePrompt(conf, a.name, a.unset ? null : a.text)) };
  const info = promptInfo(conf, a.name);
  return { output: a.json ? json(info) : text(info.text) };
}
