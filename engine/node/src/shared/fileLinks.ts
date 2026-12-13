// File paths in chat text, pure: which tokens might name a file (the bridge's findFiles says which do), and how a
// message's markdown turns the ones that do into links for the file viewer.

/** A run of path characters; `:` ends it, so `file.ts:12` is `file.ts` and a URL's scheme is left behind. */
const TOKEN = /[\w.~@%+=/-]+/g;
const EXT = /\.[A-Za-z][A-Za-z0-9_-]{0,9}$/;

/** The path a token names, or null: `/abs`, `~/x`, `./x`, `../x`, `dir/x`, or a bare name with an extension. */
function asPath(token: string, before: string): string | null {
  if (before === ":" || token.startsWith("//")) return null; // a URL (https://…) or a scheme's path
  const t = token.replace(/[.,;-]+$/, "");
  if (t.length < 3 || t.length > 1024) return null;
  if (/^(~|\.{1,2})?\/[\w.@%+=-]/.test(t)) return t;
  const name = t.slice(t.lastIndexOf("/") + 1);
  if (!EXT.test(name) || !/[A-Za-z0-9_]/.test(name.slice(0, name.lastIndexOf(".")))) return null;
  return t.startsWith("~") ? null : t;
}

interface Hit {
  start: number;
  end: number;
  path: string;
}

function hits(text: string): Hit[] {
  const out: Hit[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const path = asPath(m[0], text[m.index - 1] ?? "");
    if (path) out.push({ start: m.index, end: m.index + path.length, path });
  }
  return out;
}

/** Every distinct path-like token in a message's text (plain, `inline code`, or a markdown link's target). */
export function pathCandidates(text: string): string[] {
  return [...new Set(hits(text).map((h) => h.path))];
}

/** Text split around the tokens `known` maps to a file: strings stay text, the rest become links. */
export function linkifyText(text: string, known: ReadonlyMap<string, string>): Array<string | { raw: string; path: string }> {
  const out: Array<string | { raw: string; path: string }> = [];
  let at = 0;
  for (const h of hits(text)) {
    const path = known.get(h.path);
    if (!path) continue;
    if (h.start > at) out.push(text.slice(at, h.start));
    out.push({ raw: h.path, path });
    at = h.end;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** The path an `inline code` span names, as findFiles was asked it: the whole span, without a `:line(:col)`. */
export const codePath = (code: string) => code.trim().replace(/:\d+(:\d+)?$/, "");

/** A markdown link's target that is a local path, not a URL (`https:`, `mailto:`), an anchor or a protocol-relative `//`. */
export const isLocalHref = (href: string) => !!href && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith("#") && !href.startsWith("//");

/**
 * An absolute http(s) link to the page's own origin (a block, an effort, `?file=` deep link): its path, to route to in
 * place; else null. /bridge is the API, not a page. Relative links stay files (isLocalHref).
 */
export function appPath(href: string, page: string): string | null {
  if (!/^https?:\/\//i.test(href)) return null;
  try {
    const u = new URL(href);
    if (u.origin !== new URL(page).origin || /^\/bridge(\/|$)/.test(u.pathname)) return null;
    return u.pathname + u.search + u.hash;
  } catch {
    return null;
  }
}

/**
 * A document's local link or image, read from the folder it is in: `../b.md#x` beside `/r/docs/a.md` is `/r/b.md`.
 * Absolute and `~/` targets stay as written (the bridge resolves `~`). Like a URL, `..` collapses textually.
 */
export function resolveHref(dir: string, href: string): string {
  let path = href.replace(/[?#].*$/, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // a stray %: keep it as written
  }
  if (path.startsWith("/") || path.startsWith("~/")) return path;
  const parts = dir.split("/");
  for (const seg of path.split("/")) {
    if (seg === "..") parts.length > 1 && parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/") || "/";
}

export const dirOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const isMarkdownPath = (path: string) => /\.(md|mdx|markdown|mdown|mkd)$/i.test(path);

/** The highlighter's language for a file: its extension (Shiki knows most by it), a few names, else text. */
export function languageOf(path: string): string {
  const name = baseName(path).toLowerCase();
  if (name === "dockerfile" || name === "makefile") return name;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : "text";
}

/** `text` as one fenced code block: the fence is longer than any run of backticks inside it. */
export function fenced(text: string, language: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text}${text.endsWith("\n") ? "" : "\n"}${fence}\n`;
}

/** The mdast nodes the remark plugin reads and writes. */
export interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
  data?: { hProperties?: Record<string, string> };
}

/** A remark transform: plain-text paths that `known` maps to a file become links (data-file = the real path). */
export function linkFilePaths(tree: MdNode, known: ReadonlyMap<string, string>): void {
  if (!tree.children || tree.type === "link" || tree.type === "linkReference") return;
  tree.children = tree.children.flatMap((node): MdNode[] => {
    if (node.type !== "text") return linkFilePaths(node, known), [node];
    const parts = linkifyText(node.value ?? "", known);
    if (parts.length === 1 && typeof parts[0] === "string") return [node];
    return parts.map((p) =>
      typeof p === "string"
        ? { type: "text", value: p }
        : { type: "link", url: p.path, data: { hProperties: { "data-file": p.path } }, children: [{ type: "text", value: p.raw }] },
    );
  });
}
