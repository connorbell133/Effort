import { createFileRoute } from "@tanstack/react-router";
import { ProjectLeadPage } from "../components/ProjectLeadPage";
import { ProjectDashboard } from "../components/dashboard/ProjectDashboard";

export const Route = createFileRoute("/_chat/projects/$projectKey")({
  validateSearch: (search: Record<string, unknown>): { lead?: true } => search.lead === true ? { lead: true } : {},
  component: function ProjectDashboardRoute() {
    const { projectKey } = Route.useParams();
    if (Route.useSearch().lead) return <ProjectLeadPage key={projectKey} projectKey={projectKey} />;
    return <ProjectDashboard key={projectKey} projectKey={projectKey} />;
  },
});
