// Markdown an agent wrote, such as a burst's report or an effort's handoff, set in the redesign's type.
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { cn } from "../../lib/utils";

const HEADING = "pt-2 text-row font-semibold leading-5 text-text";

const PARTS: Components = {
  h1: ({ children }) => <h3 className="text-title font-semibold leading-5.5 text-text">{children}</h3>,
  h2: ({ children }) => <h4 className={HEADING}>{children}</h4>,
  h3: ({ children }) => <h5 className={HEADING}>{children}</h5>,
  p: ({ children }) => <p>{children}</p>,
  // A dash before each point, in quiet text.
  ul: ({ children }) => (
    <ul className="flex flex-col gap-1.5 [&>li]:relative [&>li]:pl-4 [&>li]:before:absolute [&>li]:before:left-0 [&>li]:before:text-quiet [&>li]:before:content-['–']">{children}</ul>
  ),
  ol: ({ children }) => <ol className="flex list-decimal flex-col gap-1.5 pl-5 marker:text-quiet">{children}</ol>,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer" className="text-text underline underline-offset-2">
      {children}
    </a>
  ),
  pre: ({ children }) => <pre className="overflow-x-auto rounded-row p-2 inset-ring inset-ring-line">{children}</pre>,
  code: ({ children }) => <code className="font-mono text-fact text-text">{children}</code>,
};

/** small: the size of a note, for text that sits under a section heading. */
export function Prose({ text, small = false, className }: { text: string; small?: boolean; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-1.5 break-words text-body", small ? "text-menu leading-5" : "text-row leading-5.5", className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={PARTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
