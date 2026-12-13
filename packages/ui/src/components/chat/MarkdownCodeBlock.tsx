// Ported from t3code apps/web/src/components/chat/MarkdownCodeBlock.tsx: syntax highlighting (shiki), file
// icons, "Run in terminal" and diagram views are dropped; the frame, wrap toggle and copy button stay.
import { HtmlArtifact } from "./HtmlArtifact";
import { useGT } from "../../lib/i18n";
import { WrapTextIcon, CheckIcon, CopyIcon, PlayIcon } from "lucide-react";
import { useRunCommand } from "./runCommand";
import { runnable, shellCommand } from "./shellCommand";
import React, { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const THREAD_FIND_IGNORE_PROPS = {
  "data-thread-find-ignore": "",
} as React.HTMLAttributes<HTMLDivElement>;

export function MarkdownCodeBlockFrame({
  as: Wrapper = "div",
  language,
  fenceTitle,
  wrapped = true,
  title,
  actions,
  headerProps,
  children,
}: {
  as?: React.ElementType;
  language: string;
  fenceTitle: string | null;
  wrapped?: boolean;
  title?: React.ReactNode;
  actions?: React.ReactNode;
  headerProps?: React.HTMLAttributes<HTMLDivElement>;
  children: React.ReactNode;
}) {
  return (
    <Wrapper
      dir="ltr"
      className="chat-markdown-codeblock my-[0.65rem] text-start overflow-hidden rounded-lg border border-border/70 bg-secondary leading-snug dark:border-transparent dark:bg-input/32"
      data-language={language}
      data-wrap={wrapped ? "true" : "false"}
    >
      <div
        {...headerProps}
        className={cn(
          "chat-markdown-codeblock-header flex items-center justify-between gap-2 pt-1.5 pr-1.5 pb-0 pl-3 select-none",
          headerProps?.className,
        )}
      >
        {title ?? (
          <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-2xs">
            <span className="truncate">{fenceTitle ?? language}</span>
          </span>
        )}
        {actions}
      </div>
      {children}
    </Wrapper>
  );
}

export function MarkdownCodeBlock({
  code,
  language,
  fenceTitle,
  canWrap = true,
  allowPreview = false,
  children,
}: {
  code: string;
  language: string;
  fenceTitle: string | null;
  canWrap?: boolean;
  allowPreview?: boolean;
  children: React.ReactNode;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied: copied } = useCopyToClipboard({ timeout: 1200 });
  const [wrapped, setWrapped] = useState(true);
  const [preview, setPreview] = useState(false);
  const isHtml = allowPreview && /^(html|htm)$/i.test(language);
  const wrapLabel = wrapped ? gt`Disable line wrap` : gt`Wrap lines`;
  const copyLabel = copied ? gt`Copied` : gt`Copy code`;

  const handleCopy = () => copyToClipboard(code.endsWith("\n") ? code.slice(0, -1) : code);
  const run = useRunCommand();

  return (
    <MarkdownCodeBlockFrame
      language={language}
      fenceTitle={fenceTitle}
      wrapped={canWrap && wrapped}
      headerProps={THREAD_FIND_IGNORE_PROPS}
      actions={
        <span className="flex items-center gap-0.5" role="toolbar" aria-label={gt`Code block actions`}>
          {isHtml ? (
            <Button type="button" variant="ghost-muted" size="xs" aria-pressed={preview} onClick={() => setPreview(!preview)}>
              {preview ? gt`Show source` : gt`Preview HTML`}
            </Button>
          ) : null}
          {run && runnable(code, language) ? <RunButton onRun={() => run(shellCommand(code))} /> : null}
          {canWrap ? (
            <SharedTooltipTrigger
              label={wrapLabel}
              render={
                <Button
                  type="button"
                  variant={wrapped ? "secondary" : "ghost-muted"}
                  size="icon-xs"
                  aria-pressed={wrapped}
                  onClick={() => setWrapped(!wrapped)}
                  aria-label={wrapLabel}
                />
              }
            >
              <WrapTextIcon className="size-3" />
            </SharedTooltipTrigger>
          ) : null}
          <SharedTooltipTrigger
            label={copyLabel}
            render={
              <Button type="button" variant="ghost-muted" size="icon-xs" onClick={handleCopy} aria-label={copyLabel} />
            }
          >
            {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
          </SharedTooltipTrigger>
        </span>
      }
    >
      {isHtml && preview ? <HtmlArtifact html={code} title="HTML code preview" className="block h-[55dvh] min-h-48 w-full border-0 bg-white" /> : children}
    </MarkdownCodeBlockFrame>
  );
}

/** ▶: runs the command in a new shell block of the chat's session, in the agent's folder. */
export function RunButton({ onRun, className }: { onRun: () => void; className?: string }) {
  const gt = useGT();
  const label = gt`Run in a new shell block`;
  return (
    <SharedTooltipTrigger
      label={label}
      render={<Button type="button" variant="ghost-muted" size="icon-xs" className={className} onClick={onRun} aria-label={label} />}
    >
      <PlayIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}
