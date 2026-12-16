// Ported from t3code apps/web/src/routes/_chat.settings.tsx: settings scopes (environment / project /
// checkout), scope notices, moved-path redirects and "Restore device defaults" are dropped. As in t3code's
// _chat layout when no thread is shown, the modal opens over an empty inset.
import { Outlet, createFileRoute, useLocation } from "@tanstack/react-router";

import { AppRouteModal, AppRouteModalClose } from "../components/AppRouteModal";
import { SettingsLeadRecovery } from "../components/LeadRecovery";
import { SettingsBreadcrumb, settingsBreadcrumbLabel } from "../components/settings/SettingsBreadcrumb";
import { usePageTitle } from "../hooks/usePageTitle";
import { SettingsSidebarNav } from "../components/settings/SettingsSidebarNav";
import { SidebarInset } from "../components/ui/sidebar";
import { useGT, useMessages } from "../lib/i18n";

export interface SettingsSearch {
  /** The effort whose settings the Effort section shows; the first live effort when absent. */
  effort?: string;
  /** Settings → Agents edits burst.json although the URL names an effort. Absent: with an effort, that effort's own. */
  scope?: "global";
}

function SettingsContentLayout() {
  const gt = useGT();
  const pathname = useLocation({ select: (location) => location.pathname });
  const m = useMessages();
  const section = settingsBreadcrumbLabel(pathname);
  // The tab names the section, as the breadcrumb does (EFT-341): "Agents · Settings · Effort".
  usePageTitle(section ? m(section) : null, gt`Settings`);

  return (
    <AppRouteModal label={gt`Settings`}>
      <div className="relative flex min-h-0 flex-1">
        <SettingsSidebarNav pathname={pathname} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center gap-3 border-b ps-5 pe-2">
            <SettingsBreadcrumb pathname={pathname} />
            <div className="ms-auto flex shrink-0 items-center gap-1">
              <AppRouteModalClose />
            </div>
          </header>
          <SettingsLeadRecovery />
          <div className="min-h-0 flex flex-1 flex-col">
            <Outlet />
          </div>
        </div>
      </div>
    </AppRouteModal>
  );
}

function SettingsRouteLayout() {
  return (
    <>
      <SidebarInset className="h-dvh" />
      <SettingsContentLayout />
    </>
  );
}

export const Route = createFileRoute("/_chat/settings")({
  validateSearch: (search: Record<string, unknown>): SettingsSearch => ({
    ...(typeof search.effort === "string" && search.effort ? { effort: search.effort } : {}),
    ...(search.scope === "global" ? { scope: "global" as const } : {}),
  }),
  component: SettingsRouteLayout,
});
