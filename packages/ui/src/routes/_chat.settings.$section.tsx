import { createFileRoute } from "@tanstack/react-router";

import { LinkNotFoundMessage } from "../components/LinkNotFound";

/**
 * A Settings section that does not exist (/settings/nope): said in the Settings modal, rather than the URL falling
 * through to an effort named "nope" on a host named "settings" (EFT-263). The named sections are their own routes.
 */
export const Route = createFileRoute("/_chat/settings/$section")({
  component: function UnknownSettingsSection() {
    const { section } = Route.useParams();
    return (
      <LinkNotFoundMessage
        title="No such settings section"
        description={`Settings has no section named “${section}”. Pick a section from the list.`}
        back={{ label: "Open Settings", to: "/settings" }}
      />
    );
  },
});
