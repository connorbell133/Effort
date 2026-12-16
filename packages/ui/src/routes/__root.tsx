// Ported from t3code apps/web/src/routes/__root.tsx: the auth gate, onboarding, coordinators and dialog
// hosts are dropped; the providers and the app shell stay.
import { Outlet, createRootRoute, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { LeadRecoveryProvider } from "../components/LeadRecovery";
import { AppSidebarLayout } from "../components/AppSidebarLayout";
import { SharedTooltipProvider } from "../components/ui/shared-tooltip";
import { AnchoredToastProvider, ToastProvider } from "../components/ui/toast";
import { restorePageFocus } from "../lib/routeFocus";

export const Route = createRootRoute({
  component: RootRouteView,
});

function RootRouteView() {
  const router = useRouter();
  // A page opened from a row it replaces leaves focus nowhere: it goes to the new page's heading (lib/routeFocus.ts).
  useEffect(() => router.subscribe("onRendered", () => void restorePageFocus(document)), [router]);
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
