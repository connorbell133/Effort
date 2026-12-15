import { createFileRoute } from "@tanstack/react-router";

import { AgentsSettingsPanel } from "../components/settings/AgentsSettingsPanel";

function SettingsAgentsRoute() {
  const { effort, scope } = Route.useSearch();
  return <AgentsSettingsPanel effort={effort ?? null} globalScope={scope === "global"} />;
}

export const Route = createFileRoute("/_chat/settings/agents")({
  component: SettingsAgentsRoute,
});
