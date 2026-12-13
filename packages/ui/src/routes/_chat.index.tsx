import { createFileRoute } from "@tanstack/react-router";

import { ProjectPicker } from "../components/ProjectPicker";

export const Route = createFileRoute("/_chat/")({
  component: ProjectPicker,
});
