import { createFileRoute } from "@tanstack/react-router";

import { EffortSettingsPanel } from "../components/settings/EffortSettingsPanel";

function SettingsEffortRoute() {
  const { effort } = Route.useSearch();
  return <EffortSettingsPanel effort={effort ?? null} />;
}

export const Route = createFileRoute("/_chat/settings/effort")({
  component: SettingsEffortRoute,
});
