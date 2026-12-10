import { createFileRoute } from "@tanstack/react-router";
import { ProjectDashboard } from "../components/dashboard/ProjectDashboard";

export const Route = createFileRoute("/_chat/projects/$projectKey")({
  validateSearch: (search): { view?: "settings" } => (search.view === "settings" ? { view: "settings" } : {}),
  component: function ProjectDashboardRoute() {
    const { projectKey } = Route.useParams();
    const { view } = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <ProjectDashboard
        settingsOpen={view === "settings"}
        setSettings={(open) => void navigate({ search: open ? { view: "settings" } : {} })}
        key={projectKey}
        projectKey={projectKey}
      />
    );
  },
});
