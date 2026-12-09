import { createFileRoute } from "@tanstack/react-router";
import { ProjectDashboard } from "../components/dashboard/ProjectDashboard";

export const Route = createFileRoute("/_chat/projects/$projectKey")({
  component: function ProjectDashboardRoute() {
    const { projectKey } = Route.useParams();
    return <ProjectDashboard key={projectKey} projectKey={projectKey} />;
  },
});
