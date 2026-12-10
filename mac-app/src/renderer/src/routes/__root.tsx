// Ported from t3code apps/web/src/routes/__root.tsx: the auth gate, onboarding, coordinators and dialog
// hosts are dropped; the providers and the app shell stay.
import { Outlet, createRootRoute } from "@tanstack/react-router";

import { LeadRecoveryProvider } from "../components/LeadRecovery";
import { AppSidebarLayout } from "../components/AppSidebarLayout";
import { SharedTooltipProvider } from "../components/ui/shared-tooltip";
import { AnchoredToastProvider, ToastProvider } from "../components/ui/toast";

export const Route = createRootRoute({
  component: RootRouteView,
});

function RootRouteView() {
  return (
    <ToastProvider>
      <AnchoredToastProvider>
        <SharedTooltipProvider>
          <LeadRecoveryProvider>
            <AppSidebarLayout><Outlet /></AppSidebarLayout>
          </LeadRecoveryProvider>
        </SharedTooltipProvider>
      </AnchoredToastProvider>
    </ToastProvider>
  );
}
