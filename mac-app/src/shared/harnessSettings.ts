import type { SettingRow } from "./effort.ts";

export type Source = "project" | "effort" | "global" | "built-in";

export interface Valued {
  value: unknown;
  source: Source;
  problem: string;
}

export interface Agent {
  name: string;
  fields: Partial<Record<string, Valued>>;
  /** Screen text → key, answered once while the harness starts. The text may hold dots, so it is never split. */
  dialogs: Array<{ text: string } & Valued>;
}

export const valued = (r: SettingRow): Valued => ({ value: r.value, source: (r.source || "built-in") as Source, problem: r.problem });

/** The harnesses, in the order the rows list them. */
export function agentsFrom(rows: readonly SettingRow[]): Agent[] {
  const out = new Map<string, Agent>();
  for (const r of rows) {
    const m = /^burst\.agents\.([^.]+)(?:\.(.*))?$/.exec(r.key);
    if (!m) continue;
    const [, name, rest = ""] = m;
    const a = out.get(name!) ?? { name: name!, fields: {}, dialogs: [] };
    out.set(name!, a);
    if (rest.startsWith("dialogs.")) a.dialogs.push({ text: rest.slice("dialogs.".length), ...valued(r) });
    else if (rest && rest !== "dialogs") a.fields[rest] = valued(r); // "dialogs" alone: an empty {}
  }
  return [...out.values()];
}

/** A harness's executable: its command's first word, for the PATH check. */
export function executable(cmd: unknown): string | null {
  return typeof cmd === "string" ? (cmd.trim().split(/\s+/)[0] ?? null) || null : null;
}

/** A profile passes its model on the command line or in a daemon-backed thread/start. */
export function takesProfileModel(agent: Agent | undefined): boolean {
  if (!agent) return false;
  const flag = agent.fields.model?.value;
  return (typeof flag === "string" && flag.includes("{model}")) ||
    Boolean(agent.fields.resume?.value && Object.keys(agent.fields).some(k => k.startsWith("thread.")));
}
