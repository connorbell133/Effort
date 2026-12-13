// Ported from t3code apps/web/src/routes/__root.tsx: the auth gate, onboarding, coordinators and dialog
// hosts are dropped; the providers and the app shell stay.
import { PostHogProvider } from "@posthog/react";
import { Outlet, createRootRoute } from "@tanstack/react-router";

import { LeadRecoveryProvider } from "../components/LeadRecovery";
import { AppSidebarLayout } from "../components/AppSidebarLayout";
import { SharedTooltipProvider } from "../components/ui/shared-tooltip";
import { AnchoredToastProvider, ToastProvider } from "../components/ui/toast";

// Read the project token without a fallback value. When it is missing, render the app without PostHogProvider
// rather than initializing the SDK with a placeholder key.
const posthogToken = import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();

if (!posthogToken && import.meta.env.DEV) {
  console.error(
    "VITE_PUBLIC_POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once VITE_PUBLIC_POSTHOG_PROJECT_TOKEN is configured",
  );
}

export const Route = createRootRoute({
  component: RootRouteView,
});

function RootRouteView() {
  const app = (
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

  return posthogToken ? (
    <PostHogProvider
      apiKey={posthogToken}
      options={{
        api_host: import.meta.env.VITE_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com",
        defaults: "2026-08-30",
        capture_exceptions: true,
        // Only lines sent through posthog.logger are exported; console capture stays off.
        logs: { serviceName: "effort-desktop-renderer", environment: import.meta.env.DEV ? "development" : "production" },
        debug: import.meta.env.DEV,
      }}
    >
      {app}
    </PostHogProvider>
  ) : (
    app
  );
}
