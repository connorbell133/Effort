import { createFileRoute } from "@tanstack/react-router";

import { NewEffortPane } from "../components/sidebar/NewEffortPane";

export const Route = createFileRoute("/_chat/new")({
  // The project New effort was opened for (the sidebar's project key): its root is the working directory to start in.
  validateSearch: (search: Record<string, unknown>): { project?: string } =>
    typeof search.project === "string" && search.project ? { project: search.project } : {},
  component: NewEffortRoute,
});

function NewEffortRoute() {
  const { project } = Route.useSearch();
  // A new project starts a fresh form: its folder is that project's, not the one typed for the last.
  return <NewEffortPane key={project ?? ""} projectKey={project} />;
}
