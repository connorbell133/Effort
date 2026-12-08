// The Session tab: a block's current harness session, out of what the harness itself records. The transcript is read
// incrementally beside the chat's own read (transcript.ts readTranscript, under its own key), so a long live session
// costs only what was appended since the last ask. Only lines that can carry usage, compactions, limits or subagents
// are parsed. A value the harness did not record stays null: never 0, never guessed from the model's name.
import { open, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { BlockSession } from "../shared/effort.ts";
import { readTranscript, type TranscriptParser } from "./transcript.ts";

type Json = Record<string, any>;
type Sub = BlockSession["subagents"][number];
type Compaction = BlockSession["compactions"][number];

const num = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : null);
const iso = (ms: unknown) => (typeof ms === "number" ? new Date(ms).toISOString() : null);
const str = (s: unknown) => (typeof s === "string" && s ? s : null);
// eslint-disable-next-line no-control-regex
const plain = (t: string) => t.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

/** A TranscriptParser whose chat rows stay empty: it folds each whole line into `state`. */
function fold<S>(state: S, take: (line: string, s: S) => void): TranscriptParser & { state: S } {
  return {
    out: [],
    state,
    feed(text) {
      for (let at = 0; at < text.length; ) {
        const nl = text.indexOf("\n", at);
        const line = text.slice(at, nl < 0 ? text.length : nl);
        at = nl < 0 ? text.length : nl + 1;
        try {
          if (line) take(line, state);
        } catch {
          // a broken or unknown line: the next one
        }
      }
      return [];
    },
  };
}

async function folded<S>(path: string, make: () => TranscriptParser & { state: S }): Promise<S> {
  const log = await readTranscript(path, make, `session\n${path}`);
  return (log.parser as TranscriptParser & { state: S }).state;
}

const mtime = async (path: string) => (await stat(path).catch(() => null))?.mtime.toISOString() ?? null;

// --- Claude Code ---

