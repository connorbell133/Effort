// Standalone sample data for the browser preview.
import type { ArchivedBlock, Block, BlockDiff, BlockModels, BlockSession, ChatMessage, EffortHome, EffortSummary, Handoff, Note, PR, Profile, SettingRow, SlashCommand } from "./effort";
import starter from "../../../starter/burst.json" with { type: "json" };

const at = (time: string) => `2000-01-01T${time}:00Z`;
const id = "block:00000000-0000-4000-8000-000000000001";
export const portfolio: EffortSummary[] = [{
  name: "Demo", session: "Demo", host: "local", live: true, effort: true, problems: [], needs_you: 0,
  live_bursts: 0, merge_ready: 0, last_activity: at("12:00"), orchestrator: id, archived: null,
}];
const pr: PR = { repo: "example/demo", n: 1, title: "Add a sample greeting", url: "https://example.org/pull/1",
  state: "open", ci: "pass", review: null, merge_ready: false, tickets: [], block: id, via: "burst" };
const block = (b: Partial<Block> & Pick<Block, "id" | "name" | "role" | "state">): Block => ({
  folder: null,
  placed: true,
  host: "local",
  cwd: "/demo",
  ports: [],
  holds: [],
  now: "",
  task: "",
  ticket: null,
  prs: [],
  parent: null,
  profile: null,
  until: null,
  checks: [],
  unfinished: null,
  transcript: null,
  brief: null,
  report: null,
  branch: null,
  harness: null,
  since: null,
  ...b,
});

const demo: EffortHome = {
  name: "Demo", session: "Demo", host: "local", orchestrator: id, at: at("12:00"), prs: [pr], tickets: [], inbox: [],
  blocks: [block({id, name: "Orchestrator", role: "orchestrator", state: "idle", prs: [pr], transcript: "/demo/chat.jsonl", checkout: "/demo", checkout_role: "writer"})],
  checkouts: [{path: "/demo", main: "/demo", kind: "main", branch: "main", head: null, base: null, base_commit: null, parent: null,
    made_by: null, writer: "Orchestrator", helpers: [], writers: 1, blocks: [id], changes: 0, pr: null, orphan: false, missing: false}],
};
export function board(effort: string): EffortHome {
  if (effort === demo.name) return demo;
  const s = portfolio.find((e) => e.name === effort);
  return {
    name: effort,
    session: s?.session ?? effort,
    host: s?.host ?? "local",
    orchestrator: null,
    blocks: [],
    inbox: [],
    prs: [],
    tickets: [],
    at: s?.last_activity ?? at("16:42"),
  };
}


export const transcripts: Record<string, ChatMessage[]> = {
  [id]: [{id: "sample", at: at("12:00"), role: "assistant", text: "Ready to review the sample greeting."}],
};
export const TOOL_IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
export const archived: Record<string, ArchivedBlock[]> = {};
export const notes: Record<string, Note[]> = {};
export function handoff(effort: string): Handoff {
  const s = portfolio.find((e) => e.name === effort);
  const final = s?.archived ?? null;
  const home = board(effort);
  const blocks = home.blocks
    .filter((b) => b.role !== "cockpit")
    .flatMap((b) => [
      "",
      `### ${b.name} (${b.role}, ${b.state}, ${b.placed ? "placed" : "detached"})`,
      `- id \`${b.id}\`, dir \`${b.cwd || "-"}\``,
      ...(b.task ? [`- task ${b.task}`] : []),
      ...(b.prs.length ? [`- PRs ${b.prs.map((p) => `${p.repo}#${p.n} ${p.state.toUpperCase()}`).join(", ")}`] : []),
    ]);
  const open = home.prs.filter((p) => p.state === "open");
  const text = [
    `# Handoff: ${home.session} (${(final ?? at("16:45")).replace("T", " ").slice(0, 16)})`,
    "",
    "Regenerate with `rex-effort handoff`; add notes with `rex-effort note \"...\"`.",
    "",
    "## Blocks",
    ...(blocks.length ? blocks : ["", "- none"]),
    "",
    "## Open PRs",
    ...(open.length ? open.map((p) => `- ${p.repo}#${p.n} ${p.title} (ci ${p.ci ?? "-"}, review ${p.review ?? "-"})`) : ["- none"]),
    "",
    "## Notes",
    ...((notes[effort] ?? []).length ? [...notes[effort]!].reverse().map((n) => `${n.n}. ${n.at} ${n.text}`) : ["- none"]),
    "",
  ].join("\n");
  return { text, at: final ?? at("16:45"), final: Boolean(final) };
}

export function transcript(blockId: string): ChatMessage[] {
  return (transcripts[blockId] ??= []);
}

/** Shaped like `rex_effort.effort.settings(cfg)`; Python does not emit it as JSON yet. */

export const settings: SettingRow[] = Object.entries(starter.agents).flatMap(([name, fields]) =>
  Object.entries(fields).map(([key, value]) => ({area: "Harness " + name, key: `burst.agents.${name}.${key}`, value, source: "built-in", problem: ""})));
export const profiles: Profile[] = Object.entries(starter.profiles).map(([name, p]) => ({
  name, default: name === starter.default, agent: p.agent, kind: p.agent, command: p.agent,
  model: p.model, effort: p.effort, until: p.until, place: "place" in p ? "dir" : "worktree",
  dir: "dir" in p ? p.dir : null, shared: "shared" in p && p.shared, skills: [], prompt: p.prompt, source: {},
}));
export const screen = (blockId: string) => blockId === id ? "Ready." : "";
export const commands: SlashCommand[] = [{name: "model", description: "Select a model", source: "built-in"}];
export const models: BlockModels = { harness: "claude", models: [{id: "default", label: "Default", description: ""}],
  efforts: ["low", "medium", "high"], fast: false, current: {model: "default", effort: "medium", fast: false} };
export const session = (_id: string): BlockSession | null => null;
export const files: Record<string, string> = {"/fixture/README.md": "# Sample project"};
export const fixturePath = (p: string) => (p.startsWith("~/") ? `/fixture/home/${p.slice(2)}` : p.startsWith("/") ? p : `/fixture/${p.replace(/^\.\//, "")}`);

export const diff = (_cwd: string): BlockDiff => ({source: null, base: null, branch: null, files: [], note: null});
