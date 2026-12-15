// Ported from t3code apps/web/src/components/sidebar/SidebarChrome.tsx.
import { ArrowLeftIcon, ArrowRightIcon, SettingsIcon } from "lucide-react";
import type { ReactNode } from "react";
import { memo } from "react";
import { Link, useCanGoBack, useNavigate, useRouter } from "@tanstack/react-router";

import { AppUpdateNotice } from "./AppUpdateNotice";
import { SetupChecklist } from "./SetupChecklist";
import effortWordmark from "../../assets/effort-wordmark.svg";
import { useGT } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { observeResize } from "../../lib/observeResize";
import { Button } from "../ui/button";
import {
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebarMobile,
} from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SampleDataBadge } from "../SampleDataBadge";

type HistoryDirection = "back" | "forward";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
}: {
  isElectron: boolean;
}) {
  const gt = useGT();
  return (
    <div
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 pr-3",
        isElectron && "drag-region",
      )}
    >
      <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
        <SidebarTrigger
          variant="ghost"
          className="relative top-auto translate-y-0"
          aria-label={gt`Toggle main sidebar`}
        />
      </div>
      <div className="relative z-10 flex h-8 min-w-0 flex-1 flex-wrap content-start items-center gap-x-2 overflow-hidden py-0.5">
        <div className="flex shrink-0 items-center gap-1">
          <SidebarBrand />
          <SampleDataBadge />
          {isElectron ? (
            <div className="hidden items-center md:flex">
              <HistoryNavigationButton direction="back" />
              <HistoryNavigationButton direction="forward" />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
});

export function SidebarBrandWidthProbe({
  isElectron,
  onWidthChange,
}: {
  isElectron: boolean;
  onWidthChange: (width: number) => void;
}) {
  const observeWidth = (probe: HTMLDivElement) => {
    return observeResize(probe, ([entry]) => {
      if (entry) onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 flex w-max border-r border-transparent pr-3"
      ref={observeWidth}
    >
      <div className="ml-[var(--workspace-titlebar-content-left)] flex gap-1">
        <SidebarWordmark />
        {isElectron ? <div className="w-[calc(2*var(--workspace-titlebar-control-size))]" /> : null}
      </div>
    </div>
  );
}

function HistoryNavigationButton({ direction }: { direction: HistoryDirection }) {
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const gt = useGT();
  const label = direction === "back" ? gt`Go back` : gt`Go forward`;
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          className="[-webkit-app-region:no-drag]"
          // The router can tell whether there is a page behind, not one ahead.
          disabled={direction === "back" && !canGoBack}
          onClick={() => (direction === "back" ? router.history.back() : router.history.forward())}
          size="icon-sm"
          variant="ghost"
        />
      }
      label={label}
      side="bottom"
    >
      <Icon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

function SidebarBrand() {
  const gt = useGT();
  return (
    <Link
      aria-label={gt`Effort home`}
      className="relative z-10 ml-[var(--workspace-titlebar-content-left)] hidden h-7 w-fit min-w-0 shrink-0 items-center overflow-hidden rounded-md text-foreground outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset md:flex"
      to="/"
    >
      <SidebarWordmark />
    </Link>
  );
}

function SidebarWordmark() {
  return (
    <span
      role="img"
      aria-label="Effort"
      className="block aspect-[5089/1495] h-5 shrink-0 bg-current [forced-color-adjust:preserve-parent-color]"
      style={{ mask: `url("${effortWordmark}") center / contain no-repeat` }}
    />
  );
}

function SidebarUtilityItem({
  icon,
  label,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton aria-label={label} onClick={onClick} size="icon">
            {icon}
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
}

const SidebarUtilityMenu = memo(function SidebarUtilityMenu() {
  const navigate = useNavigate();
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const handleSettingsClick = () => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/settings" });
  };

  return (
    <SidebarMenu className="flex-row items-center">
      <SidebarUtilityItem icon={<SettingsIcon />} label={gt`Settings`} onClick={handleSettingsClick} />
    </SidebarMenu>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter() {
  return (
    <SidebarFooter>
      <SetupChecklist />
      <AppUpdateNotice />
      <SidebarUtilityMenu />
    </SidebarFooter>
  );
});
