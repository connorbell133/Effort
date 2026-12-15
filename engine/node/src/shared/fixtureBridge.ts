import { imageMime, isImageName } from "./attachments.ts";
import type { Bridge } from "./effort";
import { sampleProfiles, sampleSettings, writeSetting } from "./fixtureConfig.ts";
import * as fixtures from "./fixtures.ts";
import { availableActions } from "./checkoutActions.ts";
import commands from "../engine/commands.json" with { type: "json" };

// In a plain browser there is no preload: serve fixtures, and let send() append to them so the composer works.
const listeners = new Set<Parameters<Bridge["onChange"]>[0]>();
const fixtureUploads = new Map<string, string>();
export const fixtureBridge: Bridge = {
  setupStatus: async () => ({checkedAt:new Date().toISOString(),items:[{id:"sample",label:"Sample setup",required:true,state:"unknown",detail:"Connect to the desktop app to check setup."}],linearSource:"none",canManageLinearKey:false,canOpenSetupTerminal:false,engineRefreshPending:false}),
  openSetupTerminal: async () => {throw Error("Open setup commands in the native desktop app")},
  saveLinearKey: async () => {throw Error("Unavailable in sample data")},
  removeLinearKey: async () => {throw Error("Unavailable in sample data")},
  portfolio: async () => fixtures.portfolio,
  board: async (effort) => fixtures.board(effort),
  transcript: async (blockId) => [...fixtures.transcript(blockId)],
  // The whole of it each time: replaces what the chat holds.
  transcriptSlice: async (blockId) => {
    const t = fixtures.transcript(blockId);
    return { log: "fixture", rev: t.length, total: t.length, start: 0, messages: [...t], changed: [] };
  },
  async send(effort, blockId, text) {
    // A picker's command applies at once, as Claude Code's does, and leaves no chat line.
    const [, cmd, arg] = /^\/(model|effort|fast) (\S+)$/.exec(text) ?? [];
    if (cmd) {
      const c = fixtures.models.current;
      if (cmd === "model") c.model = fixtures.models.models.find((m) => m.id === arg)?.label ?? arg!;
      else if (cmd === "effort") c.effort = arg!;
      else c.fast = arg === "on";
      for (const cb of listeners) cb({ effort, block: blockId });
      return;
    }
    const t = fixtures.transcript(blockId);
    t.push({ id: `sent-${t.length}`, role: "user", text, at: new Date().toISOString() });
    for (const cb of listeners) cb({ effort, block: blockId });
  },
  // Uploads stay in memory: the path answered names the data URL `file` serves.
  async upload(effort, blockId, name, base64) {
    const path = `/fixture/rex-effort/${effort}/uploads/${blockId.slice(-8)}/${Date.now()}-${name}`;
    fixtureUploads.set(path, `data:${isImageName(name) ? imageMime(name) : "application/octet-stream"};base64,${base64}`);
    return path;
  },
  toolImage: async () => fixtures.TOOL_IMAGE,
  // Sample data has no model: the mic button records and inserts a fixed line, so it can be tried without this Mac.
  dictation: async () => ({ state: "ready", bytes: 269_674_144 }),
  dictate: async () => ({ text: "Sample dictation." }),
  file: async (path) => fixtureUploads.get(path) ?? Promise.reject(new Error(`not an uploaded image: ${path}`)),
  findFiles: async (_effort, _blockId, paths) => paths.map((p) => (fixtures.fixturePath(p) in fixtures.files ? fixtures.fixturePath(p) : null)),
  async readFile(_effort, _blockId, path) {
    const p = fixtures.fixturePath(path);
    const text = fixtures.files[p];
    if (text === undefined) throw new Error(`${path}: no such file`);
    return { path: p, kind: "text", text, truncated: false, mtime: new Date().toISOString() };
  },
  openInRex: async () => { throw Error("Sample blocks cannot open in Rex."); },
  reopen: async () => { throw Error("Sample blocks cannot reopen."); },
  commands: async () => fixtures.commands,
  capture: async (blockId) => fixtures.screen(blockId),
  models: async () => structuredClone(fixtures.models),
  session: async (blockId) => fixtures.session(blockId),
  async diff(effort, blockId) {
    const b = fixtures.board(effort).blocks.find((x) => x.id === blockId) ?? fixtures.archived[effort]?.find((x) => x.id === blockId);
    return fixtures.diff(b?.cwd ?? "");
  },
  run: async () => `block:fixture-run-${Date.now().toString(36)}`,
  // Session actions, so the dashboard's Setup and header actions can be tried without the main process.
  settings: async (effort, global) => sampleSettings(effort, global),
  profileModels: async kind => kind === "claude" ? fixtures.models.models :
    kind === "codex" ? [{ id: "gpt-5", label: "GPT-5", description: "" }] : [],
  profiles: async effort => sampleProfiles(effort),
  async configPatch(effort, key, fields, global) {
    for (const [field, value] of Object.entries(fields)) writeSetting(effort, `${key}.${field}`, value, global);
    for (const cb of listeners) cb({ effort });
  },
  async configSet(effort, key, value, global) {
    writeSetting(effort, key, parseValue(value), global);
    for (const cb of listeners) cb({ effort });
  },
  async configUnset(effort, key, global) {
    writeSetting(effort, key, undefined, global);
    for (const cb of listeners) cb({ effort });
  },
  burst: async (_effort, req) => `bursts/${req.name || "new-burst"} block:fixture-${Date.now().toString(36)}`,
  // A sample check: a Claude harness is handed every skill; any other kind finds only what is under ~/.agents/skills.
  async burstCheck(effort, req) {
    const profile = sampleProfiles(effort).find((p) => p.name === req.profile) ?? sampleProfiles(effort)[0]!;
    const claude = profile.kind === "claude";
    const skills = [...profile.skills, ...(req.skills ?? [])].map((spec) => {
      const name = spec.split("/").at(-1)!;
      const path = spec.startsWith("/") ? spec : `/Users/you/.claude/skills/${name}`;
      const available = claude || path.includes("/.agents/");
      return {
        name, spec, path, source: path.slice(0, path.lastIndexOf("/")), scope: "config" as const,
        delivery: available ? (claude ? "plugin" as const : "native" as const) : null, seen: null, available, others: [],
        reason: available ? "" : `skill '${name}' (${path}) is not available to ${profile.kind} (harness ${profile.agent}): ln -s ${path} ~/.agents/skills/${name}, or omit it for this run (--without-skill ${name})`,
      };
    });
    return {
      agent: profile.agent, kind: profile.kind, model: profile.model, model_source: profile.model ? "profile" as const : "default" as const,
      skills, unavailable: skills.filter((s) => !s.available).map((s) => s.name),
      discoverable: [{ name: "rex", path: "/Users/you/.agents/skills/rex", source: "/Users/you/.agents/skills", scope: "user" as const, delivery: claude ? "plugin" as const : "native" as const }]
        .filter((o) => !skills.some((s) => s.path === o.path)),
    };
  },
  async upkeepPreview(effort, action) {
    if (action !== "close") return { lines: [], resources: [] };
    return {
      lines: await fixtureBridge.closeEffort!(effort, true),
      resources: [{ id: "0".repeat(64), fingerprint: "0".repeat(64), label: effort }],
    };
  },
  async upkeepApply(effort, action, expected) {
    if (action !== "close") return { lines: [], resources: [] };
    return {
      lines: await fixtureBridge.closeEffort!(effort, false),
      resources: expected.map(({ id }) => ({ id, label: effort, status: "applied" as const })),
    };
  },
  sweep: async () => [],
  retire: async () => [],
  doctor: async () => ["merge_ready names lint, but no check command defines it"],
  // What the shipped CLI has (commands.json): sample data offers no command the CLI lacks, and runs none.
  checkoutActions: async () => availableActions(Object.keys(commands)),
  checkoutAction: async () => { throw Error("Sample checkouts cannot change."); },
  // Closing moves the block from its board to the archive, as `retire BLOCK` does.
  async closeBlock(effort, blockId) {
    const home = fixtures.board(effort);
    const b = home.blocks.find((x) => x.id === blockId);
    if (!b) throw new Error(`no block ${blockId}`);
    home.blocks = home.blocks.filter((x) => x !== b);
    const { id, name, role, profile, task, cwd, transcript } = b;
    (fixtures.archived[effort] ??= []).unshift({
      ...{ id, name, role, profile, task, cwd, transcript },
      screen: null,
      report: null,
      prs: b.prs.map(({ repo, n, url, state }) => ({ repo, n, url, state })),
      branch: null,
      closed_at: new Date().toISOString(),
    });
    for (const cb of listeners) cb({ effort });
    return [`retired ${b.name} → /fixture/archive/${b.name}.txt`];
  },
  archived: async (effort) => [...(fixtures.archived[effort] ?? [])],
  closeEffort: async (effort, dry) => [
    ...fixtures.board(effort).blocks.filter((b) => b.role !== "cockpit").map((b) => `${dry ? "would close" : "close"} ${b.name} (${b.role})`),
    `${dry ? "would write" : "write"} the final handoff`,
    `${dry ? "would kill" : "kill"} the Rex session ${effort}`,
    // What archive leaves on disk, as the engine lists it.
    ...[`worktree Orchestrator (/Users/you/worktrees/${effort})`, `local branch ${effort}`, `the effort config /Users/you/.rex-effort/efforts/${effort}.json`]
      .map((k) => `${dry ? "would keep" : "kept"} ${k}`),
  ],
  handoff: async (effort) => fixtures.handoff(effort),
  notes: async (effort) => [...(fixtures.notes[effort] ?? [])],
  async addNote(effort, text) {
    const list = (fixtures.notes[effort] ??= []);
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const at = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    list.unshift({ n: list.length + 1, at, text: text.trim() });
    for (const cb of listeners) cb({ effort });
    return [...list];
  },
  // A new effort joins the portfolio live and empty, as the main process lists it until the next portfolio lands.
  async newEffort(req) {
    const name = req.name.replace(/[^A-Za-z0-9_.-]+/g, "-");
    if (fixtures.portfolio.some((e) => e.name === name || e.session === req.name)) throw new Error(`an effort named ${req.name} exists`);
    fixtures.portfolio.unshift({ name, session: req.name, effort: true, host: "local", live: true, problems: [], needs_you: 0,
      live_bursts: 0, merge_ready: 0, last_activity: null, orchestrator: null, archived: null });
    for (const cb of listeners) cb({ portfolio: true });
    return { name, session: req.name, path: `/fixture/efforts/${name}.json` };
  },
  onChange(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  },
};

function parseValue(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
