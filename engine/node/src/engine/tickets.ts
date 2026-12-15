import { linearCredential } from "../node/linearCredential.ts";
import { createHash } from "node:crypto";
import type { ProjectConfig, Ticket, WorkSource } from "../shared/effort.ts";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Bag } from "./core.ts";

async function linear(key: string, query: string, variables?: Bag): Promise<Bag> {
  const response = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { Authorization: key, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(20_000),
    redirect: "error",
  });
  if (!response.ok) throw Error("Linear returned HTTP " + response.status);
  const result = await response.json();
  if (result.errors?.length) throw Error("Linear query failed");
  return result.data || {};
}
export function clearLinearCaches() { credential = ""; cached = { at: 0, states: {} }; projectIssues.clear(); }
let credential = "";
function useCredential(key: string | undefined) {
  const fingerprint = createHash("sha256").update(key || "").digest("hex");
  if (credential !== fingerprint) { clearLinearCaches(); credential = fingerprint; }
  return fingerprint;
}
let cached: { at: number; states: Record<string, Bag> } = { at: 0, states: {} };
export async function linearStates(ids: Iterable<string>): Promise<Record<string, Bag>> {
  const want = [...new Set(ids)].sort();
  if (!want.length) return {};
  const key = await linearCredential.read().catch(() => undefined);
  const fingerprint = useCredential(key);
  if (!key) return {};
  if (Date.now() - cached.at < 300_000 && want.every((k) => Object.hasOwn(cached.states, k))) return cached.states;
  const query =
    "{" +
    want.map((t, i) => `i${i}: issue(id: ${JSON.stringify(t)}) { identifier state { name type } }`).join(" ") +
    "}";
  try {
    const records = Object.values(await linear(key, query)).filter(Boolean);
    if (credential === fingerprint) cached = { at: Date.now(), states: Object.fromEntries(records.map((v) => [v.identifier, v.state])) };
  } catch {
    /* keep the last successful lookup */
  }
  return credential === fingerprint ? cached.states : {};
}
export function briefs(folder?: string | null): Record<string, Bag> {
  const out: Record<string, Bag> = {};
  if (!folder) return out;
  folder = folder.replace(/^~(?=\/|$)/, homedir());
  let files: string[];
  try {
    files = readdirSync(folder);
  } catch {
    return out;
  }
  for (const name of files.filter((f) => f.endsWith(".md")).sort()) {
    const path = join(folder, name);
    const text = readFileSync(path, "utf8");
    const match = text.match(/^#\s*([A-Z][A-Z0-9]+-\d+)\s*[—–-]\s*(.+)/);
    if (!match) continue;
    const parent =
      text.match(/Parent:\s*([A-Z][A-Z0-9]+-\d+)/)?.[1] || text.match(/\(parent ([A-Z][A-Z0-9]+-\d+)\)/)?.[1] || null;
    out[match[1]] = {
      title: match[2].trim(),
      parent,
      status: text.match(/Status:\s*([^·\n]+)/)?.[1].trim() || "",
      path,
      text,
    };
  }
  return out;
}
async function images(text: string, key: string, dest: string, stem: string) {
  const pattern = /!\[([^\]]*)\]\((https:\/\/uploads\.linear\.app\/[^)\s]+)\)/g;
  const ext: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/svg+xml": ".svg",
    "application/pdf": ".pdf",
  };
  let result = "",
    last = 0,
    n = 0;
  for (const m of text.matchAll(pattern)) {
    result += text.slice(last, m.index);
    last = m.index + m[0].length;
    try {
      const url = new URL(m[2]);
      if (url.origin !== "https://uploads.linear.app") throw Error("Unexpected image origin");
      const response = await fetch(url, {
        headers: { Authorization: key },
        signal: AbortSignal.timeout(30_000),
        redirect: "error",
      });
      if (!response.ok) throw Error("Image unavailable");
      const data = Buffer.from(await response.arrayBuffer());
      mkdirSync(dest, { recursive: true });
      const path = join(
        dest,
        stem.replace(/[^\w.-]/g, "-") +
          "-" +
          ++n +
          (ext[(response.headers.get("content-type") || "").split(";")[0]] || ".png"),
      );
      writeFileSync(path, data);
      result += "![" + m[1] + "](" + path + ")";
    } catch {
      result += m[0];
    }
  }
  return result + text.slice(last);
}
export async function brief(
  tid: string,
  folder?: string | null,
  assets?: string | null,
): Promise<{ title: string; text: string } | null> {
  const local = briefs(folder)[tid];
  if (local) return { title: local.title, text: local.text };
  const key = await linearCredential.read();
  if (!key) return null;
  let issue: Bag;
  try {
    issue = (await linear(key, "query($id:String!){issue(id:$id){identifier title description url}}", { id: tid }))
      .issue;
  } catch {
    return null;
  }
  if (!issue) return null;
  let text = issue.description || "";
  if (assets) text = await images(text, key, assets, issue.identifier);
  return {
    title: issue.title,
    text: `# ${issue.identifier} — ${issue.title}\n\n${issue.url}\n\n${text}`.trimEnd() + "\n",
  };
}
export async function progress(folder: string | null, prs: Bag[]): Promise<Bag[]> {
  const tk = briefs(folder);
  const states = await linearStates(Object.keys(tk));
  const parents = new Map<string, Bag[]>();
  for (const [id, t] of Object.entries(tk).sort(([a], [b]) => a.localeCompare(b))) {
    if (!t.parent) continue;
    const mine = prs.filter((p) => p.tickets.includes(id));
    const pr = mine.find((p) => p.state === "OPEN") ?? null;
    const state = states[id]?.type;
    const done = mine.some((p) => p.state === "MERGED") || state === "completed" || t.status.toLowerCase() === "done";
    const stage = done ? "done" : pr ? "review" : state === "started" ? "doing" : "todo";
    const children = parents.get(t.parent) ?? [];
    children.push({ id, title: t.title, stage, pr });
    parents.set(t.parent, children);
  }
  return [...parents]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, children]) => ({ id, title: tk[id]?.title || "", children }));
}

