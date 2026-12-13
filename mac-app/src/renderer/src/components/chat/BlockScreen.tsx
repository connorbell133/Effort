// The terminal view: what a block with no chat (a service, shell, recorder) shows in place of the timeline. Its
// screen as text, following the end while the reader is at the end; its state, ports and folder above it.
import { useLayoutEffect, useRef } from "react";

import type { Block } from "../../../../../../engine/node/src/shared/effort";
import { useScreenState } from "~/lib/api";
import { StateDot } from "../BlockStateDot";
import { LoadError } from "../LoadError";

const AT_END_PX = 24;

export function BlockScreen({ block, contentInsetEnd, paused }: { paused?: boolean; block: Block; contentInsetEnd: number }) {
  const { value: screen, error, retry } = useScreenState(block.id, paused);
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);

  // oxlint-disable-next-line -- follows the end after each new screen while the reader is at the end
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [screen]);

  return (
    <div className="chat-composer-lane flex h-full min-h-0 flex-col pt-3" style={{ paddingBottom: contentInsetEnd }}>
      <div className="chat-content-lane flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 pb-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <StateDot state={block.state} />
          {block.state || "idle"} · {block.role}
        </span>
        {block.ports.map((port) => (
          <a
            key={port}
            href={`http://localhost:${port}`}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-foreground underline-offset-2 hover:underline"
          >
            localhost:{port}
          </a>
        ))}
        <span className="min-w-0 flex-1 truncate font-mono" title={block.cwd}>
          {block.cwd}
        </span>
      </div>
      <div className="chat-content-lane flex min-h-0 flex-1 flex-col">
        {error ? <LoadError className="mb-2" title={`Could not read ${block.name}'s screen`} error={error} retry={retry} /> : null}
        <div
          ref={scroller}
          tabIndex={0}
          aria-label={`${block.name} screen`}
          onScroll={(event) => {
            const el = event.currentTarget;
            atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END_PX;
          }}
          className="min-h-0 flex-1 overflow-auto overscroll-contain rounded-lg border border-border/70 bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring dark:border-transparent dark:bg-input/32"
        >
          <pre className="min-w-fit p-3 font-mono text-xs leading-relaxed text-foreground">
            {screen ?? (error ? "" : "Reading the screen…")}
          </pre>
        </div>
      </div>
    </div>
  );
}
