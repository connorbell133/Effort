// Ported from t3code apps/web/src/components/AppRouteModal.tsx: the command palette opener, workspace focus
// areas and voice indicator are dropped; closing goes back in history instead of mainAppLocation tracking.
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { T, useGT } from "../lib/i18n";
import { XIcon } from "lucide-react";
import { useRouter, type AnyRouter } from "@tanstack/react-router";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";

import { useNativeTitlebarHeight } from "../lib/windowControlsOverlay";
import { Button } from "./ui/button";
import { DialogBackdrop, renderModalPopup } from "./ui/dialog";
import { closeOpenPopups } from "./ui/open-popups";
import { SharedTooltipTrigger, suppressFocusTooltip } from "./ui/shared-tooltip";

/**
 * Large modal for the Settings and Usage routes. Esc, the close button, or a press on the
 * backdrop returns to the page that opened it. Keyboard guards that skip dialogs exempt
 * `[data-app-modal]`, because these pages own their shortcuts.
 */
export function AppRouteModal({
  label,
  actionsRef,
  children,
}: {
  label: string;
  actionsRef?: RefObject<DialogPrimitive.Root.Actions | null>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  // Text selection that ends on the backdrop is not a dismissal.
  const backdropPressRef = useRef(false);
  const closeReasonRef = useRef<DialogPrimitive.Root.ChangeEventReason | null>(null);
  // Focus the surface, not its first control: no stray focus ring, no phone keyboard.
  // On close, return focus to the opener only after a keyboard close (Esc, or a shortcut that
  // closes through `actionsRef`); after a pointer close it would paint a focus ring.
  const popupRef = useRef<HTMLDivElement>(null);
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  // Clear the native window controls (macOS traffic lights, the Windows and Linux caption
  // buttons). Below sm the modal fills the window and leaves that strip empty; up to lg its
  // 1.5rem inset is shorter than the strip.
  const nativeTitlebarHeight = useNativeTitlebarHeight();
  const router = useRouter();
  // Go back as the close starts: under the modal is an empty inset, so waiting for the exit
  // transition left the main area blank until the page that opened Settings came back (EFT-252).
  const close = () => {
    if (!open) return;
    setOpen(false);
    closeAppModalRoute(router);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- popups opened before a keyboard shortcut opened the modal would stay drawn above it
  useEffect(closeOpenPopups, []);
  // Leaving the page without closing (Navigation: Back) unmounts a focused field during a
  // commit, when React no longer delivers its blur, so commit-on-blur rows would drop what was
  // typed. Blur text fields before the navigation renders; other controls keep their focus.
  // Not onBeforeNavigate: the router skips it while a past redirect is still recorded.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- router listener that blurs a field before navigation unmounts it
  useEffect(
    () =>
      router.subscribe("onBeforeLoad", ({ pathChanged }) => {
        const focused = document.activeElement;
        if (pathChanged && focused?.matches("input, textarea, [contenteditable]")) {
          blurFocusedWithin(popupRef.current);
        }
      }),
    [router],
  );

  return (
    <DialogPrimitive.Root
      open={open}
      actionsRef={actionsRef}
      // Portaled layers outside this tree (toasts, Clerk, confirm dialogs) are not backdrop presses.
      disablePointerDismissal
      onOpenChange={(nextOpen, eventDetails) => {
        if (nextOpen) return;
        // Base UI's dismiss handler fires on held Esc repeats after a nested popup closes.
        if (eventDetails.reason === "escape-key" && eventDetails.event.repeat) {
          return eventDetails.cancel();
        }
        // Esc from a layer outside Base UI (Clerk's modals) is that layer's to handle.
        const target = eventDetails.event.target;
        if (
          eventDetails.reason === "escape-key" &&
          target !== document.body &&
          target instanceof Node &&
          !popupRef.current?.contains(target)
        ) {
          return eventDetails.cancel();
        }
        // Closing unmounts a focused field without a blur, so commit-on-blur rows would
        // drop what was typed. Blur first so they commit.
        blurFocusedWithin(popupRef.current);
        closeReasonRef.current = eventDetails.reason;
        close();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogBackdrop />
        <DialogPrimitive.Viewport
          style={
            {
              "--app-modal-titlebar-height": `${nativeTitlebarHeight}px`,
              "--app-modal-top-inset": `max(env(safe-area-inset-top), ${nativeTitlebarHeight}px)`,
              "--app-modal-sm-top": `max(1.5rem, ${nativeTitlebarHeight}px)`,
            } as CSSProperties
          }
          // Electron hit-tests drag regions under the backdrop regardless of z-index; without
          // this, presses above the modal move the window instead of dismissing it.
          className="fixed inset-0 z-50 flex items-center justify-center [-webkit-app-region:no-drag] sm:p-6 sm:pt-(--app-modal-sm-top) lg:p-10"
          onPointerDown={(event) => {
            backdropPressRef.current = event.target === event.currentTarget;
          }}
          // A press released inside the popup still clicks the viewport, their common ancestor.
          onPointerUp={(event) => {
            if (event.target !== event.currentTarget) backdropPressRef.current = false;
          }}
          onClick={(event) => {
            if (backdropPressRef.current && event.target === event.currentTarget) close();
            backdropPressRef.current = false;
          }}
        >
          <DialogPrimitive.Popup
            render={renderModalPopup}
            ref={popupRef}
            initialFocus={popupRef}
            finalFocus={(closeType) => {
              const keyboardClose =
                closeType === "keyboard" || closeReasonRef.current === "imperative-action";
              if (!keyboardClose) return false;
              if (!opener?.isConnected || opener === document.body) return false;
              if (opener.closest("[inert]")) return false;
              // Focus handed back is not the user arriving at the opener: no tooltip (EFT-75).
              suppressFocusTooltip(opener);
              return opener;
            }}
            aria-label={label}
            data-slot="dialog-popup"
            data-app-modal=""
            className="relative flex size-full min-h-0 min-w-0 flex-col overflow-hidden bg-background max-sm:pt-(--app-modal-top-inset) max-sm:pb-safe text-foreground outline-none transition-[opacity,scale] duration-150 ease-out [-webkit-app-region:no-drag] data-ending-style:scale-[0.985] data-ending-style:opacity-0 data-starting-style:scale-[0.985] data-starting-style:opacity-0 sm:max-h-[60rem] sm:max-w-[80rem] sm:rounded-2xl sm:border sm:shadow-2xl/40"
          >
            {/* The emptied strip still moves the window, as the titlebar it replaces does. */}
            <div
              aria-hidden
              className="absolute inset-x-0 top-0 hidden h-(--app-modal-titlebar-height) [-webkit-app-region:drag] max-sm:block"
            />
            {children}
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/**
 * Stands in for t3code's mainAppLocation tracking: back to the page that opened the modal when there is
 * one in this window's history, otherwise to the app's index.
 */
function closeAppModalRoute(router: AnyRouter) {
  if (router.state.location.state.__TSR_index > 0) router.history.back();
  else void router.navigate({ to: "/", replace: true });
}

function blurFocusedWithin(container: HTMLElement | null) {
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && container?.contains(focused)) focused.blur();
}

export function AppRouteModalClose() {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <DialogPrimitive.Close
          aria-label={gt`Close`}
          render={<Button size="icon-sm" variant="ghost" />}
        />
      }
      label={
        <>
          <T>Close (Esc)</T>
        </>
      }
      side="bottom"
    >
      <XIcon />
    </SharedTooltipTrigger>
  );
}
