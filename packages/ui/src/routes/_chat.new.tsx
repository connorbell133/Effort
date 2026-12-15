import { createFileRoute } from "@tanstack/react-router";

import { NewEffortPane } from "../components/sidebar/NewEffortPane";

export const Route = createFileRoute("/_chat/new")({
  component: NewEffortPane,
});
