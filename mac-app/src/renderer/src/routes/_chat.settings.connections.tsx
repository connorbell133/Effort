import { createFileRoute } from "@tanstack/react-router";
import { ConnectionsSettingsPanel } from "../components/settings/ConnectionsSettingsPanel";
export const Route = createFileRoute("/_chat/settings/connections")({ component: ConnectionsSettingsPanel });
