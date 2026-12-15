// Ported from t3code apps/web/src/components/settings/SettingsSidebarNav.tsx: settings search (and its "/" and
// Mod+F shortcuts), section prefetch, keyboard section navigation and the account footer are dropped. The
// sections are rex-effort's: Appearance, Notifications and Voice (this device), Agents (burst.json agents and profiles), Effort
// (`rex-effort settings`), Connections (other hosts) and Archived (the blocks efforts closed).
import { useNavigate } from "@tanstack/react-router";

import { msg, useGT, useMessages } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "../ui/sidebar";
import { SETTINGS_SECTION_ICONS } from "./settingsNavIcons.logic";

export type SettingsPath =
  | "/settings/setup"
  | "/settings/connections"
  | "/settings/appearance"
  | "/settings/notifications"
  | "/settings/voice"
  | "/settings/agents"
  | "/settings/effort"
  | "/settings/archived";

export const SETTINGS_NAV_LABELS: Readonly<Record<SettingsPath, string>> = {
  "/settings/setup": msg("Setup"),
  "/settings/connections": msg("Connections"),
  "/settings/appearance": msg("Appearance"),
  "/settings/notifications": msg("Notifications"),
  "/settings/voice": msg("Voice"),
  "/settings/agents": msg("Agents"),
  "/settings/effort": msg("Effort"),
  "/settings/archived": msg("Archived"),
};

const SETTINGS_NAV_GROUPS: ReadonlyArray<{ heading: string; paths: readonly SettingsPath[] }> = [
  { heading: msg("This device"), paths: ["/settings/appearance", "/settings/notifications", "/settings/voice"] },
  { heading: msg("Effort"), paths: ["/settings/setup", "/settings/connections", "/settings/agents", "/settings/effort", "/settings/archived"] },
];

export function SettingsSidebarNav({ pathname }: { pathname: string }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();

  const handleSectionClick = (to: SettingsPath) => {
    void navigate({ to, search: true, hash: "", replace: true, hashScrollIntoView: false });
  };

  return (
    <nav
      aria-label={gt`Settings sections`}
      role="navigation"
      className="flex w-60 shrink-0 flex-col border-e bg-sidebar text-sidebar-foreground max-md:w-14"
    >
      <SidebarContent className="overflow-x-hidden">
        <SidebarGroup>
          <div className="flex flex-col gap-4">
            {SETTINGS_NAV_GROUPS.map((group, index) => (
              <div
                key={group.heading}
                className="flex flex-col gap-1 max-md:border-t max-md:border-sidebar-border max-md:pt-4 max-md:first:border-t-0 max-md:first:pt-0"
              >
                <h3
                  id={`settings-nav-group-${index}`}
                  className="px-2 text-xs font-medium text-sidebar-muted-foreground/80 max-md:sr-only"
                >
                  {m(group.heading)}
                </h3>
                {/* The heading stays outside the group it names so NVDA does not read the name twice. */}
                <div role="group" aria-labelledby={`settings-nav-group-${index}`}>
                  <SidebarMenu>
                    {group.paths.map((to) => {
                      const Icon = SETTINGS_SECTION_ICONS[to];
                      const isActive = pathname === to || pathname.startsWith(`${to}/`);
                      return (
                        <SidebarMenuItem key={to}>
                          {/* Below md the nav shows icons only: the tooltip names the section on hover or focus. */}
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <SidebarMenuButton
                                  data-settings-section={to}
                                  aria-current={isActive ? "page" : undefined}
                                  isActive={isActive}
                                  onClick={() => handleSectionClick(to)}
                                />
                              }
                            >
                              <Icon />
                              <span className={cn("truncate", "max-md:sr-only")}>
                                {m(SETTINGS_NAV_LABELS[to])}
                              </span>
                            </TooltipTrigger>
                            <TooltipPopup side="right" className="md:hidden">
                              {m(SETTINGS_NAV_LABELS[to])}
                            </TooltipPopup>
                          </Tooltip>
                        </SidebarMenuItem>
                      );
                    })}
                  </SidebarMenu>
                </div>
              </div>
            ))}
          </div>
        </SidebarGroup>
      </SidebarContent>
    </nav>
  );
}
