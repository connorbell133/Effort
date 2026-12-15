// Ported from t3code apps/web/src/components/AppSidebarLayout.tsx: keybinding registry, thread undo, workspace
// focus, history swipe, stage backdrop, panel-animation suppression and the fullscreen IPC read are dropped;
// the resizable sidebar, its width clamps, the traffic-light inset and the toggle control stay.
import { useRouterState } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";

import { isElectron } from "../env";
import { useGT } from "../lib/i18n";
import { cn, isMacPlatform } from "../lib/utils";
import ThreadSidebar from "./Sidebar";
import { SidebarBrandWidthProbe } from "./sidebar/SidebarChrome";
import {
  clampThreadSidebarWidth,
  resolveInitialThreadSidebarWidth,
  resolveThreadSidebarMaximumWidth,
  resolveThreadSidebarMinimumWidth,
  THREAD_MAIN_CONTENT_MIN_WIDTH,
  THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
} from "./threadSidebarWidth";
import {
  Sidebar,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useMobileSidebarSheetMounted,
  useSidebar,
} from "./ui/sidebar";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

const MACOS_TRAFFIC_LIGHTS_LEFT_INSET = "var(--desktop-window-controls-inset, 90px)";

function subscribeToViewportWidth(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function readViewportWidth(): number {
  return window.innerWidth;
}

function readInitialThreadSidebarWidth(): number {
  const stored = Number(localStorage.getItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY));
  return resolveInitialThreadSidebarWidth(Number.isFinite(stored) && stored > 0 ? stored : null);
}

/** Mod+B, as t3code's default `sidebar.toggle` binding. */
function isSidebarToggleShortcut(event: KeyboardEvent) {
  const mod = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
  return mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b";
}

function SidebarControl({ showSidebar }: { readonly showSidebar: boolean }) {
  const gt = useGT();
  const { toggleSidebar, setOpenMobile } = useSidebar();
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  // t3code closes the mobile sheet when a thread row is picked; here any navigation does.
  useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
  const shortcutLabel = isMacPlatform(navigator.platform) ? "⌘B" : "Ctrl+B";

  useEffect(() => {
    if (!showSidebar) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isSidebarToggleShortcut(event)) return;
      event.preventDefault();
      event.stopPropagation();
      toggleSidebar();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [showSidebar, toggleSidebar]);

  return (
    <div
      className={cn(
        "pointer-events-none fixed left-[var(--workspace-controls-left)] top-[var(--workspace-controls-top)] z-50 flex h-[var(--workspace-topbar-height)] items-center",
        mobileSidebarSheetMounted && "hidden",
      )}
      data-sidebar-control=""
    >
      {showSidebar ? (
        <SharedTooltipTrigger
          render={
            <SidebarTrigger
              variant="ghost"
              className="pointer-events-auto"
              aria-label={gt`Toggle main sidebar`}
            />
          }
          label={gt`Toggle main sidebar (${{ shortcut: shortcutLabel }})`}
          side="bottom"
        />
      ) : null}
    </div>
  );
}

export function AppSidebarLayout({
  children,
  showSidebar = true,
}: {
  children: ReactNode;
  showSidebar?: boolean;
}) {
  const gt = useGT();
  const isMacosDesktop = isElectron && isMacPlatform(navigator.platform);
  const [sidebarWidth, setSidebarWidth] = useState(readInitialThreadSidebarWidth);
  // A clamped drag may not change width, so viewport changes need a separate subscription.
  const viewportWidth = useSyncExternalStore(subscribeToViewportWidth, readViewportWidth);
  const [brandWidth, setBrandWidth] = useState(0);
  const interfaceFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const sidebarMinimumWidth = resolveThreadSidebarMinimumWidth(brandWidth, interfaceFontSize);
  const sidebarMaximumWidth = resolveThreadSidebarMaximumWidth(viewportWidth, sidebarMinimumWidth);
  const resetSidebarWidth = () => {
    localStorage.removeItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY);
    setSidebarWidth(resolveInitialThreadSidebarWidth(null));
  };
  // Implementation note: fullscreen hides the traffic lights, but the inset stays; add a fullscreen IPC if it shows.
  const windowControlsInsetStyle = (
    isMacosDesktop ? { "--workspace-controls-left": MACOS_TRAFFIC_LIGHTS_LEFT_INSET } : {}
  ) as CSSProperties;
  const sidebarProviderStyle = {
    "--sidebar-width": `${clampThreadSidebarWidth(sidebarWidth, sidebarMinimumWidth, sidebarMaximumWidth)}px`,
    ...windowControlsInsetStyle,
  } as CSSProperties;

  return (
    <SidebarProvider
      className="h-dvh! min-h-0!"
      storageKey="chat_thread_sidebar_open"
      style={sidebarProviderStyle}
    >
      {showSidebar ? (
        <>
          <SidebarBrandWidthProbe isElectron={isElectron} onWidthChange={setBrandWidth} />
          <Sidebar
            side="left"
            collapsible="offcanvas"
            data-app-sidebar=""
            role="navigation"
            aria-label={gt`Efforts`}
            resizable={{
              collapseOnResize: true,
              maxWidth: sidebarMaximumWidth,
              minWidth: sidebarMinimumWidth,
              shouldAcceptWidth: ({ currentWidth, nextWidth, wrapper }) =>
                nextWidth <= currentWidth ||
                wrapper.clientWidth - nextWidth >= THREAD_MAIN_CONTENT_MIN_WIDTH,
              storageKey: THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
              onResize: setSidebarWidth,
            }}
            style={windowControlsInsetStyle}
          >
            <ThreadSidebar />
            <SidebarRail onDoubleClick={resetSidebarWidth} />
          </Sidebar>
        </>
      ) : null}
      {children}
      <SidebarControl showSidebar={showSidebar} />
    </SidebarProvider>
  );
}
