// File links in chat text: which path tokens name a file (asked of the bridge in a batch, remembered), and what a click
// on one does (the context's open: the file viewer in the right panel).
import { FileTextIcon } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useReducer, type ReactNode } from "react";

import { linkifyText, pathCandidates } from "../../../../../engine/node/src/shared/fileLinks";
import { api } from "./api";

export interface FileLinks {
  /** Chat text: a path as written → the real path of the file it names (findFiles' answers). */
  known?: ReadonlyMap<string, string>;
  /** A document: the folder its relative links and images are read from. */
  dir?: string;
  /** Inbox reports can belong to a different block than the enclosing chat. */
  open(path: string, blockId?: string): void;
  /** A document's local image as a data URL. */
  image?(path: string): Promise<string>;
}

export const FileLinksContext = createContext<FileLinks | null>(null);
export const useFileLinks = () => useContext(FileLinksContext);

// `${blockId}\n${token}` → the real path, or null with when it was asked: a file named before it was written (a
// report) is asked again a minute later, when the transcript changes.
const found = new Map<string, { path: string | null; at: number }>();
const asked = new Set<string>();
const RECHECK_MS = 60_000;
const landed = new Set<() => void>(); // every hook re-reads when any answer lands: two may wait on one request
const key = (blockId: string, token: string) => `${blockId}\n${token}`;

/** The path tokens in `texts` that name a file this block may open, mapped to their real paths. */
export function useKnownFiles(effort: string | null, blockId: string | null, texts: readonly string[]): ReadonlyMap<string, string> {
  const [tick, bump] = useReducer((n: number) => n + 1, 0);
  const joined = texts.join("\n\u0000");
  const tokens = useMemo(() => pathCandidates(joined), [joined]);
  useEffect(() => (landed.add(bump), () => void landed.delete(bump)), []);
  useEffect(() => {
    if (!effort || !blockId || !api.findFiles) return;
    const now = Date.now();
    const ask = tokens.filter((t) => {
      const k = key(blockId, t);
      const f = found.get(k);
      return !asked.has(k) && (!f || (f.path === null && now - f.at > RECHECK_MS));
    });
    for (let i = 0; i < ask.length; i += 200) {
      const chunk = ask.slice(i, i + 200);
      for (const t of chunk) asked.add(key(blockId, t));
      api.findFiles(effort, blockId, chunk).then(
        (paths) => {
          chunk.forEach((t, j) => found.set(key(blockId, t), { path: paths[j] ?? null, at: Date.now() }));
          for (const cb of landed) cb();
        },
        () => {}, // the next change asks again
      ).finally(() => chunk.forEach((t) => asked.delete(key(blockId, t))));
    }
  }, [effort, blockId, tokens]);
  return useMemo(() => {
    const out = new Map<string, string>();
    for (const t of tokens) {
      const path = blockId ? found.get(key(blockId, t))?.path : null;
      if (path) out.set(t, path);
    }
    return out;
    // tick: an answer landed
  }, [blockId, tokens, tick]);
}

/** A file link: the chip t3code gives a file in prose, opening the viewer. */
export function FileLinkChip({ path, children, ...props }: { path: string; children: ReactNode } & React.ComponentProps<"a">) {
  const links = useFileLinks();
  return (
    <a
      {...props}
      href={props.href ?? path}
      title={path}
      className="chat-markdown-file-link rounded-sm text-info-foreground"
      data-file={path}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        links?.open(path);
      }}
      onAuxClick={(e) => e.button === 1 && e.preventDefault()} // a middle click would open the path as a page
    >
      <FileTextIcon aria-hidden className="size-[1em]" />
      <span data-slot="file-link-label" className="underline decoration-transparent underline-offset-[0.2em] hover:decoration-current">
        {children}
      </span>
    </a>
  );
}

/** Plain text (an inbox item's) with the files it names as links; `blockId` is the block they are read for. */
export function FilePathText({ effort, blockId, text }: { effort: string; blockId: string | null; text: string }) {
  const known = useKnownFiles(effort, blockId, [text]);
  if (!known.size) return text;
  return linkifyText(text, known).map((part, i) =>
    typeof part === "string" ? part : (
      <FileLinkChip key={i} path={part.path}>
        {part.raw}
      </FileLinkChip>
    ),
  );
}
