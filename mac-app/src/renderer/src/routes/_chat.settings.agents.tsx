import { createFileRoute } from "@tanstack/react-router";

import { AgentsSettingsPanel } from "../components/settings/AgentsSettingsPanel";

function SettingsAgentsRoute() {
  const { effort } = Route.useSearch();
  return <AgentsSettingsPanel effort={effort ?? null} />;
}

export const Route = createFileRoute("/_chat/settings/agents")({
  component: SettingsAgentsRoute,
});
