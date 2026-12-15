import { createFileRoute } from "@tanstack/react-router";
import { SetupSettingsPanel } from "../components/settings/SetupSettingsPanel";
export const Route = createFileRoute("/_chat/settings/setup")({component:SetupSettingsPanel});
