// Ported from t3code apps/web/src/components/chat/ComposerCommandMenu.tsx, ComposerCommandMenuLayer.tsx and
// ComposerBanner.tsx's Surface: the drawer of slash commands that rises out of the composer's top edge. Paths, pull
// requests, threads, environments and models are dropped, and so are the description tooltip and the stash layer:
// every row is a slash command (the block's harness built-ins, skills and plugin commands).
import { FolderIcon, PackageIcon, UserRoundIcon, type LucideIcon } from "lucide-react";
import { memo, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import type { SlashCommand } from "../../../../../../engine/node/src/shared/effort";
import { useGT } from "~/lib/i18n";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Command, CommandGroup, CommandItem, CommandList } from "../ui/command";
import { typedAs } from "./composerSlashCommands";

export function commandOptionId(listId: string, name: string): string {
  return `${listId}-${encodeURIComponent(name)}`;
}

const SOURCE: Record<Exclude<SlashCommand["source"], "built-in">, { Icon: LucideIcon; label: string }> = {
  personal: { Icon: UserRoundIcon, label: "Personal" },
  project: { Icon: FolderIcon, label: "Project" },
  plugin: { Icon: PackageIcon, label: "Plugin" },
};

export const ComposerCommandMenu = memo(function ComposerCommandMenu(props: {
  listId: string;
  items: SlashCommand[];
  isLoading: boolean;
  activeName: string | null;
  onHighlight: (name: string) => void;
  onSelect: (item: SlashCommand) => void;
}) {
  const gt = useGT();
  const listRef = useRef<HTMLDivElement>(null);

  // Keeps the keyboard-highlighted row in view.
  useLayoutEffect(() => {
    if (!props.activeName) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-composer-item-id="${CSS.escape(props.activeName)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [props.activeName]);

  return (
    <Command autoHighlight={false} mode="none">
      <div
        ref={listRef}
        data-composer-banner-surface="attached"
        data-composer-command-drawer="true"
        className={cn(
          "relative isolate flex min-h-0 w-full flex-col overflow-hidden border-0 bg-transparent pb-(--chat-composer-attachment-overlap) shadow-none",
          "[--chat-composer-attached-surface:var(--chat-composer-glass-surface,var(--card))] dark:[--chat-composer-attached-surface:var(--chat-composer-glass-surface,var(--surface-raised))] [--chat-composer-attached-tint:transparent]",
          "[--chat-composer-attached-outline:var(--chat-composer-outline,color-mix(in_srgb,var(--contrast-foreground)_8%,transparent))] dark:[--chat-composer-attached-outline:var(--chat-composer-outline,color-mix(in_srgb,var(--color-white)_5%,transparent))]",
          // An attached surface tucks its bottom under the composer; the mask bleeds 1px past the seam.
          "[--chat-composer-attachment-overlap:calc(1rem+1px)] before:rounded-t-2xl before:mask-t-from-transparent before:mask-t-from-4 before:mask-t-to-black before:mask-t-to-4",
          "before:pointer-events-none before:absolute before:inset-0 before:-z-1 before:border before:border-(--chat-composer-attached-outline)",
          "before:bg-(--chat-composer-attached-surface)/(--glass-opacity) before:bg-linear-to-b before:from-(--chat-composer-attached-tint) before:to-(--chat-composer-attached-tint) before:backdrop-blur-(--glass-blur) before:backdrop-saturate-(--glass-saturation)",
          "before:shadow-composer dark:before:shadow-composer-dark",
          "dark:supports-[(backdrop-filter:blur(1px))_or_(-webkit-backdrop-filter:blur(1px))]:before:bg-composer-seam-above",
          "not-supports-[((backdrop-filter:blur(1px))_or_(-webkit-backdrop-filter:blur(1px)))]:before:bg-(--chat-composer-attached-surface)",
          "**:data-[slot=scroll-area-scrollbar]:data-[orientation=vertical]:my-4",
        )}
      >
        {props.items.length > 0 ? (
          <CommandList id={props.listId} aria-label={gt`Commands`} className="min-h-0 scroll-pb-6" scrollAreaClassName="max-h-72">
            <CommandGroup>
              {props.items.map((item) => (
                <CommandMenuItem
                  key={item.name}
                  optionId={commandOptionId(props.listId, item.name)}
                  item={item}
                  isActive={props.activeName === item.name}
                  onHighlight={props.onHighlight}
                  onSelect={props.onSelect}
                />
              ))}
            </CommandGroup>
          </CommandList>
        ) : (
          <div className="px-5 pt-3.5 pb-7">
            <p className="text-secondary-label text-xs">{props.isLoading ? gt`Loading commands...` : gt`No matching command.`}</p>
          </div>
        )}
      </div>
    </Command>
  );
});

const CommandMenuItem = memo(function CommandMenuItem(props: {
  optionId: string;
  item: SlashCommand;
  isActive: boolean;
  onHighlight: (name: string) => void;
  onSelect: (item: SlashCommand) => void;
}) {
  const source = props.item.source === "built-in" ? null : SOURCE[props.item.source];
  return (
    <CommandItem
      render={<div id={props.optionId} />}
      aria-selected={props.isActive}
      value={props.item.name}
      data-composer-item-id={props.item.name}
      active={props.isActive}
      onMouseMove={() => {
        if (!props.isActive) props.onHighlight(props.item.name);
      }}
      // Keeps focus in the composer, so Enter after a tap sends.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => props.onSelect(props.item)}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className="min-w-0 max-w-[45%] shrink-0 truncate font-sans text-xs font-medium">{typedAs(props.item)}</span>
        <span className="min-w-0 flex-1 truncate text-left text-secondary-label text-xs" title={props.item.description}>
          {props.item.description}
        </span>
        {source ? (
          <Badge className="ms-auto max-sm:hidden" variant="secondary">
            <source.Icon aria-hidden="true" className="text-current" />
            {source.label}
          </Badge>
        ) : null}
      </span>
    </CommandItem>
  );
});

type Position = { bottom: number; left: number; maxHeight: number; width: number };

/** Portals the menu above the composer's main surface, tracking window resize, scroll and ancestor resizes. */
export function ComposerCommandMenuLayer(props: { anchor: HTMLElement | null; children: ReactNode }) {
  const { anchor } = props;
  const [position, setPosition] = useState<Position | null>(null);

  useLayoutEffect(() => {
    if (!anchor) return;
    const update = () => {
      const form = anchor.closest<HTMLElement>('[data-chat-composer-form="true"]');
      const surface = form?.querySelector<HTMLElement>('[data-chat-composer-main-surface="true"]');
      const rect = (surface ?? form ?? anchor).getBoundingClientRect();
      const rem = Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16;
      const inset =
        (Number.parseFloat(window.getComputedStyle(form ?? anchor).getPropertyValue("--chat-composer-drawer-inset")) || 0) * rem;
      const width = rect.width - inset * 2;
      if (width <= 0) return setPosition(null);
      const spaceAbove = rect.top + rem + 1; // the drawer overlaps the composer by its 1rem seam
      const maxHeight = Math.min(Math.max(96, spaceAbove - 24), window.innerHeight);
      const next = {
        // With too little room above, the menu slides down over the composer instead of past the window top.
        bottom: Math.min(window.innerHeight - spaceAbove, window.innerHeight - maxHeight),
        left: rect.left + inset,
        maxHeight,
        width,
      };
      setPosition((cur) =>
        cur && cur.bottom === next.bottom && cur.left === next.left && cur.maxHeight === next.maxHeight && cur.width === next.width
          ? cur
          : next,
      );
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const observed: Element[] = [];
    for (let el: Element | null = anchor; el; el = el.parentElement) observed.push(el);
    const stop = observeResize(observed, update);
    return () => {
      stop();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchor]);

  if (!anchor || !position) return null;
  return createPortal(
    <div className="pointer-events-auto fixed z-50 flex flex-col" data-composer-drawer-layer="true" style={position}>
      {props.children}
    </div>,
    document.body,
  );
}
