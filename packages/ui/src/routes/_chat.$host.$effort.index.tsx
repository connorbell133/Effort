import { createFileRoute } from "@tanstack/react-router";

import { HostLink } from "../components/LinkNotFound";
import { EffortDashboard } from "../components/dashboard/EffortDashboard";

/** An effort's own page: the Board as a dashboard. The orchestrator's chat is a block route like any other. */
export const Route = createFileRoute("/_chat/$host/$effort/")({
  component: function EffortDashboardRoute() {
    const { host, effort } = Route.useParams();
    return (
      <HostLink host={host} effort={effort}>
        <EffortDashboard host={host} effort={effort} />
      </HostLink>
    );
  },
});