const projectIssues = new Map<string, { at: number; failed?: boolean; succeeded?: boolean; rows: Bag[]; pending?: Promise<Bag[]> }>();
/** Query the mapped projects by ID. Prefixes only suggest folders after lookup. */
export async function linearProjectTickets(project: ProjectConfig | null): Promise<Ticket[]> {
  return (await linearProjectWork(project)).tickets;
}

export async function linearProjectWork(project: ProjectConfig | null, retry = false): Promise<{ tickets: Ticket[]; status: WorkSource }> {
  if (!project?.linear_projects.length) return { tickets: [], status: "unconfigured" };
  const token = await linearCredential.read().catch(() => undefined);
  const fingerprint = useCredential(token);
  if (!token) return { tickets: [], status: "disconnected" };
  const entries: {failed?: boolean; succeeded?: boolean}[] = [];
  const rows = await Promise.all([...new Set(project.linear_projects.map(p => p.id))].sort().map(async id => {
    const key = createHash("sha256").update(token).update("\0" + id).digest("hex");
    let entry = projectIssues.get(key);
    if (!entry) {
      if (projectIssues.size >= 64) projectIssues.delete(projectIssues.keys().next().value!);
      entry = {at:0,rows:[]}; projectIssues.set(key,entry);
    }
    entries.push(entry);
    if (entry.pending) return entry.pending;
    if (!(retry && entry.failed) && Date.now() - entry.at < (entry.failed ? 30_000 : 300_000)) return entry.rows;
    const cached = entry;
    cached.pending = (async () => {
      const all: Bag[] = [];
      let after: string | null = null;
      const cursors = new Set<string>();
      do {
        const data = await linear(token, "query($id:String!,$after:String){project(id:$id){issues(first:100,after:$after){nodes{identifier title team{key} state{name type} parent{identifier}} pageInfo{hasNextPage endCursor}}}}", {id,after});
        const issues = data.project?.issues;
        if (!issues || !Array.isArray(issues.nodes)) throw Error("Linear project is unavailable");
        all.push(...issues.nodes.filter((issue: Bag) => typeof issue.identifier === "string").map((issue: Bag) => ({
          id:issue.identifier,title:issue.title ?? "",state:issue.state?.name ?? "",parent:issue.parent?.identifier ?? null,prs:[],project:id,team:issue.team?.key ?? "",
        })));
        after = issues.pageInfo?.hasNextPage ? issues.pageInfo.endCursor : null;
        if (after && cursors.has(after)) throw Error("Linear repeated a pagination cursor");
        if (after) cursors.add(after);
      } while (after);
      cached.failed = false; cached.succeeded = true;
      cached.rows = all; cached.at = Date.now();
      return all;
    })().catch(() => { cached.failed = true; cached.at = Date.now(); return cached.rows; }).finally(() => { delete cached.pending; });
    return cached.pending;
  }));
  if (credential !== fingerprint) return { tickets: [], status: "disconnected" };
  const failed = entries.filter(e => e.failed);
  const status = !failed.length ? "ready" : entries.some(e => e.succeeded) ? "stale" : "unavailable";
  const tickets = rows.flat().map(issue => ({...issue,context_folders:project.folders.filter(folder => folder.prefixes?.some(prefix => prefix === issue.team || prefix === issue.id)).map(folder => folder.path)} as Ticket));
  return { tickets, status };
}
