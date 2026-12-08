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
  return (await response.json()).data || {};
}
let cached: { at: number; states: Record<string, Bag> } = { at: 0, states: {} };
export async function linearStates(ids: Iterable<string>): Promise<Record<string, Bag>> {
  const key = process.env.LINEAR_API_KEY;
  const want = [...new Set(ids)].sort();
  if (!key || !want.length) return {};
  if (Date.now() - cached.at < 300_000 && want.every((k) => Object.hasOwn(cached.states, k))) return cached.states;
  const query =
    "{" +
    want.map((t, i) => `i${i}: issue(id: ${JSON.stringify(t)}) { identifier state { name type } }`).join(" ") +
    "}";
  try {
    const records = Object.values(await linear(key, query)).filter(Boolean);
    cached = { at: Date.now(), states: Object.fromEntries(records.map((v) => [v.identifier, v.state])) };
  } catch {
    /* keep the last successful lookup */
  }
  return cached.states;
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
  const key = process.env.LINEAR_API_KEY;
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
