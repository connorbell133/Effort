// The actions of a sidebar row (an effort, a block), as t3code's sidebar offers them: a ⋯ button on hover, the same
// items on right-click and, on touch, on a long press. t3code shows a native menu (with a DOM fallback); this is
// Base UI's Menu and ContextMenu with the app's MenuPopup, so it reads the same in Electron and a phone's browser.
import { ContextMenu } from "@base-ui/react/context-menu";
import { EllipsisIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";

export type RowAction =
  | { label: string; icon?: ReactNode; onClick: () => void; destructive?: boolean; disabled?: boolean }
  | "separator";

function RowMenuItems({ actions }: { actions: readonly RowAction[] }) {
  // A finger needs taller rows than a pointer.
  const touch = useMediaQuery("(pointer: coarse)");
  return actions.map((a, i) =>
    a === "separator" ? (
      <MenuSeparator key={`sep:${i}`} />
    ) : (
      <MenuItem
        key={a.label}
        density={touch ? "touch" : "default"}
        variant={a.destructive ? "destructive" : "default"}
        disabled={a.disabled}
        onClick={a.onClick}
      >
        {a.icon}
        {a.label}
      </MenuItem>
    ),
  );
}

/** Right-click (long press on touch) anywhere in `children` opens the row's actions at the pointer. */
export function RowContextMenu({ actions, children }: { actions: readonly RowAction[]; children: ReactNode }) {
  if (!actions.length) return children;
  return (
    <ContextMenu.Root>
      {/* contents: the trigger adds no box; the row's events still pass through it. */}
      <ContextMenu.Trigger render={<div className="contents" />}>{children}</ContextMenu.Trigger>
      <MenuPopup align="start" side="bottom">
        <RowMenuItems actions={actions} />
      </MenuPopup>
    </ContextMenu.Root>
  );
}

/** The ⋯ button: shown while the row is hovered or its menu is open (a sibling of the row's button, never inside it). */
export function RowMenuButton({ actions, label, className }: { actions: readonly RowAction[]; label: string; className?: string }) {
  if (!actions.length) return null;
  return (
    <Menu>
      <MenuTrigger
        aria-label={label}
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            className={cn(
              "opacity-0 focus-visible:opacity-100 data-popup-open:opacity-100 pointer-coarse:hidden",
              className,
            )}
          />
        }
      >
        <EllipsisIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end" side="bottom">
        <RowMenuItems actions={actions} />
      </MenuPopup>
    </Menu>
  );
}
