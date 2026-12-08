import { createFileRoute } from "@tanstack/react-router";

import { ArchivedBlocksPanel } from "../components/settings/ArchivedBlocksPanel";

export const Route = createFileRoute("/_chat/settings/archived")({
  component: ArchivedBlocksPanel,
});
