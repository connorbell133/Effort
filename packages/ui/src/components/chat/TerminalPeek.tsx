// The agent's terminal, peeked at from its chat: a picker or prompt the harness shows there (/model, a permission
// question) is not in the transcript, so the chat shows the screen's tail and the keys that work it.
import { ArrowDownIcon, ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, CornerDownLeftIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";

import type { TerminalKey } from "../../shared/effort";
import { api, useScreenState } from "../../lib/api";
import { useSupports } from "../../lib/bridge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";

const PEEK_LINES = 24;
const KEYS: Array<{ key: TerminalKey; label: ReactNode; name: string }> = [
  { key: "up", label: <ArrowUpIcon />, name: "Up" },
  { key: "down", label: <ArrowDownIcon />, name: "Down" },
  { key: "left", label: <ArrowLeftIcon />, name: "Left" },
  { key: "right", label: <ArrowRightIcon />, name: "Right" },
  { key: "enter", label: <CornerDownLeftIcon />, name: "Enter" },
  { key: "esc", label: "Esc", name: "Escape" },
  { key: "tab", label: "Tab", name: "Tab" },
  ...(["1", "2", "3", "4", "5"] as const).map((k) => ({ key: k, label: k, name: k })),
];

export function TerminalPeek({ effort, blockId, blockName, onClose }: { effort: string; blockId: string; blockName: string; onClose: () => void }) {
  const { value: screen, error } = useScreenState(blockId);
  // A browser client cannot press keys in Rex: it shows the screen only, and says where the keys work.
  const keys = useSupports("key");
  const pre = useRef<HTMLPreElement>(null);
  // oxlint-disable-next-line -- stays at the end, where the prompt is
  useLayoutEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [screen]);
  const press = (key: TerminalKey) =>
    void api.key!(effort, blockId, key).catch((e: unknown) => toastManager.add({ type: "error", title: `Could not press ${key}`, description: errorText(e) }));
  return (
    <section aria-label={`${blockName} terminal`} className="mb-2 overflow-hidden rounded-xl border border-border bg-background shadow-xs">
      <pre
        ref={pre}
        className="max-h-64 overflow-auto overscroll-contain bg-secondary p-3 font-mono text-xs leading-relaxed text-foreground dark:bg-input/32"
      >
        {screen === null ? (error ?? "Reading the terminal…") : screen.split("\n").slice(-PEEK_LINES).join("\n")}
      </pre>
      <div className="flex flex-wrap items-center gap-1 border-t border-border/70 px-2 py-1.5">
        {keys ? (
          <>
            {KEYS.map((k) => (
              <Button key={k.key} size="xs" variant="outline" aria-label={`Press ${k.name}`} onClick={() => press(k.key)}>
                {k.label}
              </Button>
            ))}
            <span className="ms-auto text-xs text-muted-foreground max-sm:hidden">Keys go to the Rex block</span>
          </>
        ) : (
          <span className="me-auto text-xs text-muted-foreground">Press keys in the block from the Effort desktop app or Rex.</span>
        )}
        <Button size="icon-xs" variant="ghost-muted" aria-label="Hide terminal" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
    </section>
  );
}
