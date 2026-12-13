// Ported from t3code apps/web/src/components/ChatMarkdown.tsx: @pierre/words parsing is replaced by
// react-markdown + remark-gfm, and its Shiki highlighting by lib/highlight.ts. Dropped: math, mermaid, file/thread/PR/citation links,
// media previews, skills, artifact templates, insights, read aloud, streaming blocks, task-list editing.
import { useRouter } from "@tanstack/react-router";
import { memo, useEffect, useState, type ReactElement, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { appPath, codePath, isLocalHref, linkFilePaths, type MdNode, resolveHref } from "../../../../../engine/node/src/shared/fileLinks";
import { FileLinkChip, useFileLinks } from "~/lib/fileLinks";
import { cn } from "~/lib/utils";
import { useRunCommand } from "./chat/runCommand";
import { shellCommand } from "./chat/shellCommand";
import { MarkdownCodeBlock, RunButton } from "./chat/MarkdownCodeBlock";

/** Inline `! cmd` (how agents suggest a command for you to run) gets a ▶ after it. */
function InlineCode({ children, node: _node, ...props }: React.ComponentProps<"code"> & { node?: unknown }) {
  const run = useRunCommand();
  const links = useFileLinks();
  const text = typeof children === "string" ? children : null;
  // A path the chat names in `code`: a file link, with the code inside it.
  const file = text && !text.endsWith("\n") ? links?.known?.get(codePath(text)) : undefined;
  if (file)
    return (
      <FileLinkChip path={file}>
        <code {...props}>{children}</code>
      </FileLinkChip>
    );
  // A fenced block's text ends in a newline (its <pre> gets the Run button instead).
  if (!run || !text || text.endsWith("\n") || !/^!\s+\S/.test(text)) return <code {...props}>{children}</code>;
  return (
    <>
      <code {...props}>{children}</code>
      <RunButton className="ms-0.5 inline-flex align-middle" onRun={() => run(shellCommand(text))} />
    </>
  );
}
import { MarkdownTable } from "./chat/MarkdownTable";

/** The `<code>` child react-markdown renders inside a fenced block. */
function extractCodeBlock(children: ReactNode): { className: string | undefined; code: string } | null {
  const child = (Array.isArray(children) ? children[0] : children) as ReactElement<{
    className?: string;
    children?: ReactNode;
  }> | null;
  if (!child || typeof child !== "object" || (child.type !== "code" && child.type !== InlineCode)) return null;
  const code = child.props.children;
  return { className: child.props.className, code: Array.isArray(code) ? code.join("") : String(code ?? "") };
}

const extractFenceLanguage = (className: string | undefined) =>
  /language-([^\s]+)/.exec(className ?? "")?.[1] ?? "text";

// Finished blocks keep their HTML, so a remount (scrolling back, a refetched transcript) does not flash plain text.
const highlighted = new Map<string, string>();

/** The block highlighted once lib/highlight.ts has loaded; the plain `<pre>` until then or if it fails. */
function HighlightedCode({ code, language, children }: { code: string; language: string; children: ReactNode }) {
  const key = `${language}\n${code}`;
  const [html, setHtml] = useState(() => highlighted.get(key) ?? null);
  useEffect(() => {
    if (highlighted.has(key)) return void setHtml(highlighted.get(key)!);
    let live = true;
    import("~/lib/highlight")
      .then((m) => m.highlight(code, language))
      .then((out) => {
        highlighted.set(key, out);
        if (live) setHtml(out);
      })
      .catch((e: unknown) => console.warn(`Code highlighting failed for "${language}"`, e));
    return () => void (live = false);
  }, [key, code, language]);
  return html === null ? children : <div className="chat-markdown-shiki" dangerouslySetInnerHTML={{ __html: html }} />;
}

function renderPre({ node: _node, children, ...props }: React.ComponentProps<"pre"> & { node?: unknown }, allowPreview: boolean) {
  const codeBlock = extractCodeBlock(children);
  if (!codeBlock) return <pre {...props}>{children}</pre>;
  const language = extractFenceLanguage(codeBlock.className);
  return (
    <MarkdownCodeBlock allowPreview={allowPreview} code={codeBlock.code} language={language} fenceTitle={null}>
      <HighlightedCode code={codeBlock.code} language={language}>
        <pre {...props}>{children}</pre>
      </HighlightedCode>
    </MarkdownCodeBlock>
  );
}

const COMPONENTS: Components = {
  pre: (props) => renderPre(props, true),
  code: InlineCode, // itself, not a wrapper: extractCodeBlock knows a fenced block by this type
  table({ node: _node, ...props }) {
    return <MarkdownTable {...props} />;
  },
  a: MarkdownLink,
  img: MarkdownImage,
};

/**
 * A link: a file the chat names, or a document's local link, opens the viewer; a link to this app's own page (a block,
 * an effort, a file deep link) goes there in place, so an installed web app keeps it; anything else the browser.
 */
function MarkdownLink({ node: _node, href, children, ...props }: React.ComponentProps<"a"> & { node?: unknown }) {
  const links = useFileLinks();
  const router = useRouter();
  const marked = (props as Record<string, unknown>)["data-file"]; // a plain-text path linkFilePaths linked
  const local = links && href && isLocalHref(href) ? (links.known?.get(href) ?? (links.dir !== undefined ? resolveHref(links.dir, href) : undefined)) : undefined;
  const file = typeof marked === "string" ? marked : local;
  if (file) return <FileLinkChip path={file} href={href}>{children}</FileLinkChip>;
  const own = href ? appPath(href, location.href) : null;
  if (own)
    return (
      <a
        {...props}
        href={href}
        onClick={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // the browser's new tab or window
          e.preventDefault();
          router.history.push(own);
        }}
      >
        {children}
      </a>
    );
  return (
    <a {...props} href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/** An image: a document's local one is read through the bridge (same rule as its text); others as they are. */
function MarkdownImage({ node: _node, src, ...props }: React.ComponentProps<"img"> & { node?: unknown }) {
  const links = useFileLinks();
  const path = links?.image && links.dir !== undefined && typeof src === "string" && isLocalHref(src) ? resolveHref(links.dir, src) : null;
  const [data, setData] = useState<{ path: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    links!.image!(path).then(
      (url) => live && setData({ path, url }),
      () => live && setData({ path, url: null }),
    );
    return () => void (live = false);
  }, [path]);
  if (!path) return <img {...props} src={src} />;
  const url = data?.path === path ? data.url : undefined;
  if (url === null) return <span className="text-xs text-muted-foreground">[image: {props.alt || src}]</span>;
  return url ? <img {...props} src={url} /> : null;
}

/** remark: plain-text paths the chat's files map knows become links. */
const remarkFileLinks = (known: ReadonlyMap<string, string>) => (tree: MdNode) => linkFilePaths(tree, known);

const SOURCE_COMPONENTS: Components = { ...COMPONENTS, pre: (props) => renderPre(props, false) };

function ChatMarkdown({
  text,
  className,
  inline = false,
  sourceOnly = false,
}: {
  text: string;
  className?: string;
  inline?: boolean;
  sourceOnly?: boolean;
}) {
  const Root = inline ? "span" : "div";
  const known = useFileLinks()?.known;
  return (
    <Root
      className={cn(
        "chat-markdown w-full min-w-0 [overflow-wrap:anywhere] [word-break:break-word]",
        !inline && "text-sm leading-relaxed text-foreground/[calc(90%+var(--appearance-contrast-boost)/10)]",
        className,
      )}
    >
      <ReactMarkdown remarkPlugins={known?.size ? [remarkGfm, [remarkFileLinks, known]] : [remarkGfm]} components={sourceOnly ? SOURCE_COMPONENTS : COMPONENTS}>
        {text}
      </ReactMarkdown>
    </Root>
  );
}

export default memo(ChatMarkdown);