/** "19.4k/400k tokens (5%)": the window /context printed, in tokens. */
const SIZE = /([\d.]+)([kKmM]?)\s*\/\s*([\d.]+)([kKmM]?)\s+tokens\s*\(/;
const tokensOf = (n: string, unit: string) => Math.round(Number(n) * (/k/i.test(unit) ? 1e3 : /m/i.test(unit) ? 1e6 : 1));

export function claudeFold() {
  return fold(
    {
      model: null as string | null,
      seen: new Set<string>(), // message ids counted: Claude Code writes one line per content block, each with the usage
      turns: 0,
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
      context: null as { used: number; at: string | null } | null,
      window: null as { model: string | null; size: number } | null, // as /context last printed it
      compactions: [] as Compaction[],
      limitNote: null as { text: string; at: string | null } | null,
    },
    (line, s) => {
      const assistant = line.includes('"type":"assistant"');
      const compact = line.includes('"compact_boundary"');
      const context = line.includes("local-command-stdout") && line.includes("Context usage");
      if (!assistant && !compact && !context) return;
      const d: Json = JSON.parse(line);
      if (d.isSidechain) return; // an older Claude Code wrote its subagents' turns here: theirs, not this session's
      const at = str(d.timestamp);
      if (compact && d.type === "system" && d.subtype === "compact_boundary") {
        const m = d.compactMetadata ?? {};
        const after = num(m.postTokens);
        s.compactions.push({ at, trigger: str(m.trigger), before: num(m.preTokens), after });
        s.context = after === null ? null : { used: after, at };
        return;
      }
      if (context) {
        const c = typeof d.content === "string" ? d.content : d.message?.content;
        const t = typeof c === "string" ? plain(c) : "";
        const size = SIZE.exec(t);
        if (size) s.window = { model: /\bclaude-[\w.-]+/.exec(t)?.[0] ?? null, size: tokensOf(size[3]!, size[4]!) };
        return;
      }
      if (d.type !== "assistant") return;
      const m = d.message ?? {};
      if (d.isApiErrorMessage) {
        if (d.error === "rate_limit") {
          const text = Array.isArray(m.content) ? m.content.map((b: Json) => b?.text ?? "").join(" ").trim() : "";
          s.limitNote = { text: text || "Claude Code reported a rate limit.", at };
        }
        return;
      }
      const u = m.usage;
      if (!u || m.model === "<synthetic>") return;
      s.limitNote = null; // a turn ran since: no limit stops it now
      if (typeof m.model === "string") s.model = m.model;
      const id = String(m.id ?? d.uuid ?? "");
      if (s.seen.has(id)) return;
      s.seen.add(id);
      s.turns++;
      const input = num(u.input_tokens) ?? 0;
      const read = num(u.cache_read_input_tokens) ?? 0;
      const write = num(u.cache_creation_input_tokens) ?? 0;
      s.input += input;
      s.cacheRead += read;
      s.cacheWrite += write;
      s.output += num(u.output_tokens) ?? 0;
      s.context = { used: input + read + write, at };
    },
  );
}

/** Claude Code's record of each subagent: `<session>/subagents/agent-<id>.meta.json`, beside its own transcript. */
const metaCache = new Map<string, { mtimeMs: number; meta: Json }>();

export async function claudeSubagents(transcript: string): Promise<Sub[]> {
  const dir = join(transcript.replace(/\.jsonl$/, ""), "subagents");
  const names = await readdir(dir).catch(() => [] as string[]);
  const subs = await Promise.all(
    names
      .filter((n) => n.endsWith(".meta.json"))
      .map(async (n): Promise<Sub | null> => {
        const path = join(dir, n);
        const st = await stat(path).catch(() => null);
        if (!st) return null;
        let hit = metaCache.get(path);
        if (hit?.mtimeMs !== st.mtimeMs) {
          try {
            hit = { mtimeMs: st.mtimeMs, meta: JSON.parse(await readFile(path, "utf8")) };
            metaCache.set(path, hit);
          } catch {
            return null; // being written: the next ask
          }
        }
        const m = hit!.meta;
        const id = n.slice(0, -".meta.json".length);
        // Written as it starts, without `finished`; written again with finished: true as it ends.
        const state = m.finished === true ? "completed" : "running";
        const log = await stat(join(dir, `${id}.jsonl`)).catch(() => null); // its own transcript
        return {
          id,
          name: str(m.description) ?? id,
          type: str(m.agentType),
          model: m.model === "inherit" ? null : str(m.model),
          state,
          background: m.requestShape === "background" ? true : m.requestShape === "foreground" ? false : null,
          startedAt: (log ?? st).birthtime.toISOString(),
          updatedAt: (log ?? st).mtime.toISOString(), // how long since a running one did anything
        };
      }),
  );
  return subs.filter((x): x is Sub => x !== null);
}

export async function claudeSession(path: string, session: string | null): Promise<BlockSession> {
  const [s, subagents, updatedAt] = await Promise.all([folded(path, claudeFold), claudeSubagents(path), mtime(path)]);
  const tokens = s.turns
    ? [
        { label: "Input", value: s.input },
        { label: "Cache read", value: s.cacheRead },
        { label: "Cache write", value: s.cacheWrite },
        { label: "Output", value: s.output },
      ]
    : [];
  // The window only as /context printed it for the model running now: Claude Code records it nowhere else.
  const window = s.window && (!s.window.model || s.window.model === s.model) ? s.window.size : null;
  return {
    harness: "claude",
    session,
    model: s.model,
    updatedAt,
    tokens,
    context: s.context && { ...s.context, window },
    compactions: s.compactions,
    limits: null, // Claude Code shows its account limits to its status line only: no file holds them
    limitNote: s.limitNote,
    subagents: sortSubs(subagents),
  };
}

// --- Codex ---

const LEAD = /^\{"timestamp":"([^"]*)",(?:"ordinal":\d+,)?"type":"([\w-]+)"/;
type Limits = NonNullable<BlockSession["limits"]>;

