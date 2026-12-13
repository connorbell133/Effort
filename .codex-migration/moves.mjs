import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";

export function checkedEdit(source, before, after, path) {
  if (source.split(before).length !== 2) throw Error("Expected one match in " + path + ": " + before.slice(0, 100));
  return source.replace(before, after);
}

export function fileMap(root) {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  const paths = new Set(tracked);
  const read = path => readFileSync(join(root, path), "utf8");
  const write = (path, value, mode) => {
    const target = join(root, path);
    mkdirSync(posix.dirname(target), { recursive: true });
    writeFileSync(target, value, mode ? { mode } : undefined);
  };
  const change = (path, edit) => write(path, edit(read(path)));
  const move = (from, to) => {
    mkdirSync(posix.dirname(join(root, to)), { recursive: true });
    renameSync(join(root, from), join(root, to));
  };
  const relative = /(["'])(\.\.?\/[^"'\r\n]+)\1/g;
  function resolve(from, spec) {
    const place = posix.normalize(posix.join(posix.dirname(from), spec));
    if (paths.has(place)) return { place, exact: true };
    for (const suffix of [".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx"]) {
      if (paths.has(place + suffix)) return { place: place + suffix, exact: false, suffix };
    }
  }
  const isTextModule = path => /(?:\.(?:ts|tsx|mjs|js|cjs)|^bin\/rex-effort(?:-read)?)$/.test(path);
  const sources = new Map(tracked.filter(isTextModule).map(path => [path, read(path)]));
  function apply(moves, exclude = new Set()) {
    for (const [from, to] of moves) move(from, to);
    for (const [from, source] of sources) {
      if (exclude.has(from)) continue;
      const to = moves.get(from) ?? from;
      const updated = source.replace(relative, (match, quote, spec) => {
        const [pathname, suffix = ""] = spec.split(/(?=[?#])/);
        const target = resolve(from, pathname);
        if (!target) return match;
        if (to === from && !moves.has(target.place)) return match;
        const dest = moves.get(target.place) ?? target.place;
        const path = target.exact ? dest : dest.slice(0, -target.suffix.length);
        let rewritten = posix.relative(posix.dirname(to), path);
        if (!rewritten.startsWith(".")) rewritten = "./" + rewritten;
        return quote + rewritten + suffix + quote;
      });
      if (updated !== source) write(to, updated);
    }
  }
  return { tracked, paths, read, write, change, move, apply, sources, relative, resolve };
}
