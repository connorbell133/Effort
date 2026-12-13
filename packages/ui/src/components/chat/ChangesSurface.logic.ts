// The Changes tab's file filter, as VS Code's "files to include / exclude": comma-separated patterns, a glob
// (*, **, ?, {a,b}) or plain text. Case-insensitive.

/** Comma-separated patterns, commas inside {…} kept. */
export function splitPatterns(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "{") depth++;
    if (ch === "}") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((p) => p.trim().replace(/^\.\//, "")).filter(Boolean);
}

const esc = (s: string) => s.replace(/[.+^$()|[\]\\]/g, "\\$&");

function globBody(glob: string): string {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") i++, (re += "(?:.*/)?");
      else re += ".*";
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else if (ch === "{") {
      const end = glob.indexOf("}", i);
      if (end < 0) re += "\\{";
      else (re += `(?:${glob.slice(i + 1, end).split(",").map(globBody).join("|")})`), (i = end);
    } else re += esc(ch);
  }
  return re;
}

/**
 * Does `path` match one pattern: plain text is found anywhere in the path (`effort`, `src/main`); a glob without a
 * slash names a file or folder at any depth (`*.test.ts`, `fixtures`); a glob with one is matched from the root or any
 * folder, and a folder it names takes everything under it (`src/**`, `mac-app/src/*.ts`, `tests/`).
 */
export function matchesPattern(path: string, pattern: string): boolean {
  const p = pattern.toLowerCase().replace(/\/+$/, "");
  const target = path.toLowerCase();
  if (!p) return false;
  if (!/[*?{]/.test(p)) return target.includes(p);
  return new RegExp(`^(?:.*/)?${globBody(p)}(?:/.*)?$`).test(target);
}

/** The files a filter leaves: matching any `include` pattern (all, when there is none) and no `exclude` pattern. */
export function filterFiles<T extends { path: string; old_path?: string | null }>(files: readonly T[], include: string, exclude: string): T[] {
  const inc = splitPatterns(include);
  const exc = splitPatterns(exclude);
  const hit = (f: T, pats: string[]) => pats.some((p) => matchesPattern(f.path, p) || (!!f.old_path && matchesPattern(f.old_path, p)));
  return files.filter((f) => (!inc.length || hit(f, inc)) && !hit(f, exc));
}