const windowLabel = (minutes: number | null) =>
  minutes === 300 ? "5-hour" : minutes === 10080 ? "Weekly" : minutes === null ? "Limit" : minutes % 1440 === 0 ? `${minutes / 1440}-day` : minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`;

/** A token_count's rate_limits (Codex's account snapshot) as BlockSession limits; null when it carries none. */
export function codexLimits(rl: Json | null | undefined, at: string | null, source: string): Limits | null {
  if (!rl || typeof rl !== "object") return null;
  const prefix = rl.limit_id && rl.limit_id !== "codex" ? `${rl.limit_name ?? rl.limit_id} · ` : "";
  const windows = [rl.primary, rl.secondary].flatMap((w: Json | null) =>
    w && num(w.used_percent) !== null
      ? [{ label: prefix + windowLabel(num(w.window_minutes)), usedPercent: w.used_percent as number, resetsAt: typeof w.resets_at === "number" ? iso(w.resets_at * 1000) : null }]
      : [],
  );
  const c = rl.credits;
  const credits = c?.unlimited ? "unlimited" : c?.has_credits && c.balance != null ? String(c.balance) : null;
  if (!windows.length && !credits) return null;
  return { plan: str(rl.plan_type)?.replace(/_/g, " ") ?? null, at, source, windows, credits, reached: str(rl.rate_limit_reached_type) };
}

export function codexFold() {
  return fold(
    {
      model: null as string | null,
      total: null as Json | null, // total_token_usage: the thread's, cumulative
      context: null as { used: number; window: number | null; at: string | null } | null,
      limits: null as { rl: Json; at: string | null } | null,
      compactions: [] as Compaction[],
      spawned: new Map<string, string>(), // spawn_agent call id → its agent_type
      subs: new Map<string, Sub>(),
    },
    (line, s) => {
      const [, at = null, type] = LEAD.exec(line) ?? [];
      if (type === "turn_context") {
        const model = JSON.parse(line).payload?.model;
        if (typeof model === "string") s.model = model;
        return;
      }
      if (type === "response_item" && line.includes('"name":"spawn_agent"')) {
        const p = JSON.parse(line).payload ?? {};
        if (p.name === "spawn_agent" && p.call_id) s.spawned.set(p.call_id, str(JSON.parse(p.arguments ?? "{}").agent_type) ?? "");
        return;
      }
      if (type !== "event_msg") return;
      if (line.includes('"token_count"')) {
        const p = JSON.parse(line).payload ?? {};
        if (p.type !== "token_count") return;
        const info = p.info;
        if (info?.total_token_usage) s.total = info.total_token_usage;
        const used = num(info?.last_token_usage?.total_tokens);
        if (used !== null) s.context = { used, window: num(info.model_context_window), at };
        if (p.rate_limits) s.limits = { rl: p.rate_limits, at };
        return;
      }
      if (!line.includes('"ContextCompaction"') && !line.includes('"SubAgentActivity"')) return;
      const p = JSON.parse(line).payload ?? {};
      const item = p.type === "item_completed" ? p.item : null;
      const when = iso(p.completed_at_ms) ?? at;
      if (item?.type === "ContextCompaction") {
        // Codex records neither what triggered it nor the size after: the next turn's context says that.
        s.compactions.push({ at: when, trigger: null, before: s.context?.used ?? null, after: null });
        s.context = null;
        return;
      }
      if (item?.type !== "SubAgentActivity" || typeof item.agent_thread_id !== "string") return;
      const id = item.agent_thread_id;
      const known = s.subs.get(id);
      // Only agents this thread started: a child's thread also has activity with its parent (agent_path "/root").
      if (!known && item.kind !== "started") return;
      const state = item.kind === "started" || item.kind === "interacted" ? "running" : item.kind === "completed" ? "completed" : item.kind === "interrupted" ? "interrupted" : "unknown";
      s.subs.set(id, {
        id,
        name: String(item.agent_path ?? id).split("/").filter(Boolean).at(-1) ?? id,
        type: known?.type ?? (s.spawned.get(item.id) || null),
        model: known?.model ?? ([str(item.model), str(item.reasoning_effort)].filter(Boolean).join(" · ") || null),
        state,
        background: null, // a Codex agent always runs beside its parent
        startedAt: known?.startedAt ?? when,
        updatedAt: when,
      });
    },
  );
}

/** The account a rollout belongs to (its session_meta, the file's first line). */
async function rolloutAccount(path: string): Promise<string | null> {
  const f = await open(path, "r").catch(() => null);
  if (!f) return null;
  try {
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await f.read(buf, 0, buf.length, 0);
    return /"creator_account_id":"([^"]+)"/.exec(buf.subarray(0, bytesRead).toString("utf8"))?.[1] ?? null;
  } finally {
    await f.close();
  }
}

/** The last rate_limits in a rollout's tail, and when. */
async function tailLimits(path: string): Promise<{ rl: Json; at: string | null } | null> {
  const f = await open(path, "r").catch(() => null);
  if (!f) return null;
  try {
    const { size } = await f.stat();
    const len = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(len);
    const { bytesRead } = await f.read(buf, 0, len, size - len);
    const lines = buf.subarray(0, bytesRead).toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i]!.includes('"rate_limits":{')) continue;
      try {
        const d = JSON.parse(lines[i]!);
        if (d.payload?.rate_limits) return { rl: d.payload.rate_limits, at: str(d.timestamp) };
      } catch {
        // the cut first line: none before it in this tail
      }
    }
    return null;
  } finally {
    await f.close();
  }
}

/**
 * The account's limits as the newest Codex session on this Mac reported them: they are the account's, so a busier
 * session beside this one has the fresher number. Only a rollout of the same account counts.
 * Implementation note: today's and yesterday's newest rollout only; a session older than that reports through its own file.
 */
async function newestCodexLimits(home: string, account: string, self: string): Promise<{ rl: Json; at: string | null; path: string } | null> {
  const now = new Date();
  const days = [0, 1].map((back) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    return join(home, ".codex/sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
  });
  let newest: { path: string; ms: number } | null = null;
  for (const dir of days)
    for (const n of await readdir(dir).catch(() => [] as string[])) {
      if (!n.endsWith(".jsonl")) continue;
      const path = join(dir, n);
      const st = await stat(path).catch(() => null);
      if (st && (!newest || st.mtimeMs > newest.ms)) newest = { path, ms: st.mtimeMs };
    }
  if (!newest || newest.path === self || (await rolloutAccount(newest.path)) !== account) return null;
  const found = await tailLimits(newest.path);
  return found && { ...found, path: newest.path };
}

const threadOf = (path: string) => /([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/.exec(path)?.[1] ?? null;

export async function codexSession(path: string, session: string | null, home: string): Promise<BlockSession> {
  const [s, updatedAt, account] = await Promise.all([folded(path, codexFold), mtime(path), rolloutAccount(path)]);
  let limits = s.limits ? codexLimits(s.limits.rl, s.limits.at, "this session") : null;
  const other = account ? await newestCodexLimits(home, account, path) : null;
  if (other && (!limits?.at || (other.at && other.at > limits.at))) {
    const thread = threadOf(other.path);
    limits = codexLimits(other.rl, other.at, `another Codex session${thread ? ` (${thread.slice(0, 8)})` : ""}`) ?? limits;
  }
  const t = s.total;
  const tokens = t
    ? [
        { label: "Input", value: num(t.input_tokens), part: { label: "cached", value: num(t.cached_input_tokens) } },
        { label: "Output", value: num(t.output_tokens), part: { label: "reasoning", value: num(t.reasoning_output_tokens) } },
        { label: "Total", value: num(t.total_tokens), part: { label: "", value: null } },
      ].flatMap(({ label, value, part }) =>
        value === null ? [] : [{ label, value, ...(part.value !== null && part.value > 0 ? { part: { label: part.label, value: part.value } } : {}) }],
      )
    : [];
  return {
    harness: "codex",
    session,
    model: s.model,
    updatedAt,
    tokens,
    context: s.context,
    compactions: s.compactions,
    limits,
    limitNote: null,
    subagents: sortSubs([...s.subs.values()]),
  };
}

/** Running first, then the latest. */
const sortSubs = (subs: Sub[]) =>
  subs.sort((a, b) => Number(b.state === "running") - Number(a.state === "running") || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
