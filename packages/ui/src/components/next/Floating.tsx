// The redesign's floating surfaces: menu, popover and confirm dialog. Each is a wrapper on Base UI, which
// supplies focus, keyboard and screen reader behaviour; the look is the redesign's tokens.
import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Button } from "./Button";
import { Icon } from "./Icon";

// Glass with the raised fill over it, so a floating surface reads as a step above the window it floats over.
const SURFACE =
  "border border-line bg-surface bg-[linear-gradient(var(--color-raised),var(--color-raised))] shadow-[0_12px_32px_var(--color-shadow)] backdrop-blur-[40px]";
// Above the gallery's overlay and the current shell's popups.
const LAYER = "z-250";
const MOTION =
  "origin-(--transform-origin) transition-[opacity,scale] duration-100 data-ending-style:scale-98 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0 motion-reduce:transition-none";

type Placement = Pick<MenuPrimitive.Positioner.Props, "side" | "align" | "sideOffset" | "alignOffset">;

export const Menu = MenuPrimitive.Root;
export const MenuTrigger = MenuPrimitive.Trigger;

/** width: in px. side "right" opens a sidebar's menu beside the sidebar. */
export function MenuPopup({
  width = 220,
  side = "bottom",
  align = "start",
  sideOffset = 6,
  alignOffset,
  className,
  children,
}: Placement & { width?: number; className?: string; children: ReactNode }) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner side={side} align={align} sideOffset={sideOffset} alignOffset={alignOffset} className={cn(LAYER, "outline-none")}>
        <MenuPrimitive.Popup className={cn("flex flex-col rounded-card p-1.5 font-(family-name:--font-ui) outline-none", SURFACE, MOTION, className)} style={{ width }}>
          {children}
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

const ITEM =
  "flex h-7.5 w-full shrink-0 cursor-default items-center rounded-[5px] px-2.5 outline-none select-none data-highlighted:bg-active data-disabled:opacity-50";

function ItemText({ label, note, shortcut, code, danger }: { label: string; note?: string; shortcut?: string; code?: boolean; danger?: boolean }) {
  return (
    <>
      <span
        className={cn(
          "min-w-0 truncate leading-4.5",
          note ? "shrink-0" : "flex-1",
          code ? "font-mono text-fact" : "text-menu",
          danger ? "text-failed" : "text-text",
        )}
      >
        {label}
      </span>
      {note ? <span className="min-w-0 flex-1 truncate text-fact leading-4.5 text-quiet">{note}</span> : null}
      {shortcut ? <span className="shrink-0 text-fact leading-4 text-quiet">{shortcut}</span> : null}
    </>
  );
}

type ItemLook = {
  label: string;
  /** Quiet text after the label, such as what a slash command does. */
  note?: string;
  /** Shown at the right in quiet text. */
  shortcut?: string;
  /** Sets the label in the code font, for a slash command or a file path. */
  code?: boolean;
  /** The label is red: the item deletes or archives something. */
  danger?: boolean;
};

export function MenuItem({ label, note, shortcut, code, danger, className, ...props }: ItemLook & Omit<MenuPrimitive.Item.Props, "children">) {
  return (
    <MenuPrimitive.Item className={cn(ITEM, note ? "gap-(--space-gap)" : "gap-3", className)} {...props}>
      <ItemText label={label} note={note} shortcut={shortcut} code={code} danger={danger} />
    </MenuPrimitive.Item>
  );
}

/** An item that is on or off, with a check mark at its right while on. */
export function MenuCheckItem({ label, note, shortcut, code, danger, className, ...props }: ItemLook & Omit<MenuPrimitive.CheckboxItem.Props, "children">) {
  return (
    <MenuPrimitive.CheckboxItem className={cn(ITEM, note ? "gap-(--space-gap)" : "gap-3", className)} {...props}>
      <ItemText label={label} note={note} shortcut={shortcut} code={code} danger={danger} />
      <MenuPrimitive.CheckboxItemIndicator className="flex shrink-0 text-text">
        <Icon name="check" />
      </MenuPrimitive.CheckboxItemIndicator>
    </MenuPrimitive.CheckboxItem>
  );
}

export function MenuDivider() {
  return <MenuPrimitive.Separator className="my-1.5 h-px w-full shrink-0 bg-line" />;
}

/** A quiet label over a run of items, such as the host a project is on. */
export function MenuCaption({ label }: { label: string }) {
  return <div className="flex h-(--size-row) w-full shrink-0 items-center px-2.5 text-fact leading-4 text-quiet">{label}</div>;
}

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverTitle = PopoverPrimitive.Title;

/** width: in px. */
export function PopoverPopup({
  width = 400,
  side = "top",
  align = "start",
  sideOffset = 8,
  alignOffset,
  className,
  children,
}: Placement & { width?: number; className?: string; children: ReactNode }) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Positioner side={side} align={align} sideOffset={sideOffset} alignOffset={alignOffset} className={cn(LAYER, "outline-none")}>
        <PopoverPrimitive.Popup
          className={cn("flex max-w-[calc(100vw-1rem)] flex-col gap-1.5 rounded-xl px-4 py-3.5 font-(family-name:--font-ui) text-text outline-none", SURFACE, MOTION, className)}
          style={{ width }}
        >
          {children}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

/**
 * A question that must be answered before going on. Cancel is the safe answer and takes focus first; confirm
 * is the filled button. onConfirm runs, then the dialog closes.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  body,
  confirm,
  cancel = "Cancel",
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: ReactNode;
  confirm: string;
  cancel?: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialogPrimitive.Portal>
        <AlertDialogPrimitive.Backdrop
          className={cn(LAYER, "fixed inset-0 bg-shadow transition-opacity duration-100 data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none")}
        />
        <AlertDialogPrimitive.Popup
          className={cn(
            LAYER,
            "fixed top-1/2 left-1/2 flex w-80 max-w-[calc(100vw-2rem)] -translate-1/2 flex-col gap-5 rounded-panel p-5 font-(family-name:--font-ui) outline-none",
            SURFACE,
            "transition-opacity duration-100 data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none",
          )}
        >
          <div className="flex flex-col gap-2">
            <AlertDialogPrimitive.Title className="text-effort font-semibold leading-5 text-text">{title}</AlertDialogPrimitive.Title>
            <AlertDialogPrimitive.Description className="text-menu leading-4.5 text-quiet">{body}</AlertDialogPrimitive.Description>
          </div>
          <div className="flex justify-end gap-(--space-gap)">
            <AlertDialogPrimitive.Close render={<Button tone="text" size="md" />}>{cancel}</AlertDialogPrimitive.Close>
            <AlertDialogPrimitive.Close render={<Button tone="primary" size="md" />} onClick={onConfirm}>
              {confirm}
            </AlertDialogPrimitive.Close>
          </div>
        </AlertDialogPrimitive.Popup>
      </AlertDialogPrimitive.Portal>
    </AlertDialogPrimitive.Root>
  );
}
